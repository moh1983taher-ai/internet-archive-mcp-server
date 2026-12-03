/**
 * @fileoverview Runtime tests for the automatic ChatGPT scanned-page image handoff.
 * @module tests/resources/ia-page-image-handoff.script.test
 */

import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { IA_PAGE_IMAGE_HANDOFF_SCRIPT } from '@/mcp-server/resources/definitions/ia-page-image-handoff.script.js';

type CapturedEvent = {
  type: string;
  file?: { name: string; type: string; size: number };
  widgetState?: {
    modelContent?: string;
    imageIds?: string[];
    privateContent?: Record<string, unknown>;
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

function createHarness(openai: Record<string, unknown> | undefined): {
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

    async sendMessage(message: CapturedEvent['message']): Promise<{ isError?: boolean }> {
      events.push({ type: 'sendMessage', message });
      return {};
    }
  }

  class FakeFile {
    name: string;
    type: string;
    size: number;
    parts: Uint8Array[];

    constructor(parts: Uint8Array[], name: string, options: { type: string }) {
      this.parts = parts;
      this.name = name;
      this.type = options.type;
      this.size = parts.reduce((total, part) => total + part.byteLength, 0);
    }
  }

  runInNewContext(IA_PAGE_IMAGE_HANDOFF_SCRIPT, {
    App: FakeApp,
    applyDocumentTheme: () => {},
    applyHostFonts: () => {},
    applyHostStyleVariables: () => {},
    document: { getElementById: () => statusNode },
    window: { openai },
    File: FakeFile,
    atob: globalThis.atob,
    Uint8Array,
  });

  if (!state.app) throw new Error('MCP Apps runtime did not initialize.');
  return { app: state.app, events, statusNode };
}

describe('ia page image handoff script', () => {
  it('uploads the JPEG, registers its file ID as model-visible image state, then sends an assistant-only trigger', async () => {
    const events: CapturedEvent[] = [];
    const openai = {
      async uploadFile(file: CapturedEvent['file']) {
        events.push({ type: 'uploadFile', file });
        return { fileId: 'sediment://file_archive_page' };
      },
      setWidgetState(widgetState: CapturedEvent['widgetState']) {
        events.push({ type: 'setWidgetState', widgetState });
      },
    };
    const harness = createHarness(openai);
    harness.app.sendMessage = async (message) => {
      events.push({ type: 'sendMessage', message });
      return {};
    };

    await harness.app.ontoolresult?.(sampleResult);

    expect(events.map((event) => event.type)).toEqual([
      'uploadFile',
      'setWidgetState',
      'sendMessage',
    ]);
    expect(events[0].file).toMatchObject({
      name: 'internet-archive-page.jpg',
      type: 'image/jpeg',
      size: 4,
    });
    expect(events[1].widgetState).toMatchObject({
      imageIds: ['sediment://file_archive_page'],
      privateContent: {
        workflow: 'internet-archive-page-reading',
        identifier: 'archive-book',
        doc: 'volume-2',
        scanLeafNumber: 6,
        bookReaderPageIndex: 6,
      },
    });
    expect(events[1].widgetState?.modelContent).toContain('رقم الصفحة المطبوع');
    expect(events[2].message).toMatchObject({
      role: 'user',
      content: [
        {
          type: 'text',
          annotations: { audience: ['assistant'] },
        },
      ],
    });
    expect(events[2].message?.content[0].text).toContain('volume-2');
    expect(harness.statusNode.textContent).toContain('تم تسليم صورة الورقة');
  });

  it('does not upload or send the same scanned page twice in one widget instance', async () => {
    let uploads = 0;
    let messages = 0;
    const openai = {
      async uploadFile() {
        uploads += 1;
        return { fileId: 'sediment://file_archive_page' };
      },
      setWidgetState() {},
    };
    const harness = createHarness(openai);
    harness.app.sendMessage = async () => {
      messages += 1;
      return {};
    };

    await harness.app.ontoolresult?.(sampleResult);
    await harness.app.ontoolresult?.(sampleResult);

    expect(uploads).toBe(1);
    expect(messages).toBe(1);
  });

  it('uses the standard MCP Apps image-message fallback when ChatGPT file APIs are unavailable', async () => {
    const harness = createHarness(undefined);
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
    const harness = createHarness(undefined);
    await harness.app.ontoolresult?.({
      structuredContent: sampleResult.structuredContent,
      content: [{ type: 'text', text: 'metadata only' }],
    });

    expect(harness.events).toHaveLength(0);
    expect(harness.statusNode.textContent).toContain('لم تصل صورة الورقة');
  });

  it('rejects unexpected MIME types and reports the failure without sending', async () => {
    const openai = {
      async uploadFile() {
        throw new Error('uploadFile should not be called');
      },
      setWidgetState() {},
    };
    const harness = createHarness(openai);
    await harness.app.ontoolresult?.({
      structuredContent: sampleResult.structuredContent,
      content: [{ type: 'image', data: '/9j/2Q==', mimeType: 'image/jp2' }],
    });

    expect(harness.events).toHaveLength(0);
    expect(harness.statusNode.textContent).toContain('نوع الصورة غير متوقع');
  });
});
