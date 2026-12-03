/**
 * @fileoverview Request construction and response parsing for Internet Archive full-text search.
 * @module services/archive-metadata/inside-search
 */

export interface InsidePageBox {
  b?: number;
  l?: number;
  r?: number;
  t?: number;
}

export interface InsideSearchPage {
  /** BookReader's zero-based accessible-page index, resolved from scandata leafNum. */
  bookReaderIndex?: number;
  boxes: InsidePageBox[];
  page: number;
  pageHeight?: number;
  /** Exact BookReader page URL, based on the accessible index rather than a guessed page label. */
  pageUrl?: string;
  pageWidth?: number;
  /** Printed page label stored in scandata.xml; it may be absent or non-numeric. */
  printedPageNumber?: string;
}

export interface InsideSearchMatch {
  pages: InsideSearchPage[];
  text: string;
}

export interface InsideSearchResponse {
  bodyLength?: number;
  error?: string;
  indexed?: boolean;
  leaf0Missing?: boolean;
  matches: InsideSearchMatch[];
  pageCount?: number;
  scanDataStatus?: 'available' | 'missing' | 'unavailable';
}

/** A match found in one OCR document while searching every volume of an Archive item. */
export interface InsideBookSearchMatch extends InsideSearchMatch {
  /** Exact BookReader document prefix used for this result. */
  doc: string;
  /** Query variant that produced this result. */
  query: string;
}

/** A document/query pair that could not be searched; other successful results remain usable. */
export interface InsideBookSearchFailure {
  doc: string;
  message: string;
  query: string;
}

/** Consolidated results from a bounded, multi-document book search. */
export interface InsideBookSearchResponse {
  documents: string[];
  documentsTruncated: boolean;
  failures: InsideBookSearchFailure[];
  matches: InsideBookSearchMatch[];
  queryVariants: string[];
  scanDataStatus: 'available' | 'missing' | 'unavailable';
  truncated: boolean;
}

/** Archive data-node hostnames only; never let item metadata direct requests to another host. */
export function isArchiveDataNode(value: unknown): value is string {
  return typeof value === 'string' && /^ia[0-9]+(?:\.[a-z0-9-]+)*\.archive\.org$/i.test(value);
}

/** Construct the official inside.php request with every parameter safely URL-encoded. */
export function buildInsideSearchUrl(
  host: string,
  identifier: string,
  doc: string,
  path: string,
  query: string,
): string {
  if (!isArchiveDataNode(host)) throw new TypeError('Invalid Internet Archive data-node host.');
  if (!/^\/\d+\/items\/[^/?#]+$/.test(path)) {
    throw new TypeError('Invalid Internet Archive item storage path.');
  }
  let pathIdentifier = '';
  try {
    pathIdentifier = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
  } catch {
    throw new TypeError('Invalid Internet Archive item storage path.');
  }
  if (pathIdentifier !== identifier) {
    throw new TypeError('The storage path does not belong to this Internet Archive item.');
  }

  const url = new URL('/fulltext/inside.php', `https://${host}`);
  const expression = query.trim();
  const phrase = /^".*"$/.test(expression)
    ? expression
    : `"${expression.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

  url.search = new URLSearchParams({
    item_id: identifier,
    doc,
    path,
    q: phrase,
    pre_tag: '{{{',
    post_tag: '}}}',
    callback: 'iaCallback',
  }).toString();
  return url.toString();
}

export interface ScanPageReference {
  /** Monotonically increasing page index in BookReader, excluding suppressed leaves. */
  bookReaderIndex: number;
  /** Printed page label, as recorded by the Archive. */
  printedPageNumber?: string;
}

/** Decode the small set of XML entities that may occur in a page-number label. */
function decodeXmlText(value: string): string {
  const decodeCodePoint = (raw: string, radix: number): string => {
    const point = Number.parseInt(raw, radix);
    return Number.isInteger(point) && point >= 0 && point <= 0x10ffff
      ? String.fromCodePoint(point)
      : '';
  };

  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => decodeCodePoint(hex, 16))
    .replace(/&#(\d+);/g, (_match, decimal: string) => decodeCodePoint(decimal, 10))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

/**
 * Parse the pageData entries in scandata.xml and reproduce BookReader's page-index rules:
 * every leaf is visible except one explicitly marked addToAccessFormats=false. The inside.php
 * par[].page value is the scan leaf number, not the accessible page index.
 */
export function parseScanDataPageMap(xml: string): Map<number, ScanPageReference> {
  const pages = new Map<number, ScanPageReference>();
  const pagePattern = /<page\b([^>]*)>([\s\S]*?)<\/page\s*>/gi;
  let accessibleIndex = 0;
  let match: RegExpExecArray | null;

  while (true) {
    match = pagePattern.exec(xml);
    if (match === null) break;
    const attributes = match[1] ?? '';
    const content = match[2] ?? '';
    const leafMatch = /\bleafNum\s*=\s*(["'])(\d+)\1/i.exec(attributes);
    if (!leafMatch) continue;

    const leafNumber = Number(leafMatch[2] ?? '');
    if (!Number.isSafeInteger(leafNumber)) continue;

    const accessMatch = /<addToAccessFormats\b[^>]*>([\s\S]*?)<\/addToAccessFormats\s*>/i.exec(
      content,
    );
    const isSuppressed =
      accessMatch !== null && decodeXmlText(accessMatch[1] ?? '').toLowerCase() === 'false';
    if (isSuppressed) continue;

    const printedMatch = /<pageNumber\b[^>]*>([\s\S]*?)<\/pageNumber\s*>/i.exec(content);
    const printedPageNumber = printedMatch ? decodeXmlText(printedMatch[1] ?? '') : '';

    // Match BookReader's leafNumToIndex: the first accessible entry for a leaf wins.
    if (!pages.has(leafNumber)) {
      pages.set(leafNumber, {
        bookReaderIndex: accessibleIndex,
        ...(printedPageNumber && { printedPageNumber }),
      });
    }
    accessibleIndex += 1;
  }

  return pages;
}

/** Resolve inside.php leaf numbers against the accessible page sequence in scandata.xml. */
export function attachScanPageReferences(
  response: InsideSearchResponse,
  pageMap: Map<number, ScanPageReference>,
  identifier: string,
): InsideSearchResponse {
  const book = encodeURIComponent(identifier);
  return {
    ...response,
    scanDataStatus: 'available',
    matches: response.matches.map((match) => ({
      ...match,
      pages: match.pages.map((page) => {
        const reference = pageMap.get(page.page);
        if (!reference) return page;
        return {
          ...page,
          bookReaderIndex: reference.bookReaderIndex,
          ...(reference.printedPageNumber && { printedPageNumber: reference.printedPageNumber }),
          pageUrl: `https://archive.org/details/${book}/page/n${reference.bookReaderIndex}/mode/1up`,
        };
      }),
    })),
  };
}

const finiteInteger = (value: unknown): number | undefined => {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
};

const finiteNumber = (value: unknown): number | undefined => {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(number) ? number : undefined;
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * Parse either JSON or the JSONP wrapper returned by inside.php. Only the fields needed by
 * callers are retained; malformed page entries and boxes are ignored rather than guessed.
 */
export function parseInsideSearchResponse(body: string): InsideSearchResponse {
  const trimmed = body.trim();
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first < 0 || last < first) throw new TypeError('Search Inside returned no JSON object.');

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(first, last + 1));
  } catch {
    throw new TypeError('Search Inside returned invalid JSON.');
  }

  const root = asRecord(parsed);
  if (!root) throw new TypeError('Search Inside returned a non-object response.');

  const matches: InsideSearchMatch[] = [];
  if (Array.isArray(root.matches)) {
    for (const rawMatch of root.matches) {
      const match = asRecord(rawMatch);
      if (typeof match?.text !== 'string') continue;
      const pages: InsideSearchPage[] = [];
      if (Array.isArray(match.par)) {
        for (const rawPage of match.par) {
          const page = asRecord(rawPage);
          const pageNumber = finiteInteger(page?.page);
          if (pageNumber === undefined) continue;

          const boxes = Array.isArray(page?.boxes)
            ? page.boxes.flatMap((rawBox) => {
                const box = asRecord(rawBox);
                if (!box) return [];
                const left = finiteNumber(box.l);
                const top = finiteNumber(box.t);
                const right = finiteNumber(box.r);
                const bottom = finiteNumber(box.b);
                const coordinates: InsidePageBox = {
                  ...(left !== undefined && { l: left }),
                  ...(top !== undefined && { t: top }),
                  ...(right !== undefined && { r: right }),
                  ...(bottom !== undefined && { b: bottom }),
                };
                return [coordinates];
              })
            : [];

          const pageWidth = finiteNumber(page?.page_width);
          const pageHeight = finiteNumber(page?.page_height);
          pages.push({
            page: pageNumber,
            ...(pageWidth !== undefined && { pageWidth }),
            ...(pageHeight !== undefined && { pageHeight }),
            boxes,
          });
        }
      }
      matches.push({ text: match.text, pages });
    }
  }

  const pageCount = finiteInteger(root.page_count);
  const bodyLength = finiteInteger(root.body_length);
  return {
    matches,
    ...(pageCount !== undefined && { pageCount }),
    ...(bodyLength !== undefined && { bodyLength }),
    ...(typeof root.leaf0_missing === 'boolean' && { leaf0Missing: root.leaf0_missing }),
    ...(typeof root.indexed === 'boolean' && { indexed: root.indexed }),
    ...(typeof root.error === 'string' && { error: root.error.slice(0, 1_000) }),
  };
}
