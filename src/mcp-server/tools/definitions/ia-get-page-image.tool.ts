/**
 * @fileoverview Construct a direct link to one scanned Internet Archive book page image.
 * @module mcp-server/tools/definitions/ia-get-page-image
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { requireItemReference } from '@/services/archive-metadata/item-reference.js';
import { buildBookReaderPageImageUrl } from '@/services/archive-metadata/page-image.js';

/** Legacy resource URI retained for source compatibility; the page-image tool is now link-only. */
export const IA_PAGE_IMAGE_UI_RESOURCE_URI = 'ui://internet-archive/page-image-v2.html';

/** Accept only a direct BookReader page URL for the same Archive item. */
function bookReaderPageIndex(identifier: string, pageUrl: string): number | undefined {
  try {
    const url = new URL(pageUrl);
    if (url.protocol !== 'https:' || url.hostname !== 'archive.org') return undefined;
    const match = /^\/details\/([^/]+)(?:\/([^/]+))?\/page\/n(\d+)\/mode\/1up\/?$/.exec(
      url.pathname,
    );
    if (!match || decodeURIComponent(match[1] ?? '') !== identifier) return undefined;
    if (match[2]) {
      const documentPrefix = decodeURIComponent(match[2]);
      if (!documentPrefix || documentPrefix.includes('/')) return undefined;
    }
    const index = Number(match[3]);
    return Number.isSafeInteger(index) && index >= 0 ? index : undefined;
  } catch {
    return undefined;
  }
}

export const iaGetPageImage = tool('ia_get_page_image', {
  title: 'Get a Direct Link to a Scanned Book Page',
  description:
    'Use only when the researcher explicitly asks for the page image. Pass the exact page_url returned by ia_search_book or ia_search_inside. The returned page_url opens the exact scanned page immediately in Internet Archive BookReader, where the page text can be read. The separate image_url is a direct link to the JPEG image file itself. It does not download, upload, or analyze the image.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    identifier: z
      .string()
      .trim()
      .min(1, 'Provide an Internet Archive item identifier or archive.org item URL.')
      .describe('Internet Archive item identifier or an archive.org item URL.'),
    page_url: z
      .string()
      .describe(
        'Exact HTTPS page_url returned by the book search tool, on archive.org, for the same item identifier. It opens the scanned page directly in BookReader.',
      ),
    bookreader_size: z
      .enum(['small', 'medium', 'large'])
      .default('large')
      .describe('Image size; large is the default.'),
  }),

  output: z.object({
    identifier: z.string().describe('Internet Archive item identifier.'),
    page_url: z
      .string()
      .describe(
        'Direct HTTPS link that opens the exact scanned page immediately in Internet Archive BookReader, where the page text can be read.',
      ),
    image_url: z
      .string()
      .describe(
        'Direct HTTPS URL of the standalone JPEG image file for this page; this is the image file, not the BookReader page-navigation link.',
      ),
  }),

  errors: [
    {
      reason: 'invalid_identifier',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'identifier is not a bare Internet Archive item identifier or archive.org item URL.',
      recovery: 'Use an item identifier returned by ia_search_items or ia_get_item.',
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_page_url',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'page_url is not the exact BookReader page URL for the supplied item identifier.',
      recovery: 'Pass the exact page_url returned by ia_search_book or ia_search_inside.',
      severity: 'warning',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const item = requireItemReference(input.identifier, ctx);
    const pageIndex = bookReaderPageIndex(item.identifier, input.page_url);
    if (pageIndex === undefined) {
      throw new TypeError(
        'page_url must be the exact BookReader page URL returned for this Internet Archive item.',
      );
    }

    const pageUrl = input.page_url;
    const imageUrl = buildBookReaderPageImageUrl(item.identifier, pageIndex, input.bookreader_size);

    ctx.log.info('Internet Archive page-image link constructed', {
      identifier: item.identifier,
      bookReaderPageIndex: pageIndex,
      size: input.bookreader_size,
    });

    return {
      identifier: item.identifier,
      page_url: pageUrl,
      image_url: imageUrl,
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: [
        `**الكتاب:** [${result.identifier}](https://archive.org/details/${encodeURIComponent(result.identifier)})`,
        `**صفحة النص:** [فتح الصفحة المطلوبة مباشرة](${result.page_url})`,
        `**ملف صورة الصفحة:** [فتح الصورة مباشرة](${result.image_url})`,
      ].join('\n'),
    },
  ],
});
