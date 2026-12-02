import { describe, expect, it } from 'vitest';
import {
  buildInsideSearchUrl,
  isArchiveDataNode,
  parseInsideSearchResponse,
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
      pages: [{
        page: 14,
        pageWidth: 2134,
        pageHeight: 3328,
        boxes: [{ l: 10, t: 20, r: 30, b: 40 }],
      }],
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
