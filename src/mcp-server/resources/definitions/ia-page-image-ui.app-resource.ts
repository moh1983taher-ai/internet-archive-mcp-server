/**
 * @fileoverview Automatic direct image handoff to ChatGPT vision.
 * @module mcp-server/resources/definitions/ia-page-image-ui.app-resource
 */

import { appResource, z } from '@cyanheads/mcp-ts-core';

import { IA_PAGE_IMAGE_UI_RESOURCE_URI } from '../../tools/definitions/ia-get-page-image.tool.js';

const ParamsSchema = z
  .object({})
  .describe('No parameters. Returns the automatic page-image handoff UI.');

const APP_HTML = `<!DOCTYPE html>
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
  <div id="status" role="status" aria-live="polite">جارٍ تسليم صورة الورقة للقراءة البصرية…</div>

  <script type="module">
    import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from "https://unpkg.com/@modelcontextprotocol/ext-apps@2/app-with-deps";

    const app = new App({ name: "Internet Archive Automatic Page Reader", version: "2.1.0" });
    const statusNode = document.getElementById("status");
    let handoffInProgress = false;
    let lastHandoffKey = "";

    function applyHostContext(context) {
      if (context?.theme) applyDocumentTheme(context.theme);
      if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
      if (context?.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
    }

    function pageDescription(metadata) {
      const parts = [];
      if (metadata.identifier) parts.push("معرّف الكتاب: " + metadata.identifier);
      if (metadata.doc) parts.push("المجلد/الوثيقة: " + metadata.doc);
      if (Number.isInteger(metadata.scan_leaf_number)) {
        parts.push("رقم الورقة في تسلسل الأرشيف: " + metadata.scan_leaf_number);
      }
      if (Number.isInteger(metadata.bookreader_page_index)) {
        parts.push("فهرس BookReader: " + metadata.bookreader_page_index);
      }
      return parts.join("؛ ");
    }

    function parseMetadata(result) {
      if (result?.structuredContent && typeof result.structuredContent === "object") {
        return result.structuredContent;
      }
      const firstText = Array.isArray(result?.content)
        ? result.content.find((part) => part?.type === "text")?.text
        : undefined;
      if (typeof firstText === "string") {
        try {
          return JSON.parse(firstText);
        } catch {
          return {};
        }
      }
      return {};
    }

    async function handoffImage(result) {
      if (handoffInProgress || result?.isError) return;

      const content = Array.isArray(result?.content) ? result.content : [];
      const imageBlock = content.find(
        (part) => part?.type === "image" && typeof part.data === "string",
      );
      const metadata = parseMetadata(result);

      if (!imageBlock) {
        statusNode.textContent = "لم تصل صورة الورقة من خادم الأرشيف.";
        return;
      }

      const handoffKey = [
        metadata.identifier ?? "",
        metadata.doc ?? "",
        metadata.scan_leaf_number ?? "",
      ].join(":");
      if (handoffKey === lastHandoffKey) return;

      handoffInProgress = true;
      lastHandoffKey = handoffKey;
      statusNode.textContent = "جارٍ إرسال الصورة مباشرة إلى ChatGPT…";

      const prompt = [
        "اقرأ صورة الورقة المرفقة قراءة بصرية مباشرة، ولا تكتفِ بنص OCR.",
        "استخرج رقم الصفحة المطبوع من الورقة نفسها، وميّزه عن رقم الورقة التسلسلي وفهرس BookReader.",
        "قارن النص الظاهر في الصورة بمقاطع OCR السابقة في المحادثة، وصحح أخطاء التعرف بالاستناد إلى الصورة.",
        "انقل النص المقروء بترتيبه، وحافظ على المتن والحواشي والإحالات وعلامات النسخ والأرقام.",
        "أخرج النتائج نصيًا فقط: لا تعرض صورة الصفحة ولا تكررها ولا تصف شكلها.",
        "لا تخمّن الكلمات أو الأرقام غير الواضحة. علّم مواضع الشك وبيّن درجة الثقة.",
        pageDescription(metadata),
      ].filter(Boolean).join(String.fromCharCode(10));

      try {
        const response = await app.sendMessage({
          role: "user",
          content: [
            {
              type: "text",
              text: prompt,
              annotations: { audience: ["assistant"] },
            },
            {
              type: "image",
              data: imageBlock.data,
              mimeType: imageBlock.mimeType || "image/jpeg",
              annotations: { audience: ["assistant"] },
            },
          ],
        });

        if (response?.isError) {
          throw new Error("رفض ChatGPT استلام الصورة في رسالة المحادثة.");
        }

        statusNode.textContent = "أُرسلت الورقة تلقائيًا؛ ستظهر نتيجة القراءة نصيًا.";
        try {
          window.openai?.requestClose?.();
        } catch {
          // Closing the status widget is optional; the text-only answer still proceeds.
        }
      } catch (error) {
        lastHandoffKey = "";
        handoffInProgress = false;
        const message = error instanceof Error ? error.message : String(error);
        statusNode.textContent = "تعذّر إرسال صورة الورقة تلقائيًا: " + message;
      }
    }

    app.ontoolresult = (result) => {
      void handoffImage(result);
    };
    app.onhostcontextchanged = applyHostContext;

    app.connect().then(() => applyHostContext(app.getHostContext())).catch((error) => {
      statusNode.textContent = "تعذّر الاتصال بواجهة ChatGPT: " + String(error);
    });
  </script>
</body>
</html>`;

export const iaPageImageUiResource = appResource(IA_PAGE_IMAGE_UI_RESOURCE_URI, {
  name: 'ia-page-image-ui',
  title: 'Automatic Internet Archive Page Reading',
  description:
    'Automatically sends the original scanned page image in assistant-only message context for visual transcription and OCR correction. The image and handoff prompt are hidden from the user; no button or page preview is shown, and the assistant returns text results only.',
  params: ParamsSchema,
  cacheHint: { ttlMs: 3_600_000, cacheScope: 'public' },
  _meta: {
    ui: {
      csp: { resourceDomains: ['https://unpkg.com'] },
    },
  },
  handler: () => APP_HTML,
});
