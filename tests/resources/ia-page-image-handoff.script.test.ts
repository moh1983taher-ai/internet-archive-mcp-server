/**
 * @fileoverview Runtime tests for the assistant-only JPEG message handoff.
 * @module tests/resources/ia-page-image-handoff.script.test
 */

import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { IA_PAGE_IMAGE_HANDOFF_SCRIPT } from '@/mcp-server/resources/definitions/ia-page-image-handoff.script.js';

type MessageContent = {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  annotations?: { audience: string[] };
};

type CapturedMessage = {
  role: string;
  content: MessageContent[];
};

type HarnessApp = {
  ontoolresult?: (result: unknown) => Promise<void>;
  sendMessage: (message: CapturedMessage) => Promise<{ isError?: boolean }>;
};

const sampleResult = {
  structuredContent: {
    identifier: 'archive-book',
    doc: 'volume-2',
    scan_leaf_number: 6,
    bookreader_page_index: 6,
  },
  content: [{ type: 'image', data: '/9j/2Q==', mimeType: 'image/jpeg' }],
};

function createHarness(sendMessage?: HarnessApp['sendMessage']): {
  app: HarnessApp;
  messages: CapturedMessage[];
  statusNode: { textContent: string };
} {
  const messages: CapturedMessage[] = [];
  const statusNode = { textContent: '' };
  const state: { app: HarnessApp | null } = { app: null };

  class FakeApp {
    ontoolresult?: (result: unknown) => Promise<void>;

    constructor() {
      state.app = this;
    }

    async connect(): Promise<void> {}

    getHostContext(): Record<string, never> {
      return {};
    }

    async sendMessage(message: CapturedMessage): Promise<{ isError?: boolean }> {
      messages.push(message);
      return sendMessage ? sendMessage(message) : {};
    }
  }

  runInNewContext(IA_PAGE_IMAGE_HANDOFF_SCRIPT, {
    App: FakeApp,
    applyDocumentTheme: () => {},
    applyHostFonts: () => {},
    applyHostStyleVariables: () => {},
    document: { getElementById: () => statusNode },
  });

  if (!state.app) throw new Error('MCP Apps runtime did not initialize.');
  return { app: state.app, messages, statusNode };
}

describe('ia page image handoff script', () => {
  it('sends the original JPEG and reading instructions together in one assistant-only message', async () => {
    const harness = createHarness();

    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.messages).toHaveLength(1);
    expect(harness.messages[0]).toMatchObject({
      role: 'user',
      content: [
        {
          type: 'text',
          text: expect.stringContaining('رقم الصفحة المطبوع'),
          annotations: { audience: ['assistant'] },
        },
        {
          type: 'image',
          data: '/9j/2Q==',
          mimeType: 'image/jpeg',
          annotations: { audience: ['assistant'] },
        },
      ],
    });
    expect(harness.messages[0].content[0].text).toContain('volume-2');
    expect(harness.messages[0].content[1].data).toBe('/9j/2Q==');
    expect(harness.statusNode.textContent).toContain('أُرسلت صورة الورقة');
  });

  it('does not send the same scanned page twice in one widget instance', async () => {
    const harness = createHarness();

    await harness.app.ontoolresult?.(sampleResult);
    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.messages).toHaveLength(1);
  });

  it('does not send an empty or missing image payload', async () => {
    const harness = createHarness();
    await harness.app.ontoolresult?.({
      structuredContent: sampleResult.structuredContent,
      content: [{ type: 'text', text: 'metadata only' }],
    });

    expect(harness.messages).toHaveLength(0);
    expect(harness.statusNode.textContent).toContain('لم تصل صورة الورقة');
  });

  it('rejects unexpected MIME types and malformed Base64 without sending', async () => {
    const harness = createHarness();

    await harness.app.ontoolresult?.({
      structuredContent: sampleResult.structuredContent,
      content: [{ type: 'image', data: '/9j/2Q==', mimeType: 'image/jp2' }],
    });
    await harness.app.ontoolresult?.({
      structuredContent: { ...sampleResult.structuredContent, scan_leaf_number: 7 },
      content: [{ type: 'image', data: 'not base64!', mimeType: 'image/jpeg' }],
    });

    expect(harness.messages).toHaveLength(0);
    expect(harness.statusNode.textContent).toContain('ترميز صورة الورقة Base64 غير صالح');
  });

  it('reports a rejected message and allows a later retry', async () => {
    let rejectNext = true;
    const harness = createHarness(async () => {
      if (rejectNext) {
        rejectNext = false;
        return { isError: true };
      }
      return {};
    });

    await harness.app.ontoolresult?.(sampleResult);
    expect(harness.statusNode.textContent).toContain('رفض ChatGPT استلام رسالة القراءة المصورة');

    await harness.app.ontoolresult?.(sampleResult);
    expect(harness.messages).toHaveLength(2);
    expect(harness.statusNode.textContent).toContain('أُرسلت صورة الورقة');
  });

  it('does not mark the page complete while the send promise rejects', async () => {
    const harness = createHarness(async () => {
      throw new Error('transport unavailable');
    });

    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.messages).toHaveLength(1);
    expect(harness.statusNode.textContent).toContain('transport unavailable');
  });
});
