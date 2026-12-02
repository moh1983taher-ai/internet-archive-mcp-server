/**
 * @fileoverview Tests for the MCP page-image tool and its binary image content block.
 * @module tests/tools/ia-get-page-image.tool.test
 */

import {
  createMockContext,
  getContentBlocks,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { iaGetPageImage } from '@/mcp-server/tools/definitions/ia-get-page-image.tool.js';

vi.mock('@/services/archive-metadata/archive-metadata-service.js', () => ({
  getArchiveMetadataService: vi.fn(),
}));

import { getArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';

const mockService = { getPageImage: vi.fn() };
const sampleImage = {
  base64: '/9j/2Q==',
  mimeType: 'image/jpeg' as const,
  sizeInBytes: 4,
  source: 'jp2' as const,
  url: 'https://archive.org/download/book_identifier/page-image.jpg',
  width: 1389,
  height: 1963,
};

beforeEach(() => {
  vi.clearAllMocks();
  (getArchiveMetadataService as ReturnType<typeof vi.fn>).mockReturnValue(mockService);
  mockService.getPageImage.mockResolvedValue(sampleImage);
});

describe('iaGetPageImage', () => {
  it('emits the scanned page as an MCP image content block, not structured base64', async () => {
    const ctx = createMockContext({ errors: iaGetPageImage.errors });
    const result = await iaGetPageImage.handler(
      iaGetPageImage.input.parse({
        identifier: 'book_identifier',
        doc: 'Book Title',
        scan_leaf_number: 162,
        bookreader_page_index: 162,
      }),
      ctx,
    );

    expect(mockService.getPageImage).toHaveBeenCalledWith(
      'book_identifier',
      'Book Title',
      162,
      162,
      'auto',
      'large',
      ctx,
      expect.objectContaining({ budgetSeconds: 55 }),
    );
    expect(getContentBlocks(ctx)).toEqual([
      { type: 'image', data: '/9j/2Q==', mimeType: 'image/jpeg' },
    ]);
    expect(result).toMatchObject({
      identifier: 'book_identifier',
      scan_leaf_number: 162,
      image_source: 'jp2',
      mime_type: 'image/jpeg',
      size_bytes: 4,
      image_width: 1389,
      image_height: 1963,
    });
    expect(JSON.stringify(result)).not.toContain('/9j/2Q==');
  });

  it('passes the complete tool contract with an image block', async () => {
    const result = await runToolContract(iaGetPageImage, {
      identifier: 'book_identifier',
      doc: 'Book Title',
      scan_leaf_number: 162,
    });

    expect(result.isError).toBeFalsy();
    expect(result.content.some((block) => block.type === 'image')).toBe(true);
    expect(result.content.some((block) => block.type === 'text')).toBe(true);
    expect(result.structuredContent).not.toHaveProperty('base64');
  });

  it('describes automatic direct image handoff and text-only results', () => {
    expect(iaGetPageImage.description).toContain(
      'automatically sends the original image and reading instruction',
    );
    expect(iaGetPageImage.description).toContain('hidden from the user');
    expect(iaGetPageImage.description).toContain('return only the corrected text');
    expect(iaGetPageImage.description).toContain('returns only the corrected text');
  });

  it('registers a linked MCP App resource for the ChatGPT image handoff UI', () => {
    expect(iaGetPageImage._meta).toMatchObject({
      ui: { resourceUri: 'ui://internet-archive/page-image.html' },
      'ui/resourceUri': 'ui://internet-archive/page-image.html',
    });
  });

  it('formats structured metadata first for the linked image UI', async () => {
    const result = await runToolContract(iaGetPageImage, {
      identifier: 'book_identifier',
      doc: 'Book Title',
      scan_leaf_number: 162,
      bookreader_page_index: 162,
    });

    const textBlocks = result.content.filter(
      (block): block is { type: 'text'; text: string } => block.type === 'text',
    );
    expect(textBlocks).toHaveLength(2);
    expect(JSON.parse(textBlocks[0].text)).toMatchObject({
      identifier: 'book_identifier',
      doc: 'Book Title',
      scan_leaf_number: 162,
      bookreader_page_index: 162,
      image_source: 'jp2',
      mime_type: 'image/jpeg',
    });
    expect(textBlocks[1].text).toContain('Image URL');
    expect(result.content[0]).toMatchObject({
      type: 'image',
      mimeType: 'image/jpeg',
    });
  });
});
