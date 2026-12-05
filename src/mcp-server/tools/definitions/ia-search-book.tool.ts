/**
 * @fileoverview Search one or all OCR documents of an Internet Archive book.
 * @module mcp-server/tools/definitions/ia-search-book
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';
import { requireItemReference } from '@/services/archive-metadata/item-reference.js';
import { startCallDeadline } from '@/services/call-deadline.js';

/** Accept either an OCR document key or its manifest filename. */
function documentKey(value: string): string {
  const name = value.split('/').at(-1) ?? value;
  return name.replace(/_(?:djvu|abbyy)\.(?:txt|xml|gz)$/i, '').replace(/\.(?:txt|xml|gz)$/i, '');
}

const pageSchema = z
  .object({
    scan_leaf_number: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe('Zero-based scan sequence number; it is not the printed page number.'),
    page_index_source: z
      .enum(['hocr_pageindex', 'inside_api'])
      .optional()
      .describe(
        'Whether the scan leaf came from hOCR text-offset mapping or Search Inside fallback data.',
      ),
    printed_page_number: z
      .string()
      .optional()
      .describe(
        'Page label recorded in the volume-specific scandata.xml; Archive metadata, not visual verification.',
      ),
    visual_page_number: z
      .string()
      .optional()
      .describe(
        'Printed page number read directly from the scanned image by Gemini; absent if visual reading was unavailable or inconclusive. Verify against the image for formal citations.',
      ),
    visual_text: z
      .string()
      .optional()
      .describe(
        'Matching passage transcribed directly from this page image by Gemini; absent if unavailable or uncertain. Prefer over OCR, verify before formal quotation.',
      ),
    page_url: z
      .string()
      .optional()
      .describe(
        'Exact direct link to the BookReader page containing this OCR match. Use this URL as returned; do not reconstruct it.',
      ),
  })
  .describe('Exact page location for one matching OCR passage.');

const matchSchema = z
  .object({
    document: z.string().describe('OCR document or volume key in which this passage was found.'),
    text: z.string().describe('Matching text returned by the Archive OCR index.'),
    pages: z.array(pageSchema).describe('Scanned pages containing the matching text.'),
  })
  .describe('A matching OCR passage linked to its document and exact page or pages.');

export const iaSearchBook = tool('ia_search_book', {
  title: 'Search an Internet Archive Book',
  description:
    'Primary tool for finding a phrase in a known Internet Archive book and returning direct page links. By default, searches the item’s accessible DjVuTXT and ABBYY OCR documents across its volumes. Set doc to search one known OCR document only; it accepts the document prefix or the manifest filename (for example, "volume 2" or "volume 2_djvu.txt"). A /download/ item URL naming an OCR file also selects that document automatically. When hOCR sidecars exist, the tool maps the matching text offset through hocr_searchtext.txt.gz and hocr_pageindex.json.gz to the exact zero-based scan leaf; Search Inside page data is the fallback. It resolves the leaf through the scandata.xml belonging to that same volume and returns page_url for the exact BookReader page. Preserve page_url exactly as returned. scan_leaf_number is a scan-sequence number, not a printed page number; printed_page_number is only the label recorded in Archive metadata. When enabled on the server, Gemini reads the complete original page image if the metadata label is missing; visual_page_number is the separate visual reading. Prefer it for citation with the exact page_url. Gemini also returns visual_text, the matching passage transcribed from the same image, separately from raw OCR. Request verify_page_number to also visually check existing metadata labels and text.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    identifier: z
      .string()
      .trim()
      .min(1, 'Provide an Internet Archive item identifier or archive.org item URL.')
      .describe(
        'Internet Archive item identifier, archive.org item URL, or /download/ URL naming an OCR file.',
      ),
    query: z
      .string()
      .trim()
      .min(1, 'The search phrase must not be blank.')
      .max(500)
      .describe(
        'The phrase to search in the selected OCR document or across the book’s OCR volumes.',
      ),
    doc: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .optional()
      .describe(
        'Optional OCR document key or manifest filename. When supplied, search only that document; when omitted, search all OCR documents up to max_documents.',
      ),
    alternate_queries: z
      .array(z.string().trim().min(1).max(500))
      .max(3)
      .default([])
      .describe(
        'Optional alternate phrasings. Each adds another search; omit unless the primary phrase is insufficient.',
      ),
    verify_page_number: z
      .boolean()
      .default(false)
      .describe(
        'Request visual checking of the page number and matching passage even when an Archive metadata page label is available. If enabled server-side, missing labels are checked automatically.',
      ),
    max_documents: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(20)
      .describe(
        'Maximum OCR documents to search when doc is omitted (default 20; sorted naturally by document name).',
      ),
    max_matches: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .describe('Maximum matching passages returned (default 10).'),
  }),

  output: z.object({
    matches: z
      .array(matchSchema)
      .describe('OCR passages linked to their source document and exact pages.'),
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
      recovery: 'Verify that the item has a searchable OCR text file.',
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'ocr_document_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The supplied doc key or filename does not identify an accessible OCR document in this item.',
      recovery:
        'Use the OCR document key or filename shown in ia_get_item, or omit doc to search all OCR documents.',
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
    const documentSource = input.doc ?? item.file;
    const selectedDocument = documentSource ? documentKey(documentSource) : undefined;
    const result = await getArchiveMetadataService().searchInsideBook(
      item.identifier,
      queryVariants,
      input.max_documents,
      input.max_matches,
      ctx,
      deadline,
      selectedDocument,
      input.verify_page_number,
    );

    return {
      matches: result.matches.map((match) => ({
        document: match.doc,
        text: match.text,
        pages: match.pages.map((page) => ({
          scan_leaf_number: page.page,
          ...(page.pageIndexSource && { page_index_source: page.pageIndexSource }),
          ...(page.printedPageNumber !== undefined && {
            printed_page_number: page.printedPageNumber,
          }),
          ...(page.visualPageNumber !== undefined && {
            visual_page_number: page.visualPageNumber,
          }),
          ...(page.visualText !== undefined && { visual_text: page.visualText }),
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
      lines.push('', `**ملف OCR / المجلد:** ${escapeMarkdownInline(match.document)}`);
      if (match.pages.length === 0) {
        lines.push('**النص المطابق في OCR:**', escapeMarkdownInline(match.text));
        lines.push('لم يتمكن الأرشيف من تحديد رابط الصفحة لهذا المقطع.');
        continue;
      }

      for (const page of match.pages) {
        lines.push('', '**النص المطابق في OCR:**', escapeMarkdownInline(match.text));

        if (page.visual_text !== undefined) {
          lines.push('**النص المقروء بصريًا (Gemini):**', escapeMarkdownInline(page.visual_text));
        }
        if (page.scan_leaf_number !== undefined) {
          lines.push(`**رقم الورقة التسلسلي:** ${page.scan_leaf_number}`);
        } else {
          lines.push('**رقم الورقة التسلسلي:** لم يُحدَّد.');
        }
        if (page.printed_page_number) {
          lines.push(
            `**رقم الصفحة المسجل في بيانات الأرشيف:** ${escapeMarkdownInline(page.printed_page_number)}`,
          );
        }

        if (page.visual_page_number !== undefined) {
          lines.push(
            `**رقم الصفحة المقروء بصريًا:** ${escapeMarkdownInline(page.visual_page_number)} (Gemini).`,
          );
        }

        if (page.page_index_source !== undefined) {
          const sourceLabel =
            page.page_index_source === 'hocr_pageindex'
              ? 'مطابقة موضع النص مع فهرس الصفحات'
              : 'بيانات خدمة البحث داخل الأرشيف';
          lines.push(
            `**مصدر تحديد موضع الورقة (page_index_source):** ${page.page_index_source} — ${sourceLabel}.`,
          );
        }
        if (page.visual_page_number === undefined) {
          lines.push('_تنبيه: يجب التأكد من صحة رقم الصفحة؛ لم يتوفر تحقق بصري من الرقم المطبوع._');
        }
        if (page.page_url) {
          lines.push(`**رابط الصفحة المباشر:** [فتح الصفحة المحددة](${page.page_url})`);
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
