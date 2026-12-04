/**
 * @fileoverview Return a direct link to one scanned Internet Archive book page.
 * @module mcp-server/tools/definitions/ia-get-page-image
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';
import { requireItemReference } from '@/services/archive-metadata/item-reference.js';
import { startCallDeadline } from '@/services/call-deadline.js';

/** Accept only a direct BookReader page URL for the same Archive item. */
function bookReaderPageIndex(identifier: string, pageUrl: string): number | undefined {
  try {
    const url = new URL(pageUrl);
    if (url.protocol !== 'https:' || url.hostname !== 'archive.org') return undefined;
    const match = /^\/details\/([^/]+)\/page\/n(\d+)\/mode\/1up\/?$/.exec(url.pathname);
    if (!match || decodeURIComponent(match[1] ?? '') !== identifier) return undefined;
    const index = Number(match[2]);
    return Number.isSafeInteger(index) && index >= 0 ? index : undefined;
  } catch {
    return undefined;
  }
}

export const iaGetPageImage = tool('ia_get_page_image', {
  title: 'Get a Direct Link to a Scanned Book Page',
  description:
    'Use only when the researcher explicitly asks to open or view the scanned page image. Pass the exact page_url returned by ia_search_book or ia_search_inside. The tool verifies and retrieves the BookReader JPEG, then returns a direct image_url link and the BookReader page link. It does not upload the image to ChatGPT or initiate visual reading.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    identifier: z
      .string()
      .trim()
      .min(1, 'Provide an Internet Archive item identifier or archive.org item URL.')
      .describe('Internet Archive item identifier or an archive.org item URL.'),
    page_url: z
      .string()
      .url()
      .describe('The exact BookReader page_url returned by the book search tool.'),
    bookreader_size: z
      .enum(['small', 'medium', 'large'])
      .default('large')
      .describe('Image size; large is the default.'),
  }),

  output: z.object({
    identifier: z.string().describe('Internet Archive item identifier.'),
    page_url: z.string().url().describe('Direct BookReader link to the scanned page.'),
    image_url: z.string().url().describe('Direct URL of the retrieved page image.'),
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
      thrownBy: 'caller',
    },
    {
      reason: 'item_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The Internet Archive item does not exist or is dark/restricted.',
      recovery: 'Verify the identifier with ia_search_items or ia_get_item.',
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'page_image_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The Archive did not return a valid BookReader JPEG within the request deadline or image-size limit.',
      recovery: 'Retry later or open the BookReader page_url directly.',
      severity: 'warning',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const deadline = startCallDeadline(ctx.signal);
    const item = requireItemReference(input.identifier, ctx);
    const pageIndex = bookReaderPageIndex(item.identifier, input.page_url);
    if (pageIndex === undefined) {
      throw new TypeError(
        'page_url must be the exact BookReader page URL returned for this Internet Archive item.',
      );
    }

    const result = await getArchiveMetadataService().getPageImage(
      item.identifier,
      item.identifier,
      pageIndex,
      pageIndex,
      'bookreader',
      input.bookreader_size,
      ctx,
      deadline,
    );

    const pageUrl = `https://archive.org/details/${encodeURIComponent(item.identifier)}/page/n${pageIndex}/mode/1up`;
    ctx.log.info('Internet Archive page-image link retrieved', {
      identifier: item.identifier,
      bookReaderPageIndex: pageIndex,
      sizeInBytes: result.sizeInBytes,
    });

    return {
      identifier: item.identifier,
      page_url: pageUrl,
      image_url: result.url,
    };
  },

  format: (result) => [
    {
      type: 'text',
      text: [
        `**صورة الصفحة:** [فتح الصورة مباشرة](${result.image_url})`,
        `**موضعها في الكتاب:** [فتح الصفحة في العارض](${result.page_url})`,
      ].join('\\n'),
    },
  ],
});
