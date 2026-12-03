/**
 * @fileoverview Automatic upload of Archive page images into ChatGPT vision context.
 * @module mcp-server/resources/definitions/ia-page-image-ui.app-resource
 */

import { appResource, z } from '@cyanheads/mcp-ts-core';

import { IA_PAGE_IMAGE_UI_RESOURCE_URI } from '../../tools/definitions/ia-get-page-image.tool.js';
import { IA_PAGE_IMAGE_HANDOFF_SCRIPT } from './ia-page-image-handoff.script.js';

const ParamsSchema = z
  .object({})
  .describe('No parameters. Returns the automatic page-image upload and reading UI.');

const APP_HTML = \`<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>قراءة صفحة من أرشيف الإنترنت</title>
  <style>
    :root {
      color-scheme: light dark;
      font-family: var(--font-sans, system-ui, sans-serif);
      color: var(--color-text-secondary, #657080);
      background: transparent;
    }
    body { margin: 0; padding: 2px 6px; }
    #status { font-size: 11px; line-height: 1.4; }
  </style>
</head>
<body>
  <div id="status" role="status" aria-live="polite">جارٍ رفع صورة الورقة وإرفاقها بسياق القراءة…</div>

  <script type="module">
    import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from "https://unpkg.com/@modelcontextprotocol/ext-apps@2/app-with-deps";
    \${IA_PAGE_IMAGE_HANDOFF_SCRIPT}
  </script>
</body>
</html>\`;

export const iaPageImageUiResource = appResource(IA_PAGE_IMAGE_UI_RESOURCE_URI, {
  name: 'ia-page-image-ui',
  title: 'Automatic Internet Archive Page Reading',
  description:
    'Uploads the original JPEG using ChatGPT uploadFile, attaches its file ID to the next model turn with widgetState.imageIds, and starts the visual-reading request with sendFollowUpMessage. Does not render a page preview.',
  params: ParamsSchema,
  cacheHint: { ttlMs: 3_600_000, cacheScope: 'public' },
  _meta: {
    ui: {
      csp: { resourceDomains: ['https://unpkg.com'] },
    },
  },
  handler: () => APP_HTML,
});
