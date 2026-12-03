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
      .describe('Internal scan leaf number; it is not a printed page number.'),
    printed_page_number: z
      .string()
      .optional()
      .describe(
        'Page label recorded in scandata.xml; provisional metadata that must be checked against the page image.',
      ),
    page_url: z
      .string()
      .optional()
      .describe('Direct link to the exact BookReader page containing the OCR match.'),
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
    'Search all DjVuTXT and ABBYY OCR documents belonging to one Internet Archive book. Searches the discovered volumes in parallel, optionally tries alternate phrases, deduplicates passages, and maps each matching scan leaf to its direct BookReader page URL and the page label recorded in scandata.xml when available. Use this as the primary search tool for multi-volume books. Return each OCR passage together with its exact page link; do not call scanned-image retrieval or visual-reading tools in routine searches. A scandata page label is provisional metadata, not a visually verified printed page number, so tell the user it must be checked against the linked page. If no printed label is available, report that honestly and link to the exact scan page; never substitute the scan-leaf number as the printed page.',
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
    identifier: z.string().describe('The Internet Archive item identifier.'),
    matches: z.array(matchSchema).describe('OCR passages linked directly to their exact pages.'),
    search_incomplete: z
      .boolean()
      .describe('Whether one or more OCR documents were not searched successfully.'),
    additional_matches: z
      .boolean()
      .describe('Whether additional matching passages were omitted by the result limit.'),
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
      identifier: item.identifier,
      matches: result.matches.map((match) => ({
        text: match.text,
        pages: match.pages.map((page) => ({
          scan_leaf_number: page.page,
          ...(page.printedPageNumber !== undefined && {
            printed_page_number: page.printedPageNumber,
          }),
          ...(page.pageUrl !== undefined && { page_url: page.pageUrl }),
        })),
      })),
      search_incomplete: result.documentsTruncated || result.failures.length > 0,
      additional_matches: result.truncated,
    };
  },

  format: (result) => {
    const lines: string[] = [];
    let pageReferences = 0;

    for (const match of result.matches) {
      if (match.pages.length === 0) {
        lines.push('', '**النص المطابق في OCR:**', escapeMarkdownInline(match.text));
        lines.push('لم يتمكن الأرشيف من تحديد رابط الصفحة لهذا المقطع.');
        continue;
      }

      for (const page of match.pages) {
        pageReferences += 1;
        lines.push('', '**النص المطابق في OCR:**', escapeMarkdownInline(match.text));

        if (page.printed_page_number) {
          const label = escapeMarkdownInline(page.printed_page_number);
          lines.push(
            page.page_url
              ? `**رقم الصفحة وفق بيانات الأرشيف:** [${label}](${page.page_url})`
              : `**رقم الصفحة وفق بيانات الأرشيف:** ${label}`,
            '_تنبيه: هذا الرقم مأخوذ من scandata.xml ولم يُتحقق منه بصريًا؛ يرجى التأكد من مطابقته للرقم المطبوع في الصفحة._',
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
    }

    if (result.matches.length === 0) {
      lines.push(
        'لم يعثر فهرس OCR على مقطع مطابق. ولا يثبت ذلك خلو الكتاب من العبارة؛ فقد تؤثر أخطاء التعرف الضوئي أو نقص الفهرسة.',
      );
    }

    if (result.search_incomplete) {
      lines.push('', 'تنبيه: لم يكتمل البحث في جميع ملفات OCR المتاحة.');
    }
    if (result.additional_matches) {
      lines.push('', 'تنبيه: توجد نتائج مطابقة أخرى لم تُعرض بسبب حد النتائج.');
    }
    if (pageReferences === 0 && result.matches.length > 0) {
      lines.push('', 'لم يُرجع الأرشيف رابطًا مباشرًا للصفحة المطابقة.');
    }

    return [{ type: 'text', text: lines.join('\\n') }];
  },
});
