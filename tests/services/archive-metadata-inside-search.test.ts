/**
 * @fileoverview Service tests for inside.php request routing and scandata page resolution.
 * @module tests/services/archive-metadata-inside-search.test
 */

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

const response = (body: string): Response =>
  ({ text: async () => body }) as Response;

const buildService = (): ArchiveMetadataService =>
  new ArchiveMetadataService(
    { mcpServerVersion: '0.0.0-test' } as AppConfig,
    {} as StorageService,
  );

const deadline = () => startCallDeadline(new AbortController().signal);

beforeEach(() => {
  fetchWithTimeout.mockReset();
});

describe('ArchiveMetadataService.searchInside', () => {
  it('searches inside.php and maps leaf numbers to printed page labels and BookReader links', async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(
        response(
          JSON.stringify({
            d1: 'ia800204.us.archive.org',
            dir: '/27/items/book_identifier',
            metadata: { title: 'Test book' },
            files: [{ name: 'book_identifier_scandata.xml', format: 'Scandata' }],
          }),
        ),
      )
      .mockResolvedValueOnce(
        response(
          `iaCallback({
            "indexed": true,
            "page_count": 3,
            "matches": [{
              "text": "An example {{{phrase}}}.",
              "par": [{"page": 2, "page_width": 1200, "page_height": 1800, "boxes": [{"l": 1, "t": 2, "r": 3, "b": 4}]}]
            }]
          });`,
        ),
      )
      .mockResolvedValueOnce(
        response(
          `<?xml version="1.0"?>
          <book><pageData>
            <page leafNum="0"><pageNumber></pageNumber></page>
            <page leafNum="1"><pageNumber>Calibration</pageNumber><addToAccessFormats>false</addToAccessFormats></page>
            <page leafNum="2"><pageNumber>1</pageNumber></page>
          </pageData></book>`,
        ),
      );

    const result = await buildService().searchInside(
      'book_identifier',
      'book_identifier',
      'example phrase',
      createMockContext(),
      deadline(),
    );

    expect(fetchWithTimeout).toHaveBeenCalledTimes(3);
    expect(fetchWithTimeout.mock.calls[0][0]).toBe(
      'https://archive.org/metadata/book_identifier',
    );

    const insideUrl = new URL(fetchWithTimeout.mock.calls[1][0] as string);
    expect(insideUrl.origin).toBe('https://ia800204.us.archive.org');
    expect(insideUrl.pathname).toBe('/fulltext/inside.php');
    expect(insideUrl.searchParams.get('item_id')).toBe('book_identifier');
    expect(insideUrl.searchParams.get('doc')).toBe('book_identifier');
    expect(insideUrl.searchParams.get('path')).toBe('/27/items/book_identifier');

    expect(fetchWithTimeout.mock.calls[2][0]).toBe(
      'https://archive.org/download/book_identifier/book_identifier_scandata.xml',
    );
    expect(result.scanDataStatus).toBe('available');
    expect(result.matches[0].pages[0]).toMatchObject({
      page: 2,
      bookReaderIndex: 1,
      printedPageNumber: '1',
      pageUrl: 'https://archive.org/details/book_identifier/page/n1/mode/1up',
    });
  });

  it('returns the OCR results without inventing page labels when scandata is absent', async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(
        response(
          JSON.stringify({
            d1: 'ia800204.us.archive.org',
            dir: '/27/items/book_identifier',
            metadata: { title: 'Test book' },
            files: [{ name: 'book_identifier_djvu.txt', format: 'DjVuTXT' }],
          }),
        ),
      )
      .mockResolvedValueOnce(
        response(
          `iaCallback({
            "matches": [{
              "text": "An example {{{phrase}}}.",
              "par": [{"page": 2, "boxes": []}]
            }]
          });`,
        ),
      );

    const result = await buildService().searchInside(
      'book_identifier',
      'book_identifier',
      'example phrase',
      createMockContext(),
      deadline(),
    );

    expect(fetchWithTimeout).toHaveBeenCalledTimes(2);
    expect(result.scanDataStatus).toBe('missing');
    expect(result.matches[0].pages[0]).toEqual({ page: 2, boxes: [] });
  });
});
