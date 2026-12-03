/**
 * @fileoverview Tests for the unified multi-volume Internet Archive book search tool.
 * @module tests/tools/ia-search-book.tool.test
 */

import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { iaSearchBook } from '@/mcp-server/tools/definitions/ia-search-book.tool.js';

vi.mock('@/services/archive-metadata/archive-metadata-service.js', () => ({
  getArchiveMetadataService: vi.fn(),
}));

import { getArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';

const mockService = { searchInsideBook: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  (getArchiveMetadataService as ReturnType<typeof vi.fn>).mockReturnValue(mockService);
});

const sampleResponse = {
  documents: ['volume 1', 'volume 2'],
  documentsTruncated: false,
  queryVariants: ['target phrase', 'alternate phrase'],
  matches: [
    {
      doc: 'volume 2',
      query: 'target phrase',
      text: 'A passage with {{{target phrase}}}.',
      pages: [
        {
          page: 159,
          bookReaderIndex: 159,
          printedPageNumber: '160',
          pageUrl: 'https://archive.org/details/book_identifier/page/n159/mode/1up',
          pageWidth: 1389,
          pageHeight: 1963,
          boxes: [],
        },
      ],
    },
  ],
  truncated: false,
  failures: [],
  scanDataStatus: 'available',
};

describe('iaSearchBook', () => {
  it('searches the book with primary and alternate phrases and returns printed page metadata', async () => {
    mockService.searchInsideBook.mockResolvedValue(sampleResponse);
    const input = iaSearchBook.input.parse({
      identifier: 'book_identifier',
      query: 'target phrase',
      alternate_queries: ['alternate phrase'],
    });
    const result = await iaSearchBook.handler(input, createMockContext());

    expect(mockService.searchInsideBook).toHaveBeenCalledWith(
      'book_identifier',
      ['target phrase', 'alternate phrase'],
      20,
      20,
      expect.anything(),
      expect.objectContaining({ budgetSeconds: 55 }),
    );
    expect(result.matches[0]).toMatchObject({
      doc: 'volume 2',
      query: 'target phrase',
      pages: [{
        scan_leaf_number: 159,
        bookreader_page_index: 159,
        printed_page_number: '160',
        page_url: 'https://archive.org/details/book_identifier/page/n159/mode/1up',
      }],
    });
  });

  it('renders concise match passages and page links without scan-box diagnostics', () => {
    const rendered = iaSearchBook
      .format!({
        identifier: 'book_identifier',
        query_variants: ['target phrase'],
        documents: ['volume 2'],
        documents_truncated: false,
        matches: [
          {
            doc: 'volume 2',
            query: 'target phrase',
            text: 'A passage with target phrase.',
            pages: [
              {
                scan_leaf_number: 159,
                bookreader_page_index: 159,
                printed_page_number: '160',
                page_url: 'https://archive.org/details/book_identifier/page/n159/mode/1up',
              },
            ],
          },
        ],
        truncated: false,
        failures: [],
        scandata_status: 'available',
      })
      .map((block) => block.text ?? '')
      .join('\\n');

    expect(rendered).toContain('A passage with target phrase.');
    expect(rendered).toContain('printed label 160');
    expect(rendered).toContain('https://archive.org/details/book_identifier/page/n159/mode/1up');
    expect(rendered).not.toContain('Word boxes');
  });

  it('passes the successful response through the complete MCP tool contract', async () => {
    mockService.searchInsideBook.mockResolvedValue(sampleResponse);
    const result = await runToolContract(iaSearchBook, {
      identifier: 'book_identifier',
      query: 'target phrase',
    });

    expect(result.isError).toBeFalsy();
    const text = result.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\\n');
    expect(text).toContain('volume 2');
    expect(text).toContain('printed label 160');
  });
});
