/**
 * @fileoverview Tests for multi-volume Internet Archive book search.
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

const pageUrl = 'https://archive.org/details/book_identifier/page/n159/mode/1up';
const sampleResponse = {
  documents: ['volume 1', 'volume 2'],
  documentsTruncated: false,
  queryVariants: ['target phrase'],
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
          pageUrl,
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
  it('returns the scan-leaf number with the exact BookReader page link', async () => {
    mockService.searchInsideBook.mockResolvedValue(sampleResponse);
    const input = iaSearchBook.input.parse({
      identifier: 'book_identifier',
      query: 'target phrase',
    });
    const result = await iaSearchBook.handler(input, createMockContext());

    expect(mockService.searchInsideBook).toHaveBeenCalledWith(
      'book_identifier',
      ['target phrase'],
      20,
      10,
      expect.anything(),
      expect.objectContaining({ budgetSeconds: 55 }),
    );
    expect(result).toEqual({
      matches: [
        {
          text: 'A passage with {{{target phrase}}}.',
          pages: [
            {
              scan_leaf_number: 159,
              printed_page_number: '160',
              page_url: pageUrl,
            },
          ],
        },
      ],
      search_incomplete: 'لا',
      truncated: 'لا',
    });
  });

  it('labels the sequential number as provisional and displays the Archive label only as a cross-check', () => {
    const rendered = iaSearchBook.format!({
      matches: [
        {
          text: 'A passage with target phrase.',
          pages: [
            {
              scan_leaf_number: 159,
              printed_page_number: '160',
              page_url: pageUrl,
            },
          ],
        },
      ],
      search_incomplete: 'لا',
      truncated: 'لا',
    })
      .map((block) => block.text ?? '')
      .join('\n');

    expect(rendered).toContain('**رقم الصفحة (وفق التسلسل):** 159');
    expect(rendered).toContain(`[فتح الصفحة مباشرة](${pageUrl})`);
    expect(rendered).toContain('للمقارنة، رقم الصفحة في بيانات الأرشيف:** 160');
    expect(rendered).toContain('يجب التأكد من مطابقته للرقم المطبوع');
    expect(rendered).not.toContain('volume 2');
    expect(rendered).not.toContain('BookReader index');
    expect(rendered).not.toContain('Dimensions');
  });

  it('still gives the provisional scan-leaf number when no page label is supplied', () => {
    const rendered = iaSearchBook.format!({
      matches: [
        {
          text: 'A passage without a page label.',
          pages: [{ scan_leaf_number: 6, page_url: pageUrl }],
        },
      ],
      search_incomplete: 'لا',
      truncated: 'لا',
    })
      .map((block) => block.text ?? '')
      .join('\n');

    expect(rendered).toContain('**رقم الصفحة (وفق التسلسل):** 6');
    expect(rendered).toContain(`[فتح الصفحة مباشرة](${pageUrl})`);
    expect(rendered).toContain('يجب التأكد من مطابقته للرقم المطبوع');
  });

  it('reports incomplete OCR coverage without exposing volume diagnostics', () => {
    const rendered = iaSearchBook.format!({
      matches: [],
      search_incomplete: 'نعم',
      truncated: 'لا',
    })
      .map((block) => block.text ?? '')
      .join('\n');

    expect(rendered).toContain('هل البحث غير مكتمل؟** نعم');
    expect(rendered).toContain('هل توجد نتائج إضافية؟** لا');
  });

  it('passes the complete MCP tool contract', async () => {
    mockService.searchInsideBook.mockResolvedValue(sampleResponse);
    const result = await runToolContract(iaSearchBook, {
      identifier: 'book_identifier',
      query: 'target phrase',
    });

    expect(result.isError).toBeFalsy();
    const text = result.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    expect(text).toContain('**رقم الصفحة (وفق التسلسل):** 159');
    expect(text).toContain(`[فتح الصفحة مباشرة](${pageUrl})`);
    expect(text).toContain('يجب التأكد من مطابقته للرقم المطبوع');
    expect(text).not.toContain('volume 2');
  });
});
