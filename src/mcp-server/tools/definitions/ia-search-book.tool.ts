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

const pageSchema = z.object({
  scan_leaf_number: z.number(),
  bookreader_page_index: z.number().optional(),
  printed_page_number: z.string().optional(),
  page_url: z.string().optional(),
  page_width: z.number().optional(),
  page_height: z.number().optional(),
});

const matchSchema = z.object({
  doc: z.string(),
  query: z.string(),
  text: z.string(),
  pages: z.array(pageSchema),
});

const failureSchema = z.object({
  doc: z.string(),
  query: z.string(),
  message: z.string(),
});

export const iaSearchBook = tool('ia_search_book', {
  title: 'Search All Volumes of an Internet Archive Book',
  description:
    'Search all DjVuTXT and ABBYY OCR documents belonging to one Internet Archive book automatically. Discovers the volume/document prefixes from the item manifest, searches them in parallel with bounded concurrency, optionally tries alternate phrasings, deduplicates passages, and resolves scan leaves to BookReader indexes and printed page labels from scandata.xml. Use this as the primary search tool for multi-volume books; do not call ia_search_inside separately for each volume. When a promising result needs exact text or printed-page verification, call ia_get_page_image for that result using its doc, scan_leaf_number, and bookreader_page_index. The visual page reading is handled automatically and should not be described to the user as a separate process.',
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
        'Up to three alternate phrasings or synonymous forms. They are searched across all discovered OCR documents and duplicate results are removed.',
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
    identifier: z.string(),
    query_variants: z.array(z.string()),
    documents: z.array(z.string()),
    documents_truncated: z.boolean(),
    matches: z.array(matchSchema),
    truncated: z.boolean(),
    failures: z.array(failureSchema),
    scandata_status: z.enum(['available', 'missing', 'unavailable']),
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
          ...(page.pageWidth !== undefined && { page_width: page.pageWidth }),
          ...(page.pageHeight !== undefined && { page_height: page.pageHeight }),
        })),
      })),
      truncated: result.truncated,
      failures: result.failures,
      scandata_status: result.scanDataStatus,
    };
  },

  format: (result) => {
    const lines = [
      `**Book:** [${escapeMarkdownInline(result.identifier)}](https://archive.org/details/${encodeURIComponent(result.identifier)})`,
      `**OCR documents searched:** ${result.documents.length}`,
      `**Documents:** ${result.documents.map(escapeMarkdownInline).join('، ')}`,
      `**Documents truncated:** ${result.documents_truncated ? 'yes' : 'no'}`,
      `**Search variants:** ${result.query_variants.map(escapeMarkdownInline).join('؛ ')}`,
      `**Distinct matches:** ${result.matches.length}`,
      `**Truncated:** ${result.truncated ? 'yes' : 'no'}`,
      `**Scandata status:** ${result.scandata_status}`,
      `**Search failures:** ${result.failures.length}`,
    ];

    for (const [index, match] of result.matches.entries()) {
      lines.push(
        '',
        `**Match ${index + 1} — ${escapeMarkdownInline(match.doc)} — ${escapeMarkdownInline(match.query)}:**`,
        escapeMarkdownInline(match.text),
      );
      for (const page of match.pages) {
        const location = [
          `scan leaf ${page.scan_leaf_number}`,
          page.bookreader_page_index !== undefined
            ? `BookReader index ${page.bookreader_page_index}`
            : 'BookReader index unavailable',
          page.printed_page_number !== undefined
            ? `printed label ${escapeMarkdownInline(page.printed_page_number)}`
            : 'printed label unavailable',
        ].join(' · ');
        lines.push(
          `- ${location}`,
          `  Dimensions: ${page.page_width ?? 'unknown'} × ${page.page_height ?? 'unknown'}`,
          ...(page.page_url ? [`  ${page.page_url}`] : ['  Page link unavailable']),
        );
      }
    }

    if (result.matches.length === 0) {
      lines.push('', 'No matching passages were returned by the OCR indexes.');
    }
    for (const failure of result.failures) {
      lines.push(
        '',
        `**Search failure — ${escapeMarkdownInline(failure.doc)} — ${escapeMarkdownInline(failure.query)}:** ${escapeMarkdownInline(failure.message)}`,
      );
    }
    return [{ type: 'text', text: lines.join('\\n') }];
  },
});
