/**
 * @fileoverview Retrieve one scanned page as an MCP image content block for visual inspection.
 * @module mcp-server/tools/definitions/ia-get-page-image
 */

import { appTool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { getArchiveMetadataService } from '@/services/archive-metadata/archive-metadata-service.js';
import { requireItemReference } from '@/services/archive-metadata/item-reference.js';
import { isSafeArchivePathComponent } from '@/services/archive-metadata/page-image.js';
import { startCallDeadline } from '@/services/call-deadline.js';

export const IA_PAGE_IMAGE_UI_RESOURCE_URI = 'ui://internet-archive/page-image.html';

export const iaGetPageImage = appTool('ia_get_page_image', {
  resourceUri: IA_PAGE_IMAGE_UI_RESOURCE_URI,
  title: 'Get a Scanned Book Page Image',
  description:
    'Fetch one scanned page from an Internet Archive book and return the actual JPEG as an MCP image content block. In ChatGPT, the linked UI automatically sends the original image block with a concise reading instruction in a conversation message, without a button or an in-widget page preview. ChatGPT then reads the image and is instructed to return only the corrected text, printed page number, footnotes, and uncertainty markers. The image is an attachment to that automatic message in the conversation history. Use after ia_search_inside when the printed page number, OCR text, or page contents need visual confirmation. Pass the exact scan_leaf_number and the same doc prefix returned by ia_search_inside; also pass bookreader_page_index when available so the fallback opens the correct visible page if scandata suppresses leaves. The default auto source fetches only the requested JP2 ZIP member through Archive ZIP-as-directory conversion (it does not download the whole ZIP), then falls back to BookReader JPEG if that member path is unavailable.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    identifier: z
      .string()
      .trim()
      .min(1, 'Provide an Internet Archive item identifier or archive.org item URL.')
      .describe('Internet Archive item identifier or an archive.org item URL.'),
    doc: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .refine(isSafeArchivePathComponent, {
        message: 'The document key must be a single safe BookReader path component.',
      })
      .optional()
      .describe(
        'The exact document prefix used in ia_search_inside (for example, the OCR filename without _djvu.txt). Omit for a single-document item whose key is the item identifier.',
      ),
    scan_leaf_number: z
      .number()
      .int()
      .min(0)
      .describe('The scan_leaf_number returned for the matching page by ia_search_inside.'),
    bookreader_page_index: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'The bookreader_page_index returned by ia_search_inside. Supply it when available for an accurate BookReader fallback if some leaves are suppressed.',
      ),
    source: z
      .enum(['auto', 'jp2', 'bookreader'])
      .default('auto')
      .describe(
        'Image source: auto tries the individual JP2 ZIP member then BookReader fallback; jp2 requires the JP2 route; bookreader uses the pre-rendered JPEG directly.',
      ),
    bookreader_size: z
      .enum(['small', 'medium', 'large'])
      .default('large')
      .describe('Requested BookReader fallback size; the default is large.'),
  }),

  output: z.object({
    identifier: z.string().describe('Internet Archive item identifier.'),
    doc: z.string().describe('BookReader document prefix used to resolve the image.'),
    scan_leaf_number: z.number().describe('Zero-based scan leaf number requested.'),
    bookreader_page_index: z
      .number()
      .optional()
      .describe('Zero-based visible BookReader page index used by the BookReader fallback.'),
    image_source: z
      .enum(['jp2', 'bookreader'])
      .describe('Which image endpoint supplied the returned JPEG.'),
    image_url: z.string().describe('Exact archive.org image URL fetched.'),
    mime_type: z.literal('image/jpeg').describe('MIME type of the image content block.'),
    size_bytes: z.number().int().describe('JPEG payload size in bytes.'),
    image_width: z
      .number()
      .int()
      .optional()
      .describe('JPEG pixel width when present in its SOF marker.'),
    image_height: z
      .number()
      .int()
      .optional()
      .describe('JPEG pixel height when present in its SOF marker.'),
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
      when: 'The Archive item file manifest could not be retrieved while checking for a JP2 ZIP.',
      recovery: 'Retry later or verify the item file manifest with ia_get_item.',
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'page_image_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The requested JP2 archive member is not available and the caller selected the jp2-only source.',
      recovery:
        'Use source auto or bookreader, or verify the doc and scan leaf against ia_search_inside.',
      severity: 'warning',
      thrownBy: 'service',
    },
    {
      reason: 'page_image_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The Archive did not return a valid JPEG page image within the request deadline or image-size limit.',
      recovery: 'Retry later or use source bookreader if the JP2 image route is unavailable.',
      severity: 'warning',
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const deadline = startCallDeadline(ctx.signal);
    const item = requireItemReference(input.identifier, ctx);
    const doc = input.doc || item.identifier;
    const result = await getArchiveMetadataService().getPageImage(
      item.identifier,
      doc,
      input.scan_leaf_number,
      input.bookreader_page_index,
      input.source,
      input.bookreader_size,
      ctx,
      deadline,
    );

    // The linked app sends this original image block directly to ChatGPT and triggers visual reading.
    ctx.content.image(result.base64, result.mimeType);
    ctx.log.info('Internet Archive page image fetched', {
      identifier: item.identifier,
      doc,
      scanLeafNumber: input.scan_leaf_number,
      imageSource: result.source,
      sizeInBytes: result.sizeInBytes,
    });

    return {
      identifier: item.identifier,
      doc,
      scan_leaf_number: input.scan_leaf_number,
      ...(input.bookreader_page_index !== undefined && {
        bookreader_page_index: input.bookreader_page_index,
      }),
      image_source: result.source,
      image_url: result.url,
      mime_type: result.mimeType,
      size_bytes: result.sizeInBytes,
      ...(result.width !== undefined && { image_width: result.width }),
      ...(result.height !== undefined && { image_height: result.height }),
    };
  },

  format: (result) => [
    // First text block: structured result consumed by app.ontoolresult.
    { type: 'text', text: JSON.stringify(result) },
    // Second text block: complete fallback for hosts that do not render MCP Apps.
    {
      type: 'text',
      text: [
        `**Book:** ${escapeMarkdownInline(result.identifier)}`,
        `**Document:** ${escapeMarkdownInline(result.doc)}`,
        `**Scan leaf:** ${result.scan_leaf_number}`,
        result.bookreader_page_index !== undefined
          ? `**BookReader page index:** ${result.bookreader_page_index}`
          : undefined,
        `**Image source:** ${result.image_source}`,
        `**MIME type:** ${result.mime_type}`,
        `**Image size:** ${result.size_bytes.toLocaleString()} bytes`,
        result.image_width !== undefined && result.image_height !== undefined
          ? `**Image dimensions:** ${result.image_width} × ${result.image_height}`
          : undefined,
        `**Image URL:** ${result.image_url}`,
        'The linked ChatGPT UI automatically sends the original image in a conversation message for visual reading and OCR correction. No button or in-widget preview is required.',
      ]
        .filter((line): line is string => line !== undefined)
        .join('\\n'),
    },
  ],
});
