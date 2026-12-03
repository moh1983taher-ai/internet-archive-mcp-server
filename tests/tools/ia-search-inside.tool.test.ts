/**
 * @fileoverview Tests for the ia_search_inside tool.
 * @module tests/tools/ia-search-inside.tool.test
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { iaSearchInside } from '@/mcp-server/tools/definitions/ia-search-inside.tool.js';

vi.mock('@/services/archive-metadata/archive-metadata-service.js', () => ({
  getArchiveMetadataService: vi.fn(),
}));

import { getArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';

const mockService = { searchInside: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  (getArchiveMetadataService as ReturnType<typeof vi.fn>).mockReturnValue(mockService);
});

const pageUrl = 'https://archive.org/details/book_identifier/page/n13/mode/1up';
const sampleResponse = {
  pageCount: 200,
  bodyLength: 12345,
  indexed: true,
  leaf0Missing: false,
  scanDataStatus: 'available' as const,
  error: undefined,
  matches: [
    {
      text: 'A line with {{{the phrase}}} inside it.',
      pages: [
        {
          page: 14,
          bookReaderIndex: 13,
          printedPageNumber: '12',
          pageUrl,
          pageWidth: 2134,
          pageHeight: 3328,
          boxes: [{ l: 10, t: 20, r: 30, b: 40 }],
        },
      ],
    },
    {
      text: 'A second occurrence of {{{the phrase}}}.',
      pages: [{ page: 28, boxes: [] }],
    },
  ],
};

describe('iaSearchInside', () => {
  it('uses the item identifier and infers the document prefix from an OCR-file URL', async () => {
    mockService.searchInside.mockResolvedValue(sampleResponse);

    const input = iaSearchInside.input.parse({
      identifier: 'https://archive.org/download/book_identifier/Book%20Title_abbyy.gz',
      query: 'the phrase',
      max_matches: 1,
    });
    const result = await iaSearchInside.handler(input, createMockContext());

    expect(mockService.searchInside).toHaveBeenCalledWith(
      'book_identifier',
      'Book Title',
      'the phrase',
      expect.anything(),
      expect.objectContaining({ budgetSeconds: 55 }),
    );
    expect(result.matches).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(result.matches[0].pages[0]).toEqual({
      scan_leaf_number: 14,
      bookreader_page_index: 13,
      printed_page_number: '12',
      page_url: pageUrl,
    });
  });

  it('uses the item identifier as the default document key', async () => {
    mockService.searchInside.mockResolvedValue({ matches: [] });

    const input = iaSearchInside.input.parse({ identifier: 'book_identifier', query: 'phrase' });
    const result = await iaSearchInside.handler(input, createMockContext());

    expect(mockService.searchInside).toHaveBeenCalledWith(
      'book_identifier',
      'book_identifier',
      'phrase',
      expect.anything(),
      expect.anything(),
    );
    expect(result.matches).toEqual([]);
  });

  it('renders a direct page link beside the OCR passage and clearly qualifies the page label', () => {
    const output = {
      identifier: 'book_identifier',
      query: 'the phrase',
      truncated: true,
      matches: [
        {
          text: 'A line with the phrase inside it.',
          pages: [
            {
              scan_leaf_number: 14,
              bookreader_page_index: 13,
              printed_page_number: '12',
              page_url: pageUrl,
            },
          ],
        },
        {
          text: 'A second occurrence.',
          pages: [{ scan_leaf_number: 28 }],
        },
      ],
    };
    const rendered = iaSearchInside.format!(output)
      .map((b) => b.text ?? '')
      .join('\n');

    expect(rendered).toContain('A line with the phrase inside it.');
    expect(rendered).toContain(`[12](${pageUrl})`);
    expect(rendered).toContain('لم يُتحقق منه بصريًا');
    expect(rendered).toContain('رقم الورقة التسلسلي في الأرشيف:** 28');
    expect(rendered).toContain('توجد نتائج إضافية لم تُعرض');
    expect(rendered).not.toContain('Word boxes');
    expect(rendered).not.toContain('2134 × 3328');
    expect(rendered).not.toContain('BookReader index');
  });

  it('passes the compact response through the complete MCP tool contract', async () => {
    mockService.searchInside.mockResolvedValue(sampleResponse);

    const result = await runToolContract(iaSearchInside, {
      identifier: 'book_identifier',
      query: 'the phrase',
    });

    expect(result.isError).toBeFalsy();
    const content = result.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    expect(content).toContain(`[12](${pageUrl})`);
    expect(content).toContain('لم يُتحقق منه بصريًا');
    expect(content).not.toContain('Word boxes');
  });
});
