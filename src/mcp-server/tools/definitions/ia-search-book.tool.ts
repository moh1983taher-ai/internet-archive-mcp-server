/**
 * @fileoverview Search all OCR volumes of one Internet Archive book in parallel.
 * @module mcp-server/tools/definitions/ia-search-book
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';
import { requireItemReference } from '@/services/archive-metadata/item-reference.js';
import { startCallDeadline } from '@/services/call-deadline.js';

const pageSchema = z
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

const matchSchema = z
  .object({
    text: z.string().describe('Matching text returned by the Archive OCR index.'),
    pages: z.array(pageSchema).describe('Exact scanned pages containing the matching text.'),
  })
  .describe('A matching OCR passage linked to its page or pages.');

export const iaSearchBook = tool('ia_search_book', {
  title: 'Search All Volumes of an Internet Archive Book',
  description:
    'Search all DjVuTXT and ABBYY OCR documents belonging to one Internet Archive book. Search each matching OCR volume, then, when the Archive supplies hocr_searchtext.txt.gz and hocr_pageindex.json.gz, locate the passage in the hOCR text and map its character offset to the exact zero-based scan leaf. Use Search Inside page data only as a fallback when hOCR sidecars are absent or the text cannot be aligned. Resolve the leaf through the scandata.xml file belonging to that exact volume to the visible BookReader page index. The page_url must include the matching document prefix for multi-volume items, so it opens that volume at the exact page rather than the general book. Treat scan_leaf_number as a scan-sequence number, not a verified printed page number; tell the researcher to check the printed number on the scan. Do not retrieve page images unless explicitly requested; then call ia_get_page_image with the exact page_url.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    identifier: z
      .string()
      .trim()
      .min(1, 'Provide an Internet Archive item identifier or archive.org item URL.')
      .describe('Internet Archive item identifier or an archive.org item URL.'),
    query: z
      .string()
      .trim()
      .min(1, 'The search phrase must not be blank.')
      .max(500)
      .describe('The primary phrase to search across every OCR volume.'),
    alternate_queries: z
      .array(z.string().trim().min(1).max(500))
      .max(3)
      .default([])
      .describe(
        'Optional alternate phrasings. Each adds another search across all volumes, so omit unless the primary phrase is insufficient.',
      ),
    max_documents: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(20)
      .describe('Maximum OCR documents to search, sorted naturally by document name.'),
    max_matches: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .describe('Maximum matching passages returned (default 10).'),
  }),

  output: z.object({
    matches: z.array(matchSchema).describe('OCR passages linked directly to their exact pages.'),
    search_incomplete: z
      .enum(['نعم', 'لا'])
      .describe('نعم when one or more OCR documents were not searched successfully; otherwise لا.'),
    truncated: z
      .enum(['نعم', 'لا'])
      .describe('نعم when additional matching passages were omitted; otherwise لا.'),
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
      reason: 'no_ocr_document',
      code: JsonRpcErrorCode.NotFound,
      when: 'The item manifest contains no accessible DjVuTXT or ABBYY OCR document.',
      recovery: 'Verify that the Archive item has an OCR text file.',
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'archive_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The Archive metadata, full-text index, or page metadata could not be read within the request deadline.',
      recovery: 'Retry later or verify that the item has a searchable OCR index.',
      severity: 'warning',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const deadline = startCallDeadline(ctx.signal);
    const item = requireItemReference(input.identifier, ctx);
    const queryVariants = [input.query, ...input.alternate_queries];
    const result = await getArchiveMetadataService().searchInsideBook(
      item.identifier,
      queryVariants,
      input.max_documents,
      input.max_matches,
      ctx,
      deadline,
    );

    return {
      matches: result.matches.map((match) => ({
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
      search_incomplete:
        result.documentsTruncated || result.failures.length > 0
          ? ('نعم' as const)
          : ('لا' as const),
      truncated: result.truncated ? ('نعم' as const) : ('لا' as const),
    };
  },

  format: (result) => {
    const lines: string[] = [];

    for (const match of result.matches) {
      if (match.pages.length === 0) {
        lines.push('', '**النص المطابق في OCR:**', escapeMarkdownInline(match.text));
        lines.push('لم يتمكن الأرشيف من تحديد رابط الصفحة لهذا المقطع.');
        continue;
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
    }

    if (result.matches.length === 0) {
      lines.push(
        'لم يعثر فهرس OCR على مقطع مطابق. ولا يثبت ذلك خلو الكتاب من العبارة؛ فقد تؤثر أخطاء التعرف الضوئي أو نقص الفهرسة.',
      );
    }

    lines.push(
      '',
      `**هل البحث غير مكتمل؟** ${result.search_incomplete}؛ **هل توجد نتائج إضافية؟** ${result.truncated}.`,
    );

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
