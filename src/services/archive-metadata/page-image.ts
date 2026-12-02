/**
 * @fileoverview Safe Internet Archive page-image URL construction and JPEG inspection.
 * @module services/archive-metadata/page-image
 */

const DOWNLOAD_BASE = 'https://archive.org/download';

/** One safe, opaque component of an Archive item's download path. */
export function isSafeArchivePathComponent(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 300 &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !value.includes('\\\\') &&
    !value.includes('?') &&
    !value.includes('#') &&
    !/[\u0000-\u001f]/u.test(value)
  );
}

export type PageImagePreference = 'auto' | 'jp2' | 'bookreader';
export type PageImageDeliverySource = 'jp2' | 'bookreader';
export type BookReaderImageSize = 'small' | 'medium' | 'large';

export interface ArchivePageImage {
  /** Base64-encoded JPEG bytes, emitted separately as MCP image content. */
  base64: string;
  height?: number;
  mimeType: 'image/jpeg';
  sizeInBytes: number;
  source: PageImageDeliverySource;
  url: string;
  width?: number;
}

/** A BookReader document prefix is one archive path component, never a caller-supplied URL. */
function assertDocumentPrefix(doc: string): void {
  if (!doc.trim() || !isSafeArchivePathComponent(doc)) {
    throw new TypeError('Invalid Internet Archive document prefix.');
  }
}

/**
 * Archive's ZIP-as-directory route converts one JP2 member to JPEG without downloading the ZIP.
 * IA scan members conventionally use a four-digit, zero-padded leaf number (e.g. _0162.jp2).
 */
export function buildJp2PageImageUrl(identifier: string, doc: string, leaf: number): string {
  if (
    !identifier.trim() ||
    identifier.length > 1024 ||
    identifier === '.' ||
    identifier === '..' ||
    identifier.includes('/') ||
    identifier.includes('\\\\') ||
    identifier.includes('?') ||
    identifier.includes('#') ||
    /[\u0000-\u001f]/u.test(identifier)
  ) {
    throw new TypeError('Invalid Internet Archive item identifier.');
  }
  if (!Number.isSafeInteger(leaf) || leaf < 0) {
    throw new TypeError('Invalid scan leaf number.');
  }
  assertDocumentPrefix(doc);

  const zipName = doc + '_jp2.zip';
  const directoryName = doc + '_jp2';
  const memberName = doc + '_' + String(leaf).padStart(4, '0') + '.jp2';

  return (
    DOWNLOAD_BASE +
    '/' + encodeURIComponent(identifier) +
    '/' + encodeURIComponent(zipName) +
    '/' + encodeURIComponent(directoryName) +
    '/' + encodeURIComponent(memberName) +
    '&ext=jpg'
  );
}

/** BookReader's pre-rendered JPEG fallback; pageIndex is the zero-based visible page index. */
export function buildBookReaderPageImageUrl(
  identifier: string,
  pageIndex: number,
  size: BookReaderImageSize,
): string {
  if (
    !identifier.trim() ||
    identifier.length > 1024 ||
    identifier === '.' ||
    identifier === '..' ||
    identifier.includes('/') ||
    identifier.includes('\\\\') ||
    identifier.includes('?') ||
    identifier.includes('#') ||
    /[\u0000-\u001f]/u.test(identifier)
  ) {
    throw new TypeError('Invalid Internet Archive item identifier.');
  }
  if (!Number.isSafeInteger(pageIndex) || pageIndex < 0) {
    throw new TypeError('Invalid BookReader page index.');
  }

  return (
    DOWNLOAD_BASE +
    '/' + encodeURIComponent(identifier) +
    '/page/n' + String(pageIndex) + '_' + size + '.jpg'
  );
}

/** Confirm an actual JPEG payload rather than accepting an HTML error page with status 200. */
export function isJpegBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

/** Read dimensions from JPEG SOF markers without a native image dependency. */
export function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (!isJpegBytes(bytes)) return;

  const startOfFrame = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
  ]);
  let offset = 2;

  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset];
    offset += 1;

    if (marker === undefined) return;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 1 >= bytes.length) return;

    const segmentLength = (bytes[offset] ?? 0) * 256 + (bytes[offset + 1] ?? 0);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return;

    if (startOfFrame.has(marker) && segmentLength >= 7) {
      const height = (bytes[offset + 3] ?? 0) * 256 + (bytes[offset + 4] ?? 0);
      const width = (bytes[offset + 5] ?? 0) * 256 + (bytes[offset + 6] ?? 0);
      if (width > 0 && height > 0) return { width, height };
      return;
    }

    offset += segmentLength;
  }
}
