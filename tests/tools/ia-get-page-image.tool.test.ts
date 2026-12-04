/**
 * @fileoverview Tests for the opt-in page-image link tool.
 * @module tests/tools/ia-get-page-image.tool.test
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { iaGetPageImage } from '@/mcp-server/tools/definitions/ia-get-page-image.tool.js';

const pageUrl = 'https://archive.org/details/book_identifier/page/n162/mode/1up';
const imageUrl = 'https://archive.org/download/book_identifier/page/n162_large.jpg';

describe('iaGetPageImage', () => {
  it('constructs the direct JPEG link from the exact BookReader page URL', async () => {
    const result = await iaGetPageImage.handler(
      iaGetPageImage.input.parse({
        identifier: 'book_identifier',
        page_url: pageUrl,
      }),
      createMockContext(),
    );

    expect(result).toEqual({
      identifier: 'book_identifier',
      page_url: pageUrl,
      image_url: imageUrl,
    });
  });

  it('passes the complete tool contract and returns both useful links', async () => {
    const result = await runToolContract(iaGetPageImage, {
      identifier: 'book_identifier',
      page_url: pageUrl,
    });

    expect(result.isError).toBeFalsy();
    const text = result.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    expect(text).toContain(`[فتح الصورة مباشرة](${imageUrl})`);
    expect(text).toContain(`[فتح الصفحة المطلوبة مباشرة](${pageUrl})`);
    expect(result.content.some((block) => block.type === 'image')).toBe(false);
  });

  it('accepts and preserves a volume-specific BookReader page URL', async () => {
    const volumePageUrl =
      'https://archive.org/details/book_identifier/volume%202/page/n162/mode/1up';
    const result = await iaGetPageImage.handler(
      iaGetPageImage.input.parse({
        identifier: 'book_identifier',
        page_url: volumePageUrl,
      }),
      createMockContext(),
    );

    expect(result.page_url).toBe(volumePageUrl);
    expect(result.image_url).toBe(imageUrl);
  });

  it('rejects a page URL from another item or an untrusted host', async () => {
    await expect(
      iaGetPageImage.handler(
        iaGetPageImage.input.parse({
          identifier: 'book_identifier',
          page_url: 'https://example.com/details/book_identifier/page/n162/mode/1up',
        }),
        createMockContext(),
      ),
    ).rejects.toThrow('exact BookReader page URL');
  });

  it('does not download, upload, or trigger automatic visual reading', () => {
    expect(iaGetPageImage.description).toContain('explicitly asks');
    expect(iaGetPageImage.description).toContain('does not download, upload, or analyze');
  });
});
