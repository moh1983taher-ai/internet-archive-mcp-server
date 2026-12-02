/**
 * @fileoverview Tests for safe Archive page-image URL construction and JPEG inspection.
 * @module tests/services/page-image.test
 */

import { describe, expect, it } from 'vitest';
import {
  buildBookReaderPageImageUrl,
  buildJp2PageImageUrl,
  isJpegBytes,
  jpegDimensions,
} from '@/services/archive-metadata/page-image.js';

describe('page-image URL construction', () => {
  it('addresses one zero-padded JP2 member through Archive ZIP-as-directory conversion', () => {
    expect(buildJp2PageImageUrl('book_identifier', 'Book Title', 162)).toBe(
      'https://archive.org/download/book_identifier/Book%20Title_jp2.zip/Book%20Title_jp2/Book%20Title_0162.jp2&ext=jpg',
    );
  });

  it('uses BookReader visible page indexes for the fallback', () => {
    expect(buildBookReaderPageImageUrl('book_identifier', 159, 'large')).toBe(
      'https://archive.org/download/book_identifier/page/n159_large.jpg',
    );
  });

  it.each(['../secret', 'a/b', 'a\\b', ''])('rejects unsafe document prefixes: %s', (doc) => {
    expect(() => buildJp2PageImageUrl('book_identifier', doc, 1)).toThrow();
  });

  it('detects JPEG bytes and reads dimensions from a SOF marker', () => {
    const bytes = new Uint8Array([
      0xff,
      0xd8, // SOI
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      0x07,
      0xb3,
      0x05,
      0x6d,
      0x03,
      0x01,
      0x11,
      0x00,
      0x02,
      0x11,
      0x00,
      0x03,
      0x11,
      0x00,
      0xff,
      0xd9,
    ]);
    expect(isJpegBytes(bytes)).toBe(true);
    expect(jpegDimensions(bytes)).toEqual({ width: 1389, height: 1971 });
  });
});
