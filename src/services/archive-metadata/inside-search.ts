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
  boxes: InsidePageBox[];
  page: number;
  pageHeight?: number;
  pageWidth?: number;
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
}

/** Archive data-node hostnames only; never let item metadata direct requests to another host. */
export function isArchiveDataNode(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^ia[0-9]+(?:\.[a-z0-9-]+)*\.archive\.org$/i.test(value)
  );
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

const finiteInteger = (value: unknown): number | undefined => {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
};

const finiteNumber = (value: unknown): number | undefined => {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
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
                const coordinates: InsidePageBox = {
                  ...(finiteNumber(box.l) !== undefined && { l: finiteNumber(box.l) }),
                  ...(finiteNumber(box.t) !== undefined && { t: finiteNumber(box.t) }),
                  ...(finiteNumber(box.r) !== undefined && { r: finiteNumber(box.r) }),
                  ...(finiteNumber(box.b) !== undefined && { b: finiteNumber(box.b) }),
                };
                return [coordinates];
              })
            : [];

          pages.push({
            page: pageNumber,
            ...(finiteNumber(page?.page_width) !== undefined && {
              pageWidth: finiteNumber(page?.page_width),
            }),
            ...(finiteNumber(page?.page_height) !== undefined && {
              pageHeight: finiteNumber(page?.page_height),
            }),
            boxes,
          });
        }
      }
      matches.push({ text: match.text, pages });
    }
  }

  return {
    matches,
    ...(finiteInteger(root.page_count) !== undefined && {
      pageCount: finiteInteger(root.page_count),
    }),
    ...(finiteInteger(root.body_length) !== undefined && {
      bodyLength: finiteInteger(root.body_length),
    }),
    ...(typeof root.leaf0_missing === 'boolean' && { leaf0Missing: root.leaf0_missing }),
    ...(typeof root.indexed === 'boolean' && { indexed: root.indexed }),
    ...(typeof root.error === 'string' && { error: root.error.slice(0, 1_000) }),
  };
}
