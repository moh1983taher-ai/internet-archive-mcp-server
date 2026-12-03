/**
 * @fileoverview Deliver Archive JPEG scans to ChatGPT through an assistant-only MCP App message.
 * @module mcp-server/resources/definitions/ia-page-image-handoff.script
 *
 * ChatGPT Web does not currently support image blocks through ui/update-model-context.
 * Send the actual JPEG and reading prompt together in one ui/message request instead.
 * Assistant-only audience annotations keep both blocks out of the user-visible transcript.
 */

export const IA_PAGE_IMAGE_HANDOFF_SCRIPT = String.raw`
const app = new App({ name: "Internet Archive Page Reader", version: "3.2.0" });
const statusNode = document.getElementById("status");
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
let handoffInProgress = false;
const completedHandoffs = new Set();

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

function validateImageBlock(imageBlock) {
  if ((imageBlock.mimeType || "image/jpeg") !== "image/jpeg") {
    throw new Error("نوع الصورة غير متوقع؛ المطلوب JPEG.");
  }

  if (typeof imageBlock.data !== "string" || imageBlock.data.length === 0) {
    throw new Error("بيانات صورة الورقة فارغة.");
  }

  const compactBase64 = imageBlock.data.replace(/\s/g, "");
  const maxBase64Length = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
  if (compactBase64.length > maxBase64Length) {
    throw new Error("حجم صورة الورقة يتجاوز الحد المسموح.");
  }

  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compactBase64)) {
    throw new Error("ترميز صورة الورقة Base64 غير صالح.");
  }

  const padding = compactBase64.endsWith("==") ? 2 : compactBase64.endsWith("=") ? 1 : 0;
  const sizeBytes = Math.floor((compactBase64.length * 3) / 4) - padding;
  if (sizeBytes <= 0 || sizeBytes > MAX_IMAGE_BYTES) {
    throw new Error("حجم صورة الورقة خارج الحد المسموح.");
  }
}

function getHandoffKey(metadata) {
  return [
    metadata.identifier || "",
    metadata.doc || "",
    metadata.scan_leaf_number ?? "",
    metadata.bookreader_page_index ?? "",
  ].join(":");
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
  statusNode.textContent = "جارٍ التحقق من صورة الورقة وإرسالها للقراءة البصرية…";

  try {
    validateImageBlock(imageBlock);

    if (typeof app.sendMessage !== "function") {
      throw new Error("المضيف لا يتيح إرسال رسالة MCP Apps.");
    }

    const response = await app.sendMessage({
      role: "user",
      content: [
        {
          type: "text",
          text: buildReadingPrompt(metadata),
          annotations: { audience: ["assistant"] },
        },
        {
          type: "image",
          data: imageBlock.data.replace(/\s/g, ""),
          mimeType: "image/jpeg",
          annotations: { audience: ["assistant"] },
        },
      ],
    });

    if (response?.isError) {
      throw new Error("رفض ChatGPT استلام رسالة القراءة المصورة.");
    }

    completedHandoffs.add(handoffKey);
    statusNode.textContent = "أُرسلت صورة الورقة إلى النموذج للقراءة البصرية.";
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
