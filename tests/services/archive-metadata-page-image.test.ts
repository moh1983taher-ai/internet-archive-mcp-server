/**
 * @fileoverview Service tests for single-page JP2 image extraction and BookReader fallback.
 * @module tests/services/archive-metadata-page-image.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { AppConfig } from '@cyanheads/mcp-ts-core/config';
import type { StorageService } from '@cyanheads/mcp-ts-core/storage';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchWithTimeout = vi.fn();

vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>();
  return {
    ...actual,
    fetchWithTimeout: (...args: Parameters<typeof fetchWithTimeout>) => fetchWithTimeout(...args),
    withRetry: <T>(fn: (attempt: { signal: AbortSignal }) => Promise<T>): Promise<T> =>
      fn({ signal: new AbortController().signal }),
  };
});

import { ArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';
import { startCallDeadline } from '@/services/call-deadline.js';

const buildService = (): ArchiveMetadataService =>
  new ArchiveMetadataService({ mcpServerVersion: '0.0.0-test' } as AppConfig, {} as StorageService);

const deadline = () => startCallDeadline(new AbortController().signal);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

beforeEach(() => {
  fetchWithTimeout.mockReset();
});

describe('ArchiveMetadataService.getPageImage', () => {
  it('fetches one JP2 ZIP member as a JPEG without downloading the ZIP', async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: [
              {
                name: 'Book Title_jp2.zip',
                format: 'Single Page Processed JP2 ZIP',
              },
            ],
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } }),
      );

    const result = await buildService().getPageImage(
      'book_identifier',
      'Book Title',
      162,
      162,
      'auto',
      'large',
      createMockContext(),
      deadline(),
    );

    expect(fetchWithTimeout).toHaveBeenCalledTimes(2);
    expect(fetchWithTimeout.mock.calls[0][0]).toBe(
      'https://archive.org/metadata/book_identifier/files',
    );
    expect(fetchWithTimeout.mock.calls[1][0]).toBe(
      'https://archive.org/download/book_identifier/Book%20Title_jp2.zip/Book%20Title_jp2/Book%20Title_0162.jp2&ext=jpg',
    );
    expect(result).toMatchObject({
      source: 'jp2',
      mimeType: 'image/jpeg',
      sizeInBytes: 4,
      base64: '/9j/2Q==',
    });
  });

  it('falls back to the BookReader visible-page index when the item has no matching JP2 ZIP', async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: [] }), {
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } }),
      );

    const result = await buildService().getPageImage(
      'book_identifier',
      'Book Title',
      162,
      159,
      'auto',
      'large',
      createMockContext(),
      deadline(),
    );

    expect(fetchWithTimeout).toHaveBeenCalledTimes(2);
    expect(fetchWithTimeout.mock.calls[1][0]).toBe(
      'https://archive.org/download/book_identifier/page/n159_large.jpg',
    );
    expect(result.source).toBe('bookreader');
  });

  it('falls back to BookReader when the individual JP2 ZIP member is unavailable', async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: [{ name: 'Book Title_jp2.zip', format: 'Single Page Processed JP2 ZIP' }],
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockRejectedValueOnce(
        new McpError(JsonRpcErrorCode.NotFound, 'The requested archive member was not found.', {
          status: 404,
          statusCode: 404,
        }),
      )
      .mockResolvedValueOnce(
        new Response(jpeg, { headers: { 'content-type': 'image/jpeg' } }),
      );

    const result = await buildService().getPageImage(
      'book_identifier',
      'Book Title',
      162,
      159,
      'auto',
      'large',
      createMockContext(),
      deadline(),
    );

    expect(fetchWithTimeout).toHaveBeenCalledTimes(3);
    expect(fetchWithTimeout.mock.calls[1][0]).toContain('Book%20Title_0162.jp2&ext=jpg');
    expect(fetchWithTimeout.mock.calls[2][0]).toBe(
      'https://archive.org/download/book_identifier/page/n159_large.jpg',
    );
    expect(result.source).toBe('bookreader');
  });

  it('requires a matching JP2 ZIP when jp2 is explicitly requested', async () => {
    fetchWithTimeout.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: [] }), {
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(
      buildService().getPageImage(
        'book_identifier',
        'Book Title',
        162,
        undefined,
        'jp2',
        'large',
        createMockContext({ errors: [{ reason: 'page_image_not_found' }] }),
        deadline(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'page_image_not_found' } });
  });
});
