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

const insideSearchPageSchema = z
  .object({
    scan_leaf_number: z
      .number()
      .describe('Internal scan leaf number; it is not the printed page number.'),
    bookreader_page_index: z
      .number()
      .optional()
      .describe('Zero-based visible BookReader page index.'),
    printed_page_number: z
      .string()
      .optional()
      .describe(
        'Page label recorded in scandata.xml; provisional metadata that must be checked against the page image.',
      ),
    page_url: z
      .string()
      .optional()
      .describe('Direct BookReader link to the exact page containing the OCR match.'),
  })
  .describe('Exact page location for one matching OCR passage.');

const insideSearchMatchSchema = z
  .object({
    text: z
      .string()
      .describe('The matching OCR passage, with matched words marked by triple braces.'),
    pages: z
      .array(insideSearchPageSchema)
      .describe('Scanned pages containing this matching passage.'),
  })
  .describe('One matching OCR passage and its page locations.');

export const iaSearchInside = tool('ia_search_inside', {
  title: 'Search Inside an Internet Archive Book',
  description: `Search one Internet Archive OCR document with inside.php. Returns the matching OCR text and, when scandata.xml is available, the direct BookReader page link and the page label recorded by the Archive. The page label is provisional metadata, not visually verified; advise the user to check it against the linked page. Do not retrieve or analyze page images in routine searches. For multi-volume books, prefer ia_search_book; use this tool only when the relevant OCR document is already known. The document key defaults to the item identifier; for a multi-document item, pass doc as the BookReader document prefix. The query is sent as a phrase search unless already enclosed in double quotes.`,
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
      .array(insideSearchMatchSchema)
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
        })),
      })),
      ...(result.error && { api_error: result.error }),
    };
  },

  format: (result) => {
    const lines = [
      `**الكتاب:** [${escapeMarkdownInline(result.identifier)}](${result.book_url})`,
    ];

    result.matches.forEach((match) => {
      if (match.pages.length === 0) {
        lines.push('', '**النص المطابق في OCR:**', escapeMarkdownInline(match.text));
        lines.push('لم يتم تحديد رابط الصفحة لهذا المقطع.');
        return;
      }

      for (const page of match.pages) {
        lines.push('', '**النص المطابق في OCR:**', escapeMarkdownInline(match.text));
        if (page.printed_page_number) {
          const label = escapeMarkdownInline(page.printed_page_number);
          lines.push(
            page.page_url
              ? `**رقم الصفحة وفق بيانات الأرشيف:** [${label}](${page.page_url})`
              : `**رقم الصفحة وفق بيانات الأرشيف:** ${label}`,
            '_تنبيه: الرقم مأخوذ من scandata.xml ولم يُتحقق منه بصريًا؛ يرجى التأكد من مطابقته للرقم المطبوع في الصفحة._',
          );
        } else {
          lines.push(
            '**رقم الصفحة المطبوع:** غير متوفر في بيانات الأرشيف.',
            `**رقم الورقة التسلسلي في الأرشيف:** ${page.scan_leaf_number} (ليس رقم الصفحة المطبوع).`,
            ...(page.page_url
              ? [`**رابط الورقة المطابقة:** [فتح الصفحة مباشرة](${page.page_url})`]
              : ['رابط الصفحة المطابقة غير متوفر.']),
          );
        }
      }
    });

    if (result.matches.length === 0) {
      lines.push(
        '',
        'لم يعثر فهرس OCR على العبارة. ولا يثبت ذلك خلو الكتاب منها؛ فقد تؤثر أخطاء OCR أو نقص الفهرسة.',
      );
    }
    if (result.truncated) {
      lines.push('', 'تنبيه: توجد نتائج إضافية لم تُعرض بسبب حد النتائج.');
    }
    if (result.api_error) {
      lines.push('', `**تنبيه من خدمة الأرشيف:** ${escapeMarkdownInline(result.api_error)}`);
    }
    return [{ type: 'text', text: lines.join('\\n') }];
  },
});
