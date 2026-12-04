/**
 * @fileoverview Service tests for searching all OCR documents of one Archive book.
 * @module tests/services/archive-metadata-search-book.test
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

const response = (body: string): Response => ({ text: async () => body }) as Response;

const buildService = (): ArchiveMetadataService =>
  new ArchiveMetadataService({ mcpServerVersion: '0.0.0-test' } as AppConfig, {} as StorageService);

const deadline = () => startCallDeadline(new AbortController().signal);

describe('ArchiveMetadataService.searchInsideBook', () => {
  beforeEach(() => {
    fetchWithTimeout.mockReset();
  });

  it('discovers OCR documents, searches every document and query, deduplicates, and maps printed labels', async () => {
    fetchWithTimeout.mockImplementation(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/metadata/book_identifier') {
        return response(
          JSON.stringify({
            d1: 'ia800204.us.archive.org',
            dir: '/27/items/book_identifier',
            metadata: { title: 'Test book' },
            files: [
              { name: 'شرح مختصر القدوري ج 1_djvu.txt', format: 'DjVuTXT' },
              { name: 'شرح مختصر القدوري ج 2_djvu.txt', format: 'DjVuTXT' },
              { name: 'تقريب الغريب _djvu.txt', format: 'DjVuTXT' },
              { name: 'cover.pdf', format: 'Text PDF' },
              { name: 'شرح مختصر القدوري ج 1_scandata.xml', format: 'Scandata' },
              { name: 'شرح مختصر القدوري ج 2_scandata.xml', format: 'Scandata' },
              { name: 'تقريب الغريب _scandata.xml', format: 'Scandata' },
            ],
          }),
        );
      }

      if (url.pathname === '/fulltext/inside.php') {
        const doc = url.searchParams.get('doc') ?? '';
        return response(
          `iaCallback(${JSON.stringify({
            matches: [
              {
                text: `OCR passage from ${doc} {{{target phrase}}}.`,
                par: [{ page: doc.includes('ج 1') || doc.includes('ج 2') ? 2 : 3, boxes: [] }],
              },
            ],
          })});`,
        );
      }

      if (url.pathname.endsWith('_scandata.xml')) {
        const doc = decodeURIComponent(url.pathname.split('/').pop() ?? '');
        const printed = doc.includes('ج 2') ? '29' : '17';
        return response(`<book><pageData>
          <page leafNum="0"><pageNumber></pageNumber></page>
          <page leafNum="1"><pageNumber></pageNumber></page>
          <page leafNum="2"><pageNumber>${printed}</pageNumber></page>
          <page leafNum="3"><pageNumber>44</pageNumber></page>
        </pageData></book>`);
      }

      throw new Error(`Unexpected request: ${input}`);
    });

    const result = await buildService().searchInsideBook(
      'book_identifier',
      ['target phrase', 'target phrase alternate'],
      20,
      20,
      createMockContext(),
      deadline(),
    );

    expect(result.documents).toEqual(
      expect.arrayContaining(['شرح مختصر القدوري ج 1', 'شرح مختصر القدوري ج 2', 'تقريب الغريب ']),
    );
    expect(result.queryVariants).toEqual(['target phrase', 'target phrase alternate']);
    expect(result.documentsTruncated).toBe(false);
    expect(result.scanDataStatus).toBe('available');
    expect(result.truncated).toBe(false);
    expect(result.failures).toEqual([]);
    expect(result.matches).toHaveLength(3);
    expect(result.matches.find((match) => match.doc === 'شرح مختصر القدوري ج 1')).toMatchObject({
      doc: 'شرح مختصر القدوري ج 1',
      query: 'target phrase',
      pages: [{ page: 2, bookReaderIndex: 2, printedPageNumber: '17' }],
    });
    expect(result.matches.find((match) => match.doc === 'شرح مختصر القدوري ج 2')).toMatchObject({
      doc: 'شرح مختصر القدوري ج 2',
      pages: [{ page: 2, bookReaderIndex: 2, printedPageNumber: '29' }],
    });
    expect(result.matches.some((match) => match.doc === 'تقريب الغريب ')).toBe(true);
    expect(new Set(result.matches.map((match) => match.doc)).size).toBe(3);
    expect(fetchWithTimeout).toHaveBeenCalledTimes(1 + 6 + 3);
  });

  it('searches only the requested OCR document when one volume is selected', async () => {
    fetchWithTimeout.mockImplementation(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/metadata/book_identifier') {
        return response(
          JSON.stringify({
            d1: 'ia800204.us.archive.org',
            dir: '/27/items/book_identifier',
            metadata: { title: 'Test book' },
            files: [
              { name: 'volume 1_djvu.txt', format: 'DjVuTXT' },
              { name: 'volume 2_djvu.txt', format: 'DjVuTXT' },
              { name: 'volume 2_scandata.xml', format: 'Scandata' },
            ],
          }),
        );
      }
      if (url.pathname === '/fulltext/inside.php') {
        expect(url.searchParams.get('doc')).toBe('volume 2');
        return response(
          'iaCallback(' +
            JSON.stringify({
              matches: [
                {
                  text: 'Selected volume passage {{{target phrase}}}.',
                  par: [{ page: 2, boxes: [] }],
                },
              ],
            }) +
            ');',
        );
      }
      if (url.pathname.endsWith('_scandata.xml')) {
        return response(
          '<book><pageData>' +
            '<page leafNum="0"><pageNumber></pageNumber></page>' +
            '<page leafNum="1"><pageNumber></pageNumber></page>' +
            '<page leafNum="2"><pageNumber>23</pageNumber></page>' +
            '</pageData></book>',
        );
      }
      throw new Error(`Unexpected request: ${input}`);
    });

    const result = await buildService().searchInsideBook(
      'book_identifier',
      ['target phrase'],
      1,
      10,
      createMockContext(),
      deadline(),
      'volume 2',
    );

    expect(result.documents).toEqual(['volume 2']);
    expect(result.documentsTruncated).toBe(false);
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({
      doc: 'volume 2',
      pages: [{ page: 2, printedPageNumber: '23' }],
    });
    const insideCalls = fetchWithTimeout.mock.calls.filter(([input]) =>
      String(input).includes('/fulltext/inside.php'),
    );
    expect(insideCalls).toHaveLength(1);
  });

  it('reuses item routing and volume scan metadata across repeated searches', async () => {
    const service = buildService();
    fetchWithTimeout.mockImplementation(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/metadata/book_identifier') {
        return response(
          JSON.stringify({
            d1: 'ia800204.us.archive.org',
            dir: '/27/items/book_identifier',
            metadata: { title: 'Test book' },
            files: [
              { name: 'volume 1_djvu.txt', format: 'DjVuTXT' },
              { name: 'volume 1_scandata.xml', format: 'Scandata' },
            ],
          }),
        );
      }
      if (url.pathname === '/fulltext/inside.php') {
        return response(
          'iaCallback(' +
            JSON.stringify({
              matches: [
                {
                  text: 'Passage {{{target phrase}}}.',
                  par: [{ page: 2, boxes: [] }],
                },
              ],
            }) +
            ');',
        );
      }
      if (url.pathname.endsWith('_scandata.xml')) {
        return response(
          '<book><pageData>' +
            '<page leafNum="0"><pageNumber></pageNumber></page>' +
            '<page leafNum="1"><pageNumber></pageNumber></page>' +
            '<page leafNum="2"><pageNumber>23</pageNumber></page>' +
            '</pageData></book>',
        );
      }
      throw new Error(`Unexpected request: ${input}`);
    });

    const search = () =>
      service.searchInsideBook(
        'book_identifier',
        ['target phrase'],
        1,
        10,
        createMockContext(),
        deadline(),
        'volume 1',
      );

    const first = await search();
    const second = await search();

    expect(first.matches[0]?.pages[0]).toMatchObject({
      page: 2,
      printedPageNumber: '23',
    });
    expect(second.matches[0]?.pages[0]).toMatchObject({
      page: 2,
      printedPageNumber: '23',
    });
    expect(
      fetchWithTimeout.mock.calls.filter(([input]) =>
        String(input).includes('/metadata/book_identifier'),
      ),
    ).toHaveLength(1);
    expect(
      fetchWithTimeout.mock.calls.filter(([input]) =>
        String(input).includes('/fulltext/inside.php'),
      ),
    ).toHaveLength(2);
    expect(
      fetchWithTimeout.mock.calls.filter(([input]) =>
        String(input).endsWith('_scandata.xml'),
      ),
    ).toHaveLength(1);
  });

  it('rejects a requested document that is not present in the searchable OCR manifest', async () => {
    fetchWithTimeout.mockResolvedValueOnce(
      response(
        JSON.stringify({
          d1: 'ia800204.us.archive.org',
          dir: '/27/items/book_identifier',
          metadata: { title: 'Test book' },
          files: [{ name: 'volume 1_djvu.txt', format: 'DjVuTXT' }],
        }),
      ),
    );

    await expect(
      buildService().searchInsideBook(
        'book_identifier',
        ['phrase'],
        20,
        10,
        createMockContext(),
        deadline(),
        'missing volume',
      ),
    ).rejects.toMatchObject({
      data: { reason: 'ocr_document_not_found', document: 'missing volume' },
    });
    expect(fetchWithTimeout).toHaveBeenCalledTimes(1);
  });

  it('fails clearly when the item has no searchable OCR documents', async () => {
    fetchWithTimeout.mockResolvedValueOnce(
      response(
        JSON.stringify({
          d1: 'ia800204.us.archive.org',
          dir: '/27/items/no_ocr',
          metadata: { title: 'No OCR' },
          files: [{ name: 'cover.pdf', format: 'Text PDF' }],
        }),
      ),
    );

    await expect(
      buildService().searchInsideBook(
        'no_ocr',
        ['phrase'],
        20,
        20,
        createMockContext(),
        deadline(),
      ),
    ).rejects.toMatchObject({
      data: { reason: 'no_ocr_document' },
    });
    expect(fetchWithTimeout).toHaveBeenCalledTimes(1);
  });
});
