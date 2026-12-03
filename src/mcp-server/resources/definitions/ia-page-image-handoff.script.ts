/**
 * @fileoverview Browser-side handoff of Archive JPEG scans into ChatGPT model context.
 * @module mcp-server/resources/definitions/ia-page-image-handoff.script
 *
 * The image bytes arrive as an MCP image content block. In ChatGPT, upload the JPEG
 * through the supported file bridge, place its file ID in structured widget state,
 * then send an assistant-only MCP Apps message to start the model turn.
 */

export const IA_PAGE_IMAGE_HANDOFF_SCRIPT = String.raw`
const app = new App({ name: "Internet Archive Page Reader", version: "3.0.0" });
const statusNode = document.getElementById("status");
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
let handoffInProgress = false;
const completedHandoffs = new Set();
const uploadedFilesByKey = new Map();

function applyHostContext(context) {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context?.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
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

function describePage(metadata) {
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

function buildReadingPrompt(metadata) {
  return [
    "اقرأ صورة الورقة المرفقة قراءة بصرية مباشرة، ولا تكتفِ بنص OCR.",
    "استخرج رقم الصفحة المطبوع من الورقة نفسها، وميّزه عن رقم الورقة التسلسلي وفهرس BookReader.",
    "صحح نص OCR بالاستناد إلى الصورة، وحافظ على ترتيب المتن والحواشي والإحالات وعلامات النسخ.",
    "أخرج النص المصحح ورقم الصفحة المطبوع والحواشي ذات الصلة فقط.",
    "لا تخمّن الكلمات أو الأرقام غير الواضحة؛ علّم مواضع الشك وبيّن درجة الثقة.",
    describePage(metadata),
  ].filter(Boolean).join(String.fromCharCode(10));
}

function createJpegFile(imageBlock) {
  const mimeType = imageBlock.mimeType || "image/jpeg";
  if (mimeType !== "image/jpeg") {
    throw new Error("نوع الصورة غير متوقع؛ المطلوب JPEG.");
  }

  const compactBase64 = imageBlock.data.replace(/\\s/g, "");
  const padding = compactBase64.endsWith("==") ? 2 : compactBase64.endsWith("=") ? 1 : 0;
  const estimatedBytes = Math.floor((compactBase64.length * 3) / 4) - padding;
  if (estimatedBytes <= 0 || estimatedBytes > MAX_IMAGE_BYTES) {
    throw new Error("حجم صورة الورقة خارج الحد المسموح.");
  }

  const binary = atob(compactBase64);
  if (binary.length > MAX_IMAGE_BYTES) {
    throw new Error("حجم صورة الورقة يتجاوز الحد المسموح.");
  }

  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return new File([bytes], "internet-archive-page.jpg", { type: mimeType });
}

function getHandoffKey(metadata) {
  return [
    metadata.identifier || "",
    metadata.doc || "",
    metadata.scan_leaf_number ?? "",
    metadata.bookreader_page_index ?? "",
  ].join(":");
}

async function sendAssistantOnlyPrompt(prompt) {
  const response = await app.sendMessage({
    role: "user",
    content: [
      {
        type: "text",
        text: prompt,
        annotations: { audience: ["assistant"] },
      },
    ],
  });

  if (response?.isError) {
    throw new Error("لم يقبل ChatGPT رسالة بدء القراءة.");
  }
}

async function handoffImage(result) {
  if (handoffInProgress || result?.isError) return;

  const content = Array.isArray(result?.content) ? result.content : [];
  const imageBlock = content.find(
    (part) => part?.type === "image" && typeof part.data === "string",
  );

  if (!imageBlock) {
    statusNode.textContent = "لم تصل صورة الورقة من خادم الأرشيف.";
    return;
  }

  const metadata = parseMetadata(result);
  const handoffKey = getHandoffKey(metadata);
  if (completedHandoffs.has(handoffKey)) return;

  handoffInProgress = true;
  statusNode.textContent = "جارٍ تجهيز الصورة للقراءة البصرية…";

  try {
    const prompt = buildReadingPrompt(metadata);
    const openai = window.openai;
    const supportsChatGPTFileHandoff =
      typeof openai?.uploadFile === "function" &&
      typeof openai?.setWidgetState === "function";

    if (supportsChatGPTFileHandoff) {
      let fileId = uploadedFilesByKey.get(handoffKey);

      if (!fileId) {
        const jpegFile = createJpegFile(imageBlock);
        statusNode.textContent = "جارٍ رفع صورة الورقة إلى ChatGPT…";
        const uploadResult = await openai.uploadFile(jpegFile);
        fileId = uploadResult?.fileId;

        if (typeof fileId !== "string" || fileId.length === 0) {
          throw new Error("لم يُرجع ChatGPT معرّفًا صالحًا للملف.");
        }

        uploadedFilesByKey.set(handoffKey, fileId);
      }

      openai.setWidgetState({
        modelContent: prompt,
        privateContent: {
          workflow: "internet-archive-page-reading",
          identifier: metadata.identifier || null,
          doc: metadata.doc || null,
          scanLeafNumber: metadata.scan_leaf_number ?? null,
          bookReaderPageIndex: metadata.bookreader_page_index ?? null,
        },
        imageIds: [fileId],
      });

      await sendAssistantOnlyPrompt(prompt);
    } else {
      // Portable MCP Apps fallback for hosts without ChatGPT's file bridge.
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
        throw new Error("لم يقبل المضيف صورة الورقة عبر جسر MCP Apps.");
      }
    }

    completedHandoffs.add(handoffKey);
    statusNode.textContent = "تم تسليم صورة الورقة إلى النموذج للقراءة البصرية.";
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    statusNode.textContent = "تعذّر تسليم صورة الورقة: " + message;
  } finally {
    handoffInProgress = false;
  }
}

app.ontoolresult = async (result) => {
  await handoffImage(result);
};
app.onhostcontextchanged = applyHostContext;

app.connect()
  .then(() => applyHostContext(app.getHostContext()))
  .catch((error) => {
    statusNode.textContent = "تعذّر الاتصال بواجهة ChatGPT: " + String(error);
  });
`;
