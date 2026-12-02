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
          pageUrl: 'https://archive.org/details/book_identifier/page/n13/mode/1up',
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
    expect(result.doc).toBe('Book Title');
    expect(result.matches).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(result.matches[0].pages[0]).toMatchObject({
      scan_leaf_number: 14,
      bookreader_page_index: 13,
      printed_page_number: '12',
      page_url: 'https://archive.org/details/book_identifier/page/n13/mode/1up',
      page_width: 2134,
      page_height: 3328,
      boxes: [{ l: 10, t: 20, r: 30, b: 40 }],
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

  it('renders all fields needed to interpret and verify a match', () => {
    const output = {
      identifier: 'book_identifier',
      doc: 'book_identifier',
      query: 'the phrase',
      book_url: 'https://archive.org/details/book_identifier',
      page_count: 200,
      body_length: 12345,
      indexed: true,
      leaf0_missing: false,
      scandata_status: 'available',
      truncated: true,
      matches: [
        {
          text: 'A line with {{{the phrase}}} inside it.',
          pages: [
            {
              scan_leaf_number: 14,
              bookreader_page_index: 13,
              printed_page_number: '12',
              page_url: 'https://archive.org/details/book_identifier/page/n13/mode/1up',
              page_width: 2134,
              page_height: 3328,
              boxes: [{ l: 10, t: 20, r: 30, b: 40 }],
            },
          ],
        },
      ],
      api_error: 'diagnostic',
    };
    const rendered = iaSearchInside.format!(output)
      .map((b) => b.text ?? '')
      .join('\n');

    for (const field of [
      'book_identifier',
      'the phrase',
      '200',
      '12,345',
      'available',
      'no',
      '**More matches available:** yes',
      'Scan leaf 14',
      'BookReader index 13',
      'printed page 12',
      '**Scan metadata:** available',
      '2134 × 3328',
      '"l":10',
      'diagnostic',
    ]) {
      expect(rendered).toContain(field);
    }
  });

  it('passes the successful handler response through the complete MCP tool contract', async () => {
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
    expect(content).toContain('Scan leaf 14');
    expect(content).toContain('Word boxes:');
  });
});
