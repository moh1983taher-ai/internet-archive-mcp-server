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
  /** How the scan leaf was determined. */
  pageIndexSource?: 'hocr_pageindex' | 'inside_api';
  /** Exact BookReader page URL, based on the accessible index rather than a guessed page label. */
  pageUrl?: string;
  pageWidth?: number;
  /** Printed page label stored in scandata.xml; it may be absent or non-numeric. */
  printedPageNumber?: string;
  /** Printed number read by the optional vision model, distinct from metadata. */
  visualPageNumber?: string;
  /** Matching passage transcribed from this scan by Gemini, not Archive OCR. */
  visualText?: string;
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

/** Character interval for one scanned leaf in hocr_searchtext.txt. End is exclusive. */
export interface HocrPageRange {
  end: number;
  start: number;
}

/** Parse Archive hOCR text offsets, retaining empty intervals for textless scan leaves. */
export function parseHocrPageIndex(json: string): HocrPageRange[] {
  const parsed: unknown = JSON.parse(json);
  const root = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' &&
        parsed !== null &&
        Array.isArray((parsed as Record<string, unknown>).pages)
      ? (parsed as Record<string, unknown>).pages
      : undefined;
  if (!Array.isArray(root)) throw new TypeError('The hOCR page index is not an array.');

  return root.map((entry): HocrPageRange => {
    const record =
      typeof entry === 'object' && entry !== null && !Array.isArray(entry)
        ? (entry as Record<string, unknown>)
        : undefined;
    const start = Array.isArray(entry) ? Number(entry[0]) : Number(record?.start ?? record?.from);
    const end = Array.isArray(entry) ? Number(entry[1]) : Number(record?.end ?? record?.to);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      throw new TypeError('The hOCR page index contains an invalid text interval.');
    }
    return { start, end };
  });
}

interface NormalizedSearchText {
  offsets: number[];
  text: string;
}

/** Normalize OCR Arabic while retaining each normalized character's original text offset. */
function normalizeSearchText(value: string): NormalizedSearchText {
  let text = '';
  const offsets: number[] = [];
  let sourceOffset = 0;
  let pendingSpace = false;
  let pendingSpaceOffset = 0;

  for (const sourceCharacter of value) {
    const at = sourceOffset;
    sourceOffset += sourceCharacter.length;
    for (const rawCharacter of sourceCharacter.normalize('NFKC').toLowerCase()) {
      if (rawCharacter === '\u0640' || /\p{M}/u.test(rawCharacter)) continue;
      const character =
        rawCharacter === 'أ' || rawCharacter === 'إ' || rawCharacter === 'آ' || rawCharacter === 'ٱ'
          ? 'ا'
          : rawCharacter === 'ى'
            ? 'ي'
            : rawCharacter;
      if (/[\p{L}\p{N}]/u.test(character)) {
        if (pendingSpace && text.length > 0) {
          text += ' ';
          offsets.push(pendingSpaceOffset);
        }
        pendingSpace = false;
        text += character;
        offsets.push(at);
      } else {
        if (!pendingSpace) pendingSpaceOffset = at;
        pendingSpace = true;
      }
    }
  }
  return { text, offsets };
}

/** Find zero-based scan leaves whose hOCR [start, end) range contains a text passage. */
export function findHocrLeafNumbers(
  searchText: string,
  pageRanges: HocrPageRange[],
  candidates: string[],
  expectedPageCount?: number,
): number[] {
  const source = normalizeSearchText(searchText);
  for (const candidate of candidates) {
    const needle = normalizeSearchText(candidate.replace(/\{\{\{|\}\}\}/g, '')).text.trim();
    if (needle.length < 5) continue;
    const found = new Set<number>();
    let offset = source.text.indexOf(needle);
    while (offset >= 0) {
      const originalOffset = source.offsets[offset];
      if (originalOffset !== undefined) {
        const leaf = pageRanges.findIndex(
          (range) => range.start <= originalOffset && originalOffset < range.end,
        );
        if (leaf >= 0) found.add(leaf);
      }
      offset = source.text.indexOf(needle, offset + Math.max(1, needle.length));
    }
    if (found.size > 0 && (expectedPageCount === undefined || found.size === expectedPageCount)) {
      return [...found].sort((a, b) => a - b);
    }
  }
  return [];
}

/** Prefer hOCR offset resolution; retain Search Inside's page when alignment is unavailable. */
export function attachHocrPageIndexes(
  response: InsideSearchResponse,
  searchText: string,
  pageRanges: HocrPageRange[],
  query: string,
): InsideSearchResponse {
  return {
    ...response,
    matches: response.matches.map((match) => {
      const leaves = findHocrLeafNumbers(
        searchText,
        pageRanges,
        [match.text, query],
        match.pages.length,
      );
      if (leaves.length !== match.pages.length) {
        return {
          ...match,
          pages: match.pages.map((page) => ({ ...page, pageIndexSource: 'inside_api' as const })),
        };
      }
      return {
        ...match,
        pages: match.pages.map((page, index) => ({
          ...page,
          page: leaves[index] ?? page.page,
          pageIndexSource: 'hocr_pageindex' as const,
        })),
      };
    }),
  };
}

/** Resolve inside.php leaf numbers against the accessible page sequence in scandata.xml. */
export function attachScanPageReferences(
  response: InsideSearchResponse,
  pageMap: Map<number, ScanPageReference>,
  identifier: string,
  doc = identifier,
): InsideSearchResponse {
  const book = encodeURIComponent(identifier);
  const documentPath = doc !== identifier ? `/${encodeURIComponent(doc)}` : '';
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
          pageUrl: `https://archive.org/details/${book}${documentPath}/page/n${reference.bookReaderIndex}/mode/1up`,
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
