/**
 * @fileoverview Runtime tests for the automatic MCP Apps image-context handoff.
 * @module tests/resources/ia-page-image-handoff.script.test
 */

import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { IA_PAGE_IMAGE_HANDOFF_SCRIPT } from '@/mcp-server/resources/definitions/ia-page-image-handoff.script.js';

type CapturedEvent = {
  type: string;
  params?: {
    content?: Array<{
      type: string;
      text?: string;
      data?: string;
      mimeType?: string;
      annotations?: { audience: string[] };
    }>;
    structuredContent?: Record<string, unknown>;
  };
  message?: {
    role: string;
    content: Array<{
      type: string;
      text?: string;
      data?: string;
      mimeType?: string;
      annotations?: { audience: string[] };
    }>;
  };
};

type HarnessApp = {
  ontoolresult?: (result: unknown) => Promise<void>;
  updateModelContext?: (params: CapturedEvent['params']) => Promise<void>;
  sendMessage: (message: CapturedEvent['message']) => Promise<{ isError?: boolean }>;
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

function createHarness(withUpdateModelContext = true): {
  app: HarnessApp;
  events: CapturedEvent[];
  statusNode: { textContent: string };
} {
  const events: CapturedEvent[] = [];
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

    async updateModelContext(params: CapturedEvent['params']): Promise<void> {
      events.push({ type: 'updateModelContext', params });
    }

    async sendMessage(message: CapturedEvent['message']): Promise<{ isError?: boolean }> {
      events.push({ type: 'sendMessage', message });
      return {};
    }
  }

  const runtimeApp = new FakeApp();
  if (!withUpdateModelContext) {
    runtimeApp.updateModelContext = undefined;
  }

  runInNewContext(IA_PAGE_IMAGE_HANDOFF_SCRIPT, {
    App: class {
      constructor() {
        return runtimeApp;
      }
    },
    applyDocumentTheme: () => {},
    applyHostFonts: () => {},
    applyHostStyleVariables: () => {},
    document: { getElementById: () => statusNode },
  });

  if (!state.app) throw new Error('MCP Apps runtime did not initialize.');
  return { app: state.app, events, statusNode };
}

describe('ia page image handoff script', () => {
  it('updates model context with the actual JPEG image before sending the reading prompt', async () => {
    const harness = createHarness();

    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.events.map((event) => event.type)).toEqual([
      'updateModelContext',
      'sendMessage',
    ]);
    expect(harness.events[0].params?.content).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('volume-2'),
      },
      {
        type: 'image',
        data: '/9j/2Q==',
        mimeType: 'image/jpeg',
      },
    ]);
    expect(harness.events[0].params?.structuredContent).toMatchObject({
      workflow: 'internet-archive-page-reading',
      identifier: 'archive-book',
      doc: 'volume-2',
      scanLeafNumber: 6,
      bookReaderPageIndex: 6,
      mimeType: 'image/jpeg',
    });
    expect(harness.events[1].message).toMatchObject({
      role: 'user',
      content: [
        {
          type: 'text',
          text: expect.stringContaining('رقم الصفحة المطبوع'),
          annotations: { audience: ['assistant'] },
        },
      ],
    });
    expect(harness.statusNode.textContent).toContain('بدء القراءة البصرية');
  });

  it('does not stage or send the same scanned page twice in one widget instance', async () => {
    const harness = createHarness();

    await harness.app.ontoolresult?.(sampleResult);
    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.events.map((event) => event.type)).toEqual([
      'updateModelContext',
      'sendMessage',
    ]);
  });

  it('uses a direct assistant-only text-and-image message if the host lacks updateModelContext', async () => {
    const harness = createHarness(false);

    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.events).toHaveLength(1);
    expect(harness.events[0].type).toBe('sendMessage');
    expect(harness.events[0].message?.content).toHaveLength(2);
    expect(harness.events[0].message?.content[1]).toMatchObject({
      type: 'image',
      data: '/9j/2Q==',
      mimeType: 'image/jpeg',
      annotations: { audience: ['assistant'] },
    });
  });

  it('does not send an empty or missing image payload', async () => {
    const harness = createHarness(false);
    await harness.app.ontoolresult?.({
      structuredContent: sampleResult.structuredContent,
      content: [{ type: 'text', text: 'metadata only' }],
    });

    expect(harness.events).toHaveLength(0);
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

    expect(harness.events).toHaveLength(0);
    expect(harness.statusNode.textContent).toContain('ترميز صورة الورقة Base64 غير صالح');
  });

  it('does not send a follow-up if the host rejects the model-context update', async () => {
    const harness = createHarness();
    harness.app.updateModelContext = async (params) => {
      harness.events.push({ type: 'updateModelContext', params });
      throw new Error('unsupported image content');
    };

    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.events.map((event) => event.type)).toEqual(['updateModelContext']);
    expect(harness.statusNode.textContent).toContain('unsupported image content');
  });
});
