/**
 * @fileoverview Tests for the opt-in page-image link tool.
 * @module tests/tools/ia-get-page-image.tool.test
 */

import { createMockContext, getContentBlocks, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { iaGetPageImage } from '@/mcp-server/tools/definitions/ia-get-page-image.tool.js';

vi.mock('@/services/archive-metadata/archive-metadata-service.js', () => ({
  getArchiveMetadataService: vi.fn(),
}));

import { getArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';

const mockService = { getPageImage: vi.fn() };
const pageUrl = 'https://archive.org/details/book_identifier/page/n162/mode/1up';
const imageUrl = 'https://archive.org/download/book_identifier/page/n162_large.jpg';

beforeEach(() => {
  vi.clearAllMocks();
  (getArchiveMetadataService as ReturnType<typeof vi.fn>).mockReturnValue(mockService);
  mockService.getPageImage.mockResolvedValue({
    base64: '/9j/2Q==',
    mimeType: 'image/jpeg',
    sizeInBytes: 4,
    source: 'bookreader',
    url: imageUrl,
    width: 1389,
    height: 1963,
  });
});

describe('iaGetPageImage', () => {
  it('retrieves the exact page image and returns its direct URL without attaching image bytes', async () => {
    const ctx = createMockContext({ errors: iaGetPageImage.errors });
    const result = await iaGetPageImage.handler(
      iaGetPageImage.input.parse({
        identifier: 'book_identifier',
        page_url: pageUrl,
      }),
      ctx,
    );

    expect(mockService.getPageImage).toHaveBeenCalledWith(
      'book_identifier',
      'book_identifier',
      162,
      162,
      'bookreader',
      'large',
      ctx,
      expect.objectContaining({ budgetSeconds: 55 }),
    );
    expect(result).toEqual({
      identifier: 'book_identifier',
      page_url: pageUrl,
      image_url: imageUrl,
    });
    expect(getContentBlocks(ctx).some((block) => block.type === 'image')).toBe(false);
  });

  it('passes the complete tool contract and returns a direct image link', async () => {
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
    expect(text).toContain(`[فتح الصفحة في العارض](${pageUrl})`);
    expect(result.content.some((block) => block.type === 'image')).toBe(false);
  });

  it('rejects a page URL from another item or an untrusted host', async () => {
    const ctx = createMockContext({ errors: iaGetPageImage.errors });
    await expect(
      iaGetPageImage.handler(
        iaGetPageImage.input.parse({
          identifier: 'book_identifier',
          page_url: 'https://example.com/details/book_identifier/page/n162/mode/1up',
        }),
        ctx,
      ),
    ).rejects.toThrow('exact BookReader page URL');
  });

  it('does not upload the page image or trigger automatic visual reading', () => {
    expect(iaGetPageImage.description).toContain('explicitly asks');
    expect(iaGetPageImage.description).toContain('does not upload the image');
    expect(iaGetPageImage.description).not.toContain('sendFollowUpMessage');
  });
});
