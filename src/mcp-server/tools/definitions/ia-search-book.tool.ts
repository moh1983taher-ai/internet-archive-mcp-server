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
      .describe('Internal zero-based scan leaf number; it is not a printed page number.'),
    bookreader_page_index: z
      .number()
      .optional()
      .describe('Zero-based BookReader page index for the direct page link.'),
    printed_page_number: z
      .string()
      .optional()
      .describe(
        'Page label recorded in scandata.xml. It is provisional metadata and must be checked against the page image.',
      ),
    page_url: z
      .string()
      .optional()
      .describe('Direct link to the exact BookReader page containing the OCR match.'),
  })
  .describe('Exact page location for one matching OCR passage.');

const matchSchema = z
  .object({
    doc: z.string().describe('Internal OCR document key; not needed to cite the page.'),
    query: z.string().describe('Search phrase that produced this match.'),
    text: z.string().describe('Matching text returned by the Archive OCR index.'),
    pages: z.array(pageSchema).describe('Exact scanned pages containing the matching text.'),
  })
  .describe('A matching OCR passage with direct references to its pages.');

const failureSchema = z.object({
  doc: z.string(),
  query: z.string(),
  message: z.string(),
});

export const iaSearchBook = tool('ia_search_book', {
  title: 'Search All Volumes of an Internet Archive Book',
  description:
    'Search all DjVuTXT and ABBYY OCR documents belonging to one Internet Archive book. Searches the discovered volumes in parallel, optionally tries alternate phrases, deduplicates passages, and maps each matching scan leaf to its direct BookReader page URL and the page label recorded in scandata.xml when available. Use this as the primary search tool for multi-volume books. Return each OCR passage together with its exact page link; do not call the scanned-image retrieval tool in routine searches. A scandata page label is provisional metadata, not a visually verified printed page number, so tell the user it must be checked against the page itself. If no printed label is available, report that honestly and link to the exact scan page; never substitute the scan-leaf number as the printed page.',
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
      .default(20)
      .describe('Maximum distinct matching passages returned across all documents and queries.'),
  }),

  output: z.object({
    identifier: z.string().describe('The Internet Archive item identifier.'),
    query_variants: z.array(z.string()).describe('Search phrases used.'),
    documents: z.array(z.string()).describe('OCR documents searched; internal routing details.'),
    documents_truncated: z.boolean().describe('Whether some OCR documents were not searched.'),
    matches: z.array(matchSchema).describe('OCR matches linked to their exact scanned pages.'),
    truncated: z.boolean().describe('Whether additional matches were omitted.'),
    failures: z.array(failureSchema).describe('OCR document searches that failed.'),
    scandata_status: z
      .enum(['available', 'missing', 'unavailable'])
      .describe('Availability of Archive scan metadata used to resolve page numbers and links.'),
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
      query_variants: result.queryVariants,
      documents: result.documents,
      documents_truncated: result.documentsTruncated,
      matches: result.matches.map((match) => ({
        doc: match.doc,
        query: match.query,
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
      truncated: result.truncated,
      failures: result.failures,
      scandata_status: result.scanDataStatus,
    };
  },

  format: (result) => {
    const lines = [
      `**الكتاب:** [${escapeMarkdownInline(result.identifier)}](https://archive.org/details/${encodeURIComponent(result.identifier)})`,
    ];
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
            '_تنبيه: هذا الرقم من scandata.xml ولم يُتحقق منه بصريًا؛ يرجى التأكد من مطابقته للرقم المطبوع في الصفحة._',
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
        '',
        'لم يعثر فهرس OCR على مقطع مطابق. ولا يثبت ذلك خلو الكتاب من العبارة؛ فقد تؤثر أخطاء التعرف الضوئي أو نقص الفهرسة.',
      );
    }

    if (result.documents_truncated || result.truncated || result.failures.length > 0) {
      lines.push(
        '',
        `تنبيه: لم يكتمل البحث في جميع مواضع OCR؛ الملفات غير المكتملة: ${result.failures.length}، وهل اقتُصر البحث على بعض الملفات: ${result.documents_truncated ? 'نعم' : 'لا'}، وهل توجد نتائج إضافية: ${result.truncated ? 'نعم' : 'لا'}.`,
      );
    }

    if (pageReferences === 0 && result.scandata_status !== 'available') {
      lines.push('', 'بيانات ربط الأوراق بصفحات BookReader غير متاحة في هذه النسخة.');
    }

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
