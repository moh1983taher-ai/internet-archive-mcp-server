/**
 * @fileoverview Search a scanned Internet Archive book using its inside.php full-text index.
 * @module mcp-server/tools/definitions/ia-search-inside
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';
import { requireItemReference } from '@/services/archive-metadata/item-reference.js';
import { startCallDeadline } from '@/services/call-deadline.js';

/** Infer inside.php's document key when the caller supplied a direct OCR-file URL. */
function inferredDocument(identifier: string, file?: string): string {
  if (!file) return identifier;
  const name = file.split('/').at(-1) ?? file;
  return name.replace(/_(?:djvu|abbyy)\.(?:txt|xml|gz)$/i, '').replace(/\.(?:txt|xml|gz)$/i, '');
}

export const iaSearchInside = tool('ia_search_inside', {
  title: 'Search Inside an Internet Archive Book',
  description: `Search within one scanned Internet Archive book using the Archive inside.php full-text index. Returns matching OCR passages, scan leaf numbers, page dimensions, and word-box coordinates. When the item has scandata.xml, the tool maps each leaf to the visible BookReader page index, returns the printed page label recorded in scandata.xml when present, and supplies a direct page URL. A printed label from scandata is metadata, not visual OCR of the page image; inspect the scan when the label is missing or needs confirmation. The document key defaults to the item identifier; for a multi-document item or a book whose document name differs from the identifier, pass doc as the BookReader document prefix (usually the OCR filename without the _djvu.txt or _abbyy.gz suffix). The query is sent as a phrase search unless already enclosed in double quotes.`,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    identifier: z
      .string()
      .trim()
      .min(1, 'Provide an Internet Archive item identifier or archive.org item URL.')
      .describe(
        'Internet Archive item identifier, such as "prideprejudice00aust", or an archive.org item URL. For a specific document file, a /download/ URL can name that file.',
      ),
    query: z
      .string()
      .trim()
      .min(1, 'The search phrase must not be blank.')
      .max(500, 'The search phrase must be 500 characters or fewer.')
      .describe('A distinctive word or phrase to search within the scanned book’s OCR text.'),
    doc: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .optional()
      .describe(
        'Optional BookReader document key. Omit for a single-document item; for multiple documents, use the document prefix shown in the BookReader search request, usually the OCR filename without its _djvu.txt or _abbyy.gz suffix.',
      ),
    max_matches: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .describe('Maximum number of matching passages to return (default 10, maximum 50).'),
  }),

  output: z.object({
    identifier: z.string().describe('The Internet Archive item identifier.'),
    doc: z.string().describe('The BookReader document key used for the search.'),
    query: z.string().describe('The search phrase supplied by the caller.'),
    book_url: z.string().describe('Link to the Internet Archive book viewer.'),
    page_count: z.number().optional().describe('Number of OCR pages indexed for this document.'),
    scandata_status: z
      .enum(['available', 'missing', 'unavailable'])
      .describe(
        'Whether scan metadata was available to map OCR leaves to visible pages and printed page labels.',
      ),
    body_length: z.number().optional().describe('Length of the indexed OCR text.'),
    indexed: z.boolean().optional().describe('Whether the item reports an active full-text index.'),
    leaf0_missing: z
      .boolean()
      .optional()
      .describe('Whether the first OCR page is missing from the index.'),
    truncated: z
      .boolean()
      .describe('True when more matching passages exist than max_matches permits.'),
    matches: z
      .array(
        z
          .object({
            text: z
              .string()
              .describe('The matching OCR passage, with matched words marked by triple braces.'),
            pages: z
              .array(
                z
                  .object({
                    scan_leaf_number: z
                      .number()
                      .describe(
                        'Scan leaf number returned by inside.php; it is not itself the printed page number.',
                      ),
                    bookreader_page_index: z
                      .number()
                      .optional()
                      .describe(
                        'Zero-based visible page index after excluding leaves suppressed by scandata.xml.',
                      ),
                    printed_page_number: z
                      .string()
                      .optional()
                      .describe(
                        'Printed page label recorded in scandata.xml; absent when the scan metadata has no label.',
                      ),
                    page_url: z
                      .string()
                      .optional()
                      .describe(
                        'Direct BookReader URL for the visible page, when the scan leaf mapping is available.',
                      ),
                    page_width: z
                      .number()
                      .optional()
                      .describe('Page image width in pixels, when supplied.'),
                    page_height: z
                      .number()
                      .optional()
                      .describe('Page image height in pixels, when supplied.'),
                    boxes: z
                      .array(
                        z
                          .object({
                            l: z.number().optional().describe('Left coordinate of a word box.'),
                            t: z.number().optional().describe('Top coordinate of a word box.'),
                            r: z.number().optional().describe('Right coordinate of a word box.'),
                            b: z.number().optional().describe('Bottom coordinate of a word box.'),
                          })
                          .describe('Bounding box around one matched word.'),
                      )
                      .describe('Word bounding boxes supplied by the OCR search index.'),
                  })
                  .describe('A scanned page on which the matching passage occurs.'),
              )
              .describe('Scanned pages containing this matching passage.'),
          })
          .describe('One matching OCR passage and its page locations.'),
      )
      .describe('OCR passages matching the phrase, with their scanned-page locations.'),
    api_error: z
      .string()
      .optional()
      .describe('An error reported by the Archive full-text service.'),
  }),

  errors: [
    {
      reason: 'invalid_identifier',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'identifier is not a bare Internet Archive item identifier or an archive.org item URL.',
      recovery: 'Use an identifier returned by ia_search_items or a URL under archive.org/details.',
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'item_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The item does not exist or is dark/restricted in the Internet Archive.',
      recovery: 'Verify the identifier with ia_search_items or ia_get_item.',
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'archive_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The metadata API or inside.php did not return a usable response within the request deadline.',
      recovery: 'Retry later, or verify the book and its OCR index in the Internet Archive viewer.',
      severity: 'warning',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const deadline = startCallDeadline(ctx.signal);
    const item = requireItemReference(input.identifier, ctx);
    const doc = input.doc || inferredDocument(item.identifier, item.file);
    const result = await getArchiveMetadataService().searchInside(
      item.identifier,
      doc,
      input.query,
      ctx,
      deadline,
    );
    const matches = result.matches.slice(0, input.max_matches);

    ctx.log.info('Internet Archive book searched', {
      identifier: item.identifier,
      doc,
      matchCount: matches.length,
      matchesTruncated: result.matches.length > matches.length,
    });

    return {
      identifier: item.identifier,
      doc,
      query: input.query,
      book_url: `https://archive.org/details/${encodeURIComponent(item.identifier)}`,
      ...(result.pageCount !== undefined && { page_count: result.pageCount }),
      ...(result.bodyLength !== undefined && { body_length: result.bodyLength }),
      ...(result.indexed !== undefined && { indexed: result.indexed }),
      ...(result.leaf0Missing !== undefined && { leaf0_missing: result.leaf0Missing }),
      scandata_status: result.scanDataStatus ?? 'missing',
      truncated: result.matches.length > matches.length,
      matches: matches.map((match) => ({
        text: match.text,
        pages: match.pages.map((page) => ({
          scan_leaf_number: page.page,
          ...(page.bookReaderIndex !== undefined && {
            bookreader_page_index: page.bookReaderIndex,
          }),
          ...(page.printedPageNumber !== undefined && {
            printed_page_number: page.printedPageNumber,
          }),
          ...(page.pageUrl !== undefined && { page_url: page.pageUrl }),
          ...(page.pageWidth !== undefined && { page_width: page.pageWidth }),
          ...(page.pageHeight !== undefined && { page_height: page.pageHeight }),
          boxes: page.boxes,
        })),
      })),
      ...(result.error && { api_error: result.error }),
    };
  },

  format: (result) => {
    const lines = [
      `**Book:** [${escapeMarkdownInline(result.identifier)}](${result.book_url})`,
      `**Document:** ${escapeMarkdownInline(result.doc)}`,
      `**Search phrase:** ${escapeMarkdownInline(result.query)}`,
      `**OCR pages indexed:** ${result.page_count?.toLocaleString() ?? 'not reported'}`,
      `**Scan metadata:** ${result.scandata_status}`,
      `**Indexed OCR text length:** ${result.body_length?.toLocaleString() ?? 'not reported'}`,
      `**Index status:** ${result.indexed === undefined ? 'not reported' : result.indexed ? 'available' : 'unavailable'}`,
      `**First OCR leaf missing:** ${result.leaf0_missing === undefined ? 'not reported' : result.leaf0_missing ? 'yes' : 'no'}`,
      `**Matches returned:** ${result.matches.length}`,
      `**truncated:** ${result.truncated ? 'yes' : 'no'}`,
    ];

    result.matches.forEach((match, index) => {
      lines.push('', `**Match ${index + 1}:**`, escapeMarkdownInline(match.text));
      for (const page of match.pages) {
        lines.push(
          `- Scan leaf ${page.scan_leaf_number}${page.bookreader_page_index !== undefined ? ` → BookReader index ${page.bookreader_page_index}` : ''}${page.printed_page_number ? ` → printed page ${escapeMarkdownInline(page.printed_page_number)}` : ''}`,
          ...(page.page_url ? [`  Page link: ${page.page_url}`] : []),
          `  Dimensions: ${page.page_width ?? 'unknown'} × ${page.page_height ?? 'unknown'}`,
          `  Word boxes: ${escapeMarkdownInline(JSON.stringify(page.boxes))}`,
        );
      }
    });

    if (result.matches.length === 0)
      lines.push('', 'No matching passages were returned by the full-text index.');
    if (result.api_error)
      lines.push('', `**Archive service note:** ${escapeMarkdownInline(result.api_error)}`);
    lines.push(
      '',
      '_The printed page label is taken from scandata.xml when present. If scan metadata is unavailable, only the internal scan leaf is reported; no printed page number is inferred._',
    );
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
