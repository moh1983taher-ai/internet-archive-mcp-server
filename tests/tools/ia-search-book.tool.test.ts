/**
 * @fileoverview Tests for Internet Archive book search across all or one OCR document.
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

const pageUrl = 'https://archive.org/details/book_identifier/volume%202/page/n159/mode/1up';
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
          pageIndexSource: 'hocr_pageindex',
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
  it('searches all OCR documents by default and returns the exact page link with its source document', async () => {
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
      undefined,
      true,
    );
    expect(result).toEqual({
      matches: [
        {
          document: 'volume 2',
          text: 'A passage with {{{target phrase}}}.',
          pages: [
            {
              scan_leaf_number: 159,
              page_index_source: 'hocr_pageindex',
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

  it('normalizes an OCR manifest filename supplied as doc to its document key', async () => {
    mockService.searchInsideBook.mockResolvedValue(sampleResponse);
    const input = iaSearchBook.input.parse({
      identifier: 'book_identifier',
      query: 'target phrase',
      doc: 'volume 2_djvu.txt',
    });
    await iaSearchBook.handler(input, createMockContext());

    expect(mockService.searchInsideBook).toHaveBeenCalledWith(
      'book_identifier',
      ['target phrase'],
      20,
      10,
      expect.anything(),
      expect.objectContaining({ budgetSeconds: 55 }),
      'volume 2',
      true,
    );
  });

  it('infers the OCR document from a /download/ item URL naming the OCR file', async () => {
    mockService.searchInsideBook.mockResolvedValue(sampleResponse);
    const input = iaSearchBook.input.parse({
      identifier: 'https://archive.org/download/book_identifier/volume%202_djvu.txt',
      query: 'target phrase',
    });
    await iaSearchBook.handler(input, createMockContext());

    expect(mockService.searchInsideBook).toHaveBeenCalledWith(
      'book_identifier',
      ['target phrase'],
      20,
      10,
      expect.anything(),
      expect.objectContaining({ budgetSeconds: 55 }),
      'volume 2',
      true,
    );
  });

  it('attempts visual verification even when a legacy caller sets false', async () => {
    mockService.searchInsideBook.mockResolvedValue(sampleResponse);
    const input = iaSearchBook.input.parse({
      identifier: 'book_identifier',
      query: 'target phrase',
      verify_page_number: false,
    });
    await iaSearchBook.handler(input, createMockContext());
    expect(mockService.searchInsideBook).toHaveBeenCalledWith(
      'book_identifier',
      ['target phrase'],
      20,
      10,
      expect.anything(),
      expect.anything(),
      undefined,
      true,
    );
  });

  it('labels the scan sequence separately from the Archive page label', () => {
    const rendered = iaSearchBook.format!({
      matches: [
        {
          document: 'volume 2',
          text: 'A passage with target phrase.',
          pages: [
            {
              scan_leaf_number: 159,
              page_index_source: 'hocr_pageindex',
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

    expect(rendered).toContain('**ملف OCR / المجلد:** volume 2');
    expect(rendered).toContain('**رقم الورقة التسلسلي:** 159');
    expect(rendered).toContain('**رقم الصفحة المسجل في بيانات الأرشيف:** 160');
    expect(rendered).toContain('page_index_source):** hocr_pageindex');
    expect(rendered).toContain(`[فتح الصفحة المحددة](${pageUrl})`);
    expect(rendered).toContain('لم يتوفر تحقق بصري من الرقم المطبوع');
    expect(rendered).toContain('لم يتوفر تحقق بصري من النص');
    expect(rendered).not.toContain('BookReader index');
    expect(rendered).not.toContain('Dimensions');
  });

  it('still returns a scan leaf and direct page link when the Archive has no page label', () => {
    const rendered = iaSearchBook.format!({
      matches: [
        {
          document: 'volume 2',
          text: 'A passage without a page label.',
          pages: [{ scan_leaf_number: 6, page_url: pageUrl }],
        },
      ],
      search_incomplete: 'لا',
      truncated: 'لا',
    })
      .map((block) => block.text ?? '')
      .join('\n');

    expect(rendered).toContain('**رقم الورقة التسلسلي:** 6');
    expect(rendered).toContain(`[فتح الصفحة المحددة](${pageUrl})`);
  });

  it('passes the explicit visual verification flag and preserves all three page references', async () => {
    mockService.searchInsideBook.mockResolvedValue({
      ...sampleResponse,
      matches: sampleResponse.matches.map((match) => ({
        ...match,
        pages: match.pages.map((page) => ({
          ...page,
          visualPageNumber: '161',
          visualText: 'النص المقروء',
        })),
      })),
    });
    const input = iaSearchBook.input.parse({
      identifier: 'book_identifier',
      query: 'target phrase',
      verify_page_number: true,
    });
    const result = await iaSearchBook.handler(input, createMockContext());

    expect(mockService.searchInsideBook).toHaveBeenCalledWith(
      'book_identifier',
      ['target phrase'],
      20,
      10,
      expect.anything(),
      expect.objectContaining({ budgetSeconds: 55 }),
      undefined,
      true,
    );
    expect(result.matches[0]?.pages[0]).toEqual({
      scan_leaf_number: 159,
      page_index_source: 'hocr_pageindex',
      printed_page_number: '160',
      visual_page_number: '161',
      visual_text: 'النص المقروء',
      page_url: pageUrl,
    });
    const rendered = iaSearchBook.format!(result)
      .map((block) => block.text ?? '')
      .join('\n');

    expect(rendered).toContain('**رقم الورقة التسلسلي:** 159');
    expect(rendered).toContain('**رقم الصفحة المسجل في بيانات الأرشيف:** 160');
    expect(rendered).toContain('**رقم الصفحة المقروء بصريًا:** 161 (Gemini).');
    expect(rendered).toContain(`[فتح الصفحة المحددة](${pageUrl})`);
    expect(rendered).not.toContain('لم يتوفر تحقق بصري');
  });

  it('reports incomplete OCR coverage without hiding that more matches may exist', () => {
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
    const content = result.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    expect(content).toContain('**رقم الورقة التسلسلي:** 159');
    expect(content).toContain(`[فتح الصفحة المحددة](${pageUrl})`);
    expect(content).toContain('volume 2');
  });
});
