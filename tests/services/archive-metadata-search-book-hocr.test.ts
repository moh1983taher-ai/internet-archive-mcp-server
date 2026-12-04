/**
 * @fileoverview Verifies page resolution through Archive hOCR text offsets and page index sidecars.
 * @module tests/services/archive-metadata-search-book-hocr.test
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

const response = (body: string): Response => new Response(body);
const gzipResponse = async (body: string): Promise<Response> => {
  const compressed = new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(compressed);
};
const buildService = (): ArchiveMetadataService =>
  new ArchiveMetadataService({ mcpServerVersion: '0.0.0-test' } as AppConfig, {} as StorageService);
const deadline = () => startCallDeadline(new AbortController().signal);

describe('ArchiveMetadataService hOCR page-index resolution', () => {
  beforeEach(() => fetchWithTimeout.mockReset());

  it('maps the passage offset to the right scan leaf and constructs a volume-specific BookReader URL', async () => {
    const searchText = 'مقدمة قصيرة. ثم: ومنها أن الوتر واجب عند أبي حنيفة. خاتمة.';
    const passageOffset = searchText.indexOf('ومنها');
    const pageIndex = JSON.stringify([[0, passageOffset], [passageOffset, searchText.length]]);
    const inside = {
      matches: [{
        text: 'OCR passage {{{الوتر واجب}}}',
        par: [{ page: 0, boxes: [] }],
      }],
    };
    const metadata = {
      d1: 'ia800204.us.archive.org',
      dir: '/27/items/book_identifier',
      metadata: { title: 'Test book' },
      files: [
        { name: 'volume 2_djvu.txt', format: 'DjVuTXT' },
        { name: 'volume 2_hocr_searchtext.txt.gz', format: 'OCR Search Text' },
        { name: 'volume 2_hocr_pageindex.json.gz', format: 'OCR Page Index' },
        { name: 'volume 1_scandata.xml', format: 'Scandata' },
        { name: 'volume 2_scandata.xml', format: 'Scandata' },
      ],
    };

    fetchWithTimeout
      .mockResolvedValueOnce(response(JSON.stringify(metadata)))
      .mockResolvedValueOnce(response('iaCallback(' + JSON.stringify(inside) + ');'))
      .mockResolvedValueOnce(await gzipResponse(searchText))
      .mockResolvedValueOnce(await gzipResponse(pageIndex))
      .mockResolvedValueOnce(response(
        '<book><pageData>' +
        '<page leafNum="0"><pageNumber></pageNumber></page>' +
        '<page leafNum="1"><pageNumber>313</pageNumber></page>' +
        '</pageData></book>',
      ));

    const result = await buildService().searchInsideBook(
      'book_identifier',
      ['الوتر واجب'],
      20,
      10,
      createMockContext(),
      deadline(),
    );

    expect(fetchWithTimeout).toHaveBeenCalledTimes(5);
    const requestUrls = fetchWithTimeout.mock.calls.map(([url]) => String(url));
    expect(requestUrls).toEqual([
      'https://archive.org/metadata/book_identifier',
      expect.stringContaining('/fulltext/inside.php?'),
      'https://archive.org/download/book_identifier/volume%202_hocr_searchtext.txt.gz',
      'https://archive.org/download/book_identifier/volume%202_hocr_pageindex.json.gz',
      'https://archive.org/download/book_identifier/volume%202_scandata.xml',
    ]);

    expect(result.matches).toHaveLength(1);
    expect(result.matches[0].doc).toBe('volume 2');
    expect(result.matches[0].pages[0]).toMatchObject({
      page: 1,
      pageIndexSource: 'hocr_pageindex',
      bookReaderIndex: 1,
      printedPageNumber: '313',
      pageUrl: 'https://archive.org/details/book_identifier/volume%202/page/n1/mode/1up',
    });
  });
});
