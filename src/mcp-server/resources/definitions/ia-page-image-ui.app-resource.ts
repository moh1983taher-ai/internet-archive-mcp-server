/**
 * @fileoverview ChatGPT image handoff UI for scanned Internet Archive pages.
 * @module mcp-server/resources/definitions/ia-page-image-ui.app-resource
 */

import { appResource, z } from '@cyanheads/mcp-ts-core';

import { IA_PAGE_IMAGE_UI_RESOURCE_URI } from '../../tools/definitions/ia-get-page-image.tool.js';

const ParamsSchema = z.object({}).describe('No parameters. Returns the static page-image UI.');

const APP_HTML = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>صورة صفحة من أرشيف الإنترنت</title>
  <style>
    :root {
      color-scheme: light dark;
      font-family: var(--font-sans, system-ui, sans-serif);
      color: var(--color-text-primary, #172033);
      background: var(--color-background-primary, #fff);
    }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 16px; }
    .panel {
      display: grid;
      gap: 12px;
      border: 1px solid var(--color-border-primary, #d7dce3);
      border-radius: 12px;
      padding: 12px;
      background: var(--color-background-primary, #fff);
    }
    .heading { font-size: 14px; font-weight: 650; }
    .meta, .status { color: var(--color-text-secondary, #657080); font-size: 12px; }
    .preview {
      display: block;
      width: 100%;
      max-height: 620px;
      object-fit: contain;
      background: var(--color-background-secondary, #f3f4f6);
      border-radius: 8px;
    }
    button {
      width: 100%;
      border: 0;
      border-radius: 8px;
      padding: 11px 14px;
      color: var(--color-text-inverse, #fff);
      background: var(--color-background-inverse, #2457a7);
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    button:disabled { opacity: .55; cursor: wait; }
    .status { min-height: 18px; line-height: 1.6; }
  </style>
</head>
<body>
  <main class="panel">
    <div class="heading">صورة الورقة المصوّرة</div>
    <div id="meta" class="meta">بانتظار الصورة…</div>
    <img id="preview" class="preview" alt="صورة صفحة الكتاب" hidden />
    <button id="send" type="button" disabled>إرسال الصورة إلى ChatGPT لقراءتها بصريًا</button>
    <div id="status" class="status" role="status" aria-live="polite">ستُرسل الصورة نفسها إلى المحادثة، لا رابطها فقط.</div>
  </main>

  <script type="module">
    import {
      App,
      applyDocumentTheme,
      applyHostFonts,
      applyHostStyleVariables,
    } from "https://unpkg.com/@modelcontextprotocol/ext-apps@2/app-with-deps";

    const app = new App({ name: "Internet Archive Page Image", version: "1.0.0" });
    const preview = document.getElementById("preview");
    const metaNode = document.getElementById("meta");
    const statusNode = document.getElementById("status");
    const sendButton = document.getElementById("send");

    let imageBlock = null;
    let pageMetadata = {};
    let sending = false;

    function applyHostContext(context) {
      if (context?.theme) applyDocumentTheme(context.theme);
      if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
      if (context?.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
    }

    function setStatus(message) {
      statusNode.textContent = message;
    }

    function pageDescription(metadata) {
      const parts = [];
      if (metadata.identifier) parts.push("الكتاب: " + metadata.identifier);
      if (metadata.doc) parts.push("المجلد/الوثيقة: " + metadata.doc);
      if (Number.isInteger(metadata.scan_leaf_number)) {
        parts.push("رقم الورقة في الأرشيف: " + metadata.scan_leaf_number);
      }
      if (Number.isInteger(metadata.bookreader_page_index)) {
        parts.push("فهرس BookReader: " + metadata.bookreader_page_index);
      }
      if (metadata.image_width && metadata.image_height) {
        parts.push("الأبعاد: " + metadata.image_width + " × " + metadata.image_height);
      }
      return parts.join(" · ");
    }

    app.ontoolresult = (result) => {
      const content = Array.isArray(result?.content) ? result.content : [];
      imageBlock = content.find(
        (part) => part?.type === "image" && typeof part.data === "string",
      ) ?? null;
      pageMetadata = result?.structuredContent ?? {};

      metaNode.textContent = pageDescription(pageMetadata) || "صورة صفحة من أرشيف الإنترنت";
      if (!imageBlock) {
        preview.hidden = true;
        sendButton.disabled = true;
        setStatus("لم تصل بيانات الصورة إلى الواجهة. وصلت بيانات الأداة، لكن كتلة الصورة غير موجودة.");
        return;
      }

      const mimeType = imageBlock.mimeType || "image/jpeg";
      preview.src = "data:" + mimeType + ";base64," + imageBlock.data;
      preview.hidden = false;
      sendButton.disabled = false;
      setStatus("وصل ملف الصورة إلى الواجهة. يمكنك إرساله إلى ChatGPT لقراءته بصريًا.");
    };

    sendButton.addEventListener("click", async () => {
      if (!imageBlock || sending) return;
      sending = true;
      sendButton.disabled = true;
      sendButton.textContent = "جارٍ إرفاق الصورة…";
      setStatus("يجري نقل ملف الصورة إلى المحادثة.");

      const mimeType = imageBlock.mimeType || "image/jpeg";
      const prompt = [
        "أرفقتُ صورة ورقة أصلية من كتاب في أرشيف الإنترنت.",
        "اقرأ الصورة بصريًا بنفسك، ولا تعتمد على رقم الورقة التسلسلي في الأرشيف بوصفه رقم الصفحة المطبوع.",
        "استخرج رقم الصفحة المطبوع إن كان ظاهرًا، وانقل النص المطبوع مع تصحيح أخطاء OCR بالرجوع إلى الصورة.",
        "حافظ على ترتيب المتن والحواشي وعلامات الترقيم وأرقام الأحاديث والإحالات قدر الإمكان.",
        "ميّز الكلمات غير المقروءة أو المحتملة، ولا تخمّنها. اذكر مواضع الشك ودرجة الثقة.",
        pageDescription(pageMetadata),
      ].filter(Boolean).join("\n");

      try {
        const bytes = Uint8Array.from(atob(imageBlock.data), (character) =>
          character.charCodeAt(0),
        );
        const filename = "internet-archive-page-" +
          (Number.isInteger(pageMetadata.scan_leaf_number) ? pageMetadata.scan_leaf_number : "scan") +
          ".jpg";
        const file = new File([bytes], filename, { type: mimeType });
        const openai = window.openai;

        if (
          typeof openai?.uploadFile === "function" &&
          typeof openai?.setWidgetState === "function" &&
          typeof openai?.sendFollowUpMessage === "function"
        ) {
          const uploaded = await openai.uploadFile(file);
          if (!uploaded?.fileId) throw new Error("لم يُرجع ChatGPT معرّف الملف المرفوع.");

          openai.setWidgetState({
            modelContent: prompt,
            privateContent: {
              imageName: filename,
              mimeType,
              imageSource: pageMetadata.image_source ?? null,
              imageUrl: pageMetadata.image_url ?? null,
            },
            imageIds: [uploaded.fileId],
          });

          await openai.sendFollowUpMessage({
            prompt: "اقرأ الصورة المرفقة الآن قراءة بصرية دقيقة، وصحح نص OCR واستخرج رقم الصفحة المطبوع وفق التعليمات والسياق المرفقين.",
          });
          setStatus("تم إرفاق الصورة بالمحادثة وإرسال طلب قراءتها إلى ChatGPT.");
        } else {
          await app.sendMessage({
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image", data: imageBlock.data, mimeType },
            ],
          });
          setStatus("أُرسلت الصورة إلى المحادثة عبر واجهة MCP Apps.");
        }

        sendButton.textContent = "أُرسلت الصورة";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStatus("تعذّر إرسال الصورة: " + message);
        sendButton.disabled = false;
        sendButton.textContent = "إعادة إرسال الصورة إلى ChatGPT";
        sending = false;
      }
    });

    app.onhostcontextchanged = applyHostContext;
    app.connect().then(() => applyHostContext(app.getHostContext()));
  </script>
</body>
</html>`;

export const iaPageImageUiResource = appResource(IA_PAGE_IMAGE_UI_RESOURCE_URI, {
  name: 'ia-page-image-ui',
  title: 'Internet Archive Page Image',
  description:
    'Displays a scanned book page and lets the user attach the actual image to the current ChatGPT conversation for visual reading.',
  params: ParamsSchema,
  cacheHint: { ttlMs: 3_600_000, cacheScope: 'public' },
  _meta: {
    ui: {
      csp: { resourceDomains: ['https://unpkg.com'] },
    },
  },
  handler: () => APP_HTML,
});
