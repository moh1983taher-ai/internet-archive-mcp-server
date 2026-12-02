/**
 * @fileoverview Automatic, invisible page-image handoff to ChatGPT vision.
 * @module mcp-server/resources/definitions/ia-page-image-ui.app-resource
 */

import { appResource, z } from '@cyanheads/mcp-ts-core';

import { IA_PAGE_IMAGE_UI_RESOURCE_URI } from '../../tools/definitions/ia-get-page-image.tool.js';

const ParamsSchema = z.object({}).describe('No parameters. Returns the automatic page-image handoff UI.');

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
    body { margin: 0; padding: 4px 8px; }
    #status { font-size: 12px; line-height: 1.5; }
  </style>
</head>
<body>
  <div id="status" role="status" aria-live="polite">جارٍ تجهيز صورة الصفحة للقراءة البصرية…</div>

  <script type="module">
    import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from "https://unpkg.com/@modelcontextprotocol/ext-apps@2/app-with-deps";

    const app = new App({ name: "Internet Archive Automatic Page Reader", version: "2.0.0" });
    const statusNode = document.getElementById("status");
    let handoffInProgress = false;
    let lastHandoffKey = "";

    function applyHostContext(context) {
      if (context?.theme) applyDocumentTheme(context.theme);
      if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
      if (context?.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
    }

    function safeLabel(value) {
      return String(value ?? "").replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 70);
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

    function makeImageFile(imageBlock, metadata) {
      const mimeType = imageBlock.mimeType || "image/jpeg";
      const binary = atob(imageBlock.data);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
      }
      const name = [
        "internet-archive",
        safeLabel(metadata.identifier),
        safeLabel(metadata.doc),
        Number.isInteger(metadata.scan_leaf_number) ? metadata.scan_leaf_number : "page",
      ].filter(Boolean).join("-") + ".jpg";
      return new File([bytes], name, { type: mimeType });
    }

    async function handoffImage(result) {
      if (handoffInProgress) return;

      const content = Array.isArray(result?.content) ? result.content : [];
      const imageBlock = content.find(
        (part) => part?.type === "image" && typeof part.data === "string",
      );
      const metadata = parseMetadata(result);

      if (!imageBlock) {
        statusNode.textContent = "لم تصل صورة الصفحة من خادم الأرشيف.";
        return;
      }

      const handoffKey = [
        metadata.identifier ?? "",
        metadata.doc ?? "",
        metadata.scan_leaf_number ?? "",
      ].join(":");
      if (handoffKey === lastHandoffKey) return;

      const openai = window.openai;
      if (
        typeof openai?.uploadFile !== "function" ||
        typeof openai?.setWidgetState !== "function" ||
        typeof openai?.sendFollowUpMessage !== "function"
      ) {
        statusNode.textContent = "هذه الجلسة لا تتيح تسليم الصورة تلقائيًا إلى الرؤية.";
        return;
      }

      handoffInProgress = true;
      lastHandoffKey = handoffKey;
      statusNode.textContent = "جارٍ إرفاق صورة الورقة وبدء قراءتها…";

      try {
        const file = makeImageFile(imageBlock, metadata);
        const uploaded = await openai.uploadFile(file);
        const fileId = uploaded?.fileId;
        if (typeof fileId !== "string" || fileId.length === 0) {
          throw new Error("لم تُرجع خدمة رفع الملفات معرّف الصورة.");
        }

        const prompt = [
          "اقرأ صورة الورقة المرفقة قراءة بصرية مباشرة، ولا تكتفِ بنص OCR.",
          "استخرج رقم الصفحة المطبوع من الورقة نفسها، وميّزه عن رقم الورقة التسلسلي وفهرس BookReader.",
          "قارن النص الظاهر في الصورة بمقاطع OCR التي سبقت هذه الرسالة في المحادثة، وصحح أخطاء التعرف بالاستناد إلى الصورة.",
          "انقل النص المقروء بترتيبه، وأبقِ الحواشي والإحالات وعلامات النسخ المهمة.",
          "أخرج النتائج نصيًا فقط؛ لا تعرض الصورة ولا تصف شكلها إلا عند الحاجة لتوضيح موضع ملتبس.",
          "لا تخمّن الكلمات أو الأرقام غير الواضحة. علّم مواضع الشك وبيّن درجة الثقة.",
          pageDescription(metadata),
        ].filter(Boolean).join(String.fromCharCode(10));

        const previousState =
          openai.widgetState && typeof openai.widgetState === "object"
            ? openai.widgetState
            : {};
        openai.setWidgetState({
          ...previousState,
          modelContent: prompt,
          imageIds: [fileId],
        });

        const response = await openai.sendFollowUpMessage({
          prompt,
          scrollToBottom: false,
        });
        if (response?.isError) {
          throw new Error("رفض ChatGPT بدء القراءة البصرية.");
        }

        statusNode.textContent = "أُرسلت الصورة إلى ChatGPT، وتُجرى القراءة البصرية تلقائيًا.";
        try {
          openai.requestClose?.();
        } catch {
          // Closing the status widget is optional; the text-only reading still proceeds.
        }
      } catch (error) {
        lastHandoffKey = "";
        handoffInProgress = false;
        const message = error instanceof Error ? error.message : String(error);
        statusNode.textContent = "تعذّر تسليم صورة الصفحة تلقائيًا: " + message;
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
    'Automatically uploads a fetched scanned page to the current ChatGPT conversation for visual transcription and OCR correction, without showing the page or requiring a button.',
  params: ParamsSchema,
  cacheHint: { ttlMs: 3_600_000, cacheScope: 'public' },
  _meta: {
    ui: {
      csp: { resourceDomains: ['https://unpkg.com'] },
    },
  },
  handler: () => APP_HTML,
});
