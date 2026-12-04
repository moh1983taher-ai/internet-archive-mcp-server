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
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Sequential scan-leaf number, returned as a provisional page number that must be checked against the printed page.',
      ),
    page_index_source: z
      .enum(['hocr_pageindex', 'inside_api'])
      .optional()
      .describe(
        'Whether the scan leaf was mapped from hOCR text offsets or retained from Search Inside.',
      ),
    printed_page_number: z
      .string()
      .optional()
      .describe(
        'Page label recorded in scandata.xml; provisional metadata that must be checked against the page image.',
      ),
    page_url: z
      .string()
      .optional()
      .describe(
        'Direct link to the exact Internet Archive BookReader page containing the OCR match. Opening this link navigates immediately to that scanned page, rather than opening the general book view.',
      ),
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
  description: `Search one known Internet Archive OCR document with inside.php. When hOCR sidecars exist, match the passage in hocr_searchtext.txt.gz and map its character offset through hocr_pageindex.json.gz to the exact scan leaf; otherwise retain the Search Inside page as a fallback. Use the scandata.xml file belonging to this exact document to map that leaf to BookReader's visible page index. The page_url includes the document prefix when needed, so it opens the exact page within the correct volume. The scan-leaf number is not a verified printed page number; tell the researcher to check the printed number on the scan. Do not retrieve page images unless explicitly requested; then call ia_get_page_image with the exact page_url. For multi-volume books, prefer ia_search_book. The query is sent as a phrase search unless already enclosed in double quotes.`,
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
    matches: z
      .array(insideSearchMatchSchema)
      .describe('OCR passages linked directly to their exact scanned pages.'),
    truncated: z
      .enum(['نعم', 'لا'])
      .describe('نعم when more matching passages exist than max_matches permits; otherwise لا.'),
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
      truncated: result.matches.length > matches.length ? ('نعم' as const) : ('لا' as const),
      matches: matches.map((match) => ({
        text: match.text,
        pages: match.pages.map((page) => ({
          scan_leaf_number: page.page,
          ...(page.pageIndexSource && { page_index_source: page.pageIndexSource }),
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
      `**الكتاب:** [${escapeMarkdownInline(result.identifier)}](https://archive.org/details/${encodeURIComponent(result.identifier)})`,
    ];

    result.matches.forEach((match) => {
      if (match.pages.length === 0) {
        lines.push('', '**النص المطابق في OCR:**', escapeMarkdownInline(match.text));
        lines.push('لم يتم تحديد رابط الصفحة لهذا المقطع.');
        return;
      }

      for (const page of match.pages) {
        lines.push('', '**النص المطابق في OCR:**', escapeMarkdownInline(match.text));
        if (page.scan_leaf_number !== undefined) {
          const number = String(page.scan_leaf_number);
          lines.push(`**رقم الصفحة (وفق التسلسل):** ${number}`);
        } else if (page.printed_page_number) {
          lines.push(
            `**رقم الصفحة المسجل في بيانات الأرشيف:** ${escapeMarkdownInline(page.printed_page_number)}`,
          );
        } else {
          lines.push('**رقم الصفحة:** لم يُحدَّد.');
        }

        if (page.page_index_source !== undefined) {
          const sourceLabel =
            page.page_index_source === 'hocr_pageindex'
              ? 'مطابقة موضع النص مع فهرس الصفحات'
              : 'رقم الورقة الذي أعادته خدمة البحث داخل الأرشيف';
          lines.push(`**مصدر تحديد موضع الورقة (page_index_source):** ${sourceLabel}.`);
        }
        if (page.printed_page_number && page.scan_leaf_number !== undefined) {
          lines.push(
            `**للمقارنة، رقم الصفحة في بيانات الأرشيف:** ${escapeMarkdownInline(page.printed_page_number)}`,
          );
        }
        lines.push(
          '_تنبيه: الرقم التسلسلي رقم مبدئي للصفحة، ويجب التأكد من مطابقته للرقم المطبوع في صورة الورقة._',
        );
        if (page.page_url) {
          lines.push(`**رابط الصفحة المصوّرة:** [فتح الصفحة مباشرة](${page.page_url})`);
        }
      }
    });

    if (result.matches.length === 0) {
      lines.push(
        '',
        'لم يعثر فهرس OCR على العبارة. ولا يثبت ذلك خلو الكتاب منها؛ فقد تؤثر أخطاء OCR أو نقص الفهرسة.',
      );
    }
    lines.push('', `**هل توجد نتائج إضافية؟** ${result.truncated}.`);
    if (result.api_error) {
      lines.push('', `**تنبيه من خدمة الأرشيف:** ${escapeMarkdownInline(result.api_error)}`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
