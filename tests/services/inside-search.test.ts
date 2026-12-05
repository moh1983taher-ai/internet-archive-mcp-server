import { describe, expect, it } from 'vitest';
import {
  attachScanPageReferences,
  buildInsideSearchUrl,
  findHocrLeafNumbers,
  isArchiveDataNode,
  parseHocrPageIndex,
  parseInsideSearchResponse,
  parseScanDataPageMap,
} from '@/services/archive-metadata/inside-search.js';

describe('inside.php request construction', () => {
  it('accepts an Internet Archive data node and encodes every query parameter', () => {
    const url = new URL(
      buildInsideSearchUrl(
        'ia800204.us.archive.org',
        'book_identifier',
        'A title with spaces',
        '/27/items/book_identifier',
        'a phrase with spaces',
      ),
    );

    expect(url.hostname).toBe('ia800204.us.archive.org');
    expect(url.pathname).toBe('/fulltext/inside.php');
    expect(url.searchParams.get('item_id')).toBe('book_identifier');
    expect(url.searchParams.get('doc')).toBe('A title with spaces');
    expect(url.searchParams.get('path')).toBe('/27/items/book_identifier');
    expect(url.searchParams.get('q')).toBe('"a phrase with spaces"');
    expect(url.searchParams.get('pre_tag')).toBe('{{{');
    expect(url.searchParams.get('post_tag')).toBe('}}}');
    expect(url.searchParams.get('callback')).toBe('iaCallback');
  });

  it('rejects a non-Archive host and a path for another item', () => {
    expect(isArchiveDataNode('example.com')).toBe(false);
    expect(() =>
      buildInsideSearchUrl(
        'example.com',
        'book_identifier',
        'book_identifier',
        '/27/items/book_identifier',
        'phrase',
      ),
    ).toThrow(/data-node host/);
    expect(() =>
      buildInsideSearchUrl(
        'ia800204.us.archive.org',
        'book_identifier',
        'book_identifier',
        '/27/items/other_item',
        'phrase',
      ),
    ).toThrow(/does not belong/);
  });
});

describe('inside.php response parsing', () => {
  it('parses JSONP and preserves OCR page references and word boxes', () => {
    const result = parseInsideSearchResponse(`iaCallback({
      "page_count": 224,
      "body_length": 475677,
      "leaf0_missing": true,
      "indexed": true,
      "matches": [{
        "text": "A phrase {{{matched}}} in context",
        "par": [{
          "page": 14,
          "page_width": 2134,
          "page_height": 3328,
          "boxes": [{"l": 10, "t": 20, "r": 30, "b": 40}]
        }]
      }]
    });`);

    expect(result.pageCount).toBe(224);
    expect(result.bodyLength).toBe(475677);
    expect(result.indexed).toBe(true);
    expect(result.leaf0Missing).toBe(true);
    expect(result.matches[0]).toEqual({
      text: 'A phrase {{{matched}}} in context',
      pages: [
        {
          page: 14,
          pageWidth: 2134,
          pageHeight: 3328,
          boxes: [{ l: 10, t: 20, r: 30, b: 40 }],
        },
      ],
    });
  });

  it('treats a valid response without matches as an ordinary no-match result', () => {
    expect(parseInsideSearchResponse('{"matches":[],"indexed":true}')).toEqual({
      matches: [],
      indexed: true,
    });
  });

  it('rejects malformed response bodies', () => {
    expect(() => parseInsideSearchResponse('<html>not JSON</html>')).toThrow(/no JSON object/);
  });
});

describe('scandata page mapping', () => {
  it('maps scan leaf numbers to visible BookReader indexes and printed labels', () => {
    const xml = `<?xml version="1.0"?>
      <book>
        <pageData>
          <page leafNum="0"><pageNumber></pageNumber><addToAccessFormats>true</addToAccessFormats></page>
          <page leafNum="1"><pageNumber>i</pageNumber></page>
          <page leafNum="2"><pageNumber>Calibration</pageNumber><addToAccessFormats>false</addToAccessFormats></page>
          <page leafNum="3"><pageNumber>1</pageNumber><addToAccessFormats>true</addToAccessFormats></page>
          <page leafNum="4"><pageNumber>2</pageNumber></page>
        </pageData>
      </book>`;
    const map = parseScanDataPageMap(xml);

    expect(map.get(0)).toEqual({ bookReaderIndex: 0 });
    expect(map.get(1)).toEqual({ bookReaderIndex: 1, printedPageNumber: 'i' });
    expect(map.has(2)).toBe(false);
    expect(map.get(3)).toEqual({ bookReaderIndex: 2, printedPageNumber: '1' });
    expect(map.get(4)).toEqual({ bookReaderIndex: 3, printedPageNumber: '2' });
  });

  it('does not suppress a leaf when addToAccessFormats is absent', () => {
    const map = parseScanDataPageMap(
      '<pageData><page leafNum="8"><pageNumber>v</pageNumber></page></pageData>',
    );
    expect(map.get(8)).toEqual({ bookReaderIndex: 0, printedPageNumber: 'v' });
  });

  it('adds a stable BookReader URL using the accessible index, not the printed label', () => {
    const resolved = attachScanPageReferences(
      {
        matches: [
          {
            text: 'match',
            pages: [
              { page: 3, boxes: [] },
              { page: 7, boxes: [] },
            ],
          },
        ],
      },
      new Map([
        [3, { bookReaderIndex: 2, printedPageNumber: '1' }],
        [7, { bookReaderIndex: 6 }],
      ]),
      'book id',
    );

    expect(resolved.scanDataStatus).toBe('available');
    expect(resolved.matches[0].pages).toEqual([
      {
        page: 3,
        boxes: [],
        bookReaderIndex: 2,
        printedPageNumber: '1',
        pageUrl: 'https://archive.org/details/book%20id/page/n2/mode/1up',
      },
      {
        page: 7,
        boxes: [],
        bookReaderIndex: 6,
        pageUrl: 'https://archive.org/details/book%20id/page/n6/mode/1up',
      },
    ]);
  });
});

describe('hOCR page index', () => {
  it('retains a textless leaf without shifting the following scan numbers', () => {
    const ranges = parseHocrPageIndex(
      JSON.stringify([
        [0, 7, 553, 45953],
        [7, 7, 45953, 46000],
        [7, 19, 46000, 67826],
      ]),
    );
    expect(ranges).toEqual([
      { start: 0, end: 7 },
      { start: 7, end: 7 },
      { start: 7, end: 19 },
    ]);
    expect(findHocrLeafNumbers('مقدمة. الوتر واجب', ranges, ['الوتر واجب'])).toEqual([2]);
  });

  it('continues to reject reversed, negative and nonnumeric intervals', () => {
    for (const index of ['[[8,7]]', '[[-1,5]]', '[["bad",7]]']) {
      expect(() => parseHocrPageIndex(index)).toThrow(/invalid text interval/);
    }
  });
});
