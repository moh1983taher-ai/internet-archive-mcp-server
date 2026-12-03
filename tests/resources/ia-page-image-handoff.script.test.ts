/**
 * @fileoverview Runtime tests for uploading Archive JPEG scans into ChatGPT vision context.
 * @module tests/resources/ia-page-image-handoff.script.test
 */

import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { IA_PAGE_IMAGE_HANDOFF_SCRIPT } from '@/mcp-server/resources/definitions/ia-page-image-handoff.script.js';

type UploadedFile = {
  name: string;
  type: string;
  size: number;
  bytes: Uint8Array;
};

type WidgetState = {
  modelContent?: string;
  imageIds?: string[];
  [key: string]: unknown;
};

type HarnessOptions = {
  uploadFile?: (file: UploadedFile) => Promise<{ fileId?: string }>;
  sendFollowUpMessage?: (args: { prompt: string }) => Promise<void>;
  exposeHost?: boolean;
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

function createHarness(options: HarnessOptions = {}): {
  app: { ontoolresult?: (result: unknown) => Promise<void> };
  uploads: UploadedFile[];
  widgetStates: WidgetState[];
  followUps: string[];
  statusNode: { textContent: string };
} {
  const uploads: UploadedFile[] = [];
  const widgetStates: WidgetState[] = [];
  const followUps: string[] = [];
  const statusNode = { textContent: '' };
  const state: { app: { ontoolresult?: (result: unknown) => Promise<void> } | null } = {
    app: null,
  };

  class FakeFile {
    readonly name: string;
    readonly type: string;
    readonly size: number;
    readonly bytes: Uint8Array;

    constructor(parts: Uint8Array[], name: string, fileOptions: { type: string }) {
      this.name = name;
      this.type = fileOptions.type;
      this.bytes = parts[0];
      this.size = this.bytes.byteLength;
    }
  }

  const openai: {
    widgetState: WidgetState;
    uploadFile: (file: UploadedFile) => Promise<{ fileId?: string }>;
    setWidgetState: (nextState: WidgetState) => void;
    sendFollowUpMessage: (args: { prompt: string }) => Promise<void>;
  } = {
    widgetState: { existingFlag: 'preserved' },
    async uploadFile(file: UploadedFile): Promise<{ fileId?: string }> {
      uploads.push(file);
      return options.uploadFile
        ? options.uploadFile(file)
        : { fileId: 'file_archive_page_1' };
    },
    setWidgetState(nextState: WidgetState): void {
      widgetStates.push(nextState);
      openai.widgetState = nextState;
    },
    async sendFollowUpMessage(args: { prompt: string }): Promise<void> {
      followUps.push(args.prompt);
      if (options.sendFollowUpMessage) {
        await options.sendFollowUpMessage(args);
      }
    },
  };

  class FakeApp {
    ontoolresult?: (result: unknown) => Promise<void>;

    constructor() {
      state.app = this;
    }

    async connect(): Promise<void> {}

    getHostContext(): Record<string, never> {
      return {};
    }
  }

  runInNewContext(IA_PAGE_IMAGE_HANDOFF_SCRIPT, {
    App: FakeApp,
    File: FakeFile,
    Uint8Array,
    atob,
    window: options.exposeHost === false ? {} : { openai },
    applyDocumentTheme: () => {},
    applyHostFonts: () => {},
    applyHostStyleVariables: () => {},
    document: { getElementById: () => statusNode },
  });

  if (!state.app) throw new Error('MCP Apps runtime did not initialize.');
  return { app: state.app, uploads, widgetStates, followUps, statusNode };
}

describe('ia page image handoff script', () => {
  it('uploads the original JPEG and attaches it to the next ChatGPT vision turn', async () => {
    const harness = createHarness();

    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.uploads).toHaveLength(1);
    expect(harness.uploads[0]).toMatchObject({
      name: 'archive-scanned-page.jpg',
      type: 'image/jpeg',
      size: 4,
    });
    expect(Array.from(harness.uploads[0].bytes)).toEqual([255, 216, 255, 217]);

    expect(harness.widgetStates).toHaveLength(1);
    expect(harness.widgetStates[0]).toMatchObject({
      existingFlag: 'preserved',
      modelContent: expect.stringContaining('رقم الصفحة المطبوع'),
      imageIds: ['file_archive_page_1'],
    });
    expect(harness.widgetStates[0].modelContent).toContain('volume-2');

    expect(harness.followUps).toHaveLength(1);
    expect(harness.followUps[0]).toContain('اقرأ صورة الورقة');
    expect(harness.statusNode.textContent).toContain('رُفعت صورة الورقة');
  });

  it('does not upload or attach the same scanned page twice in one widget instance', async () => {
    const harness = createHarness();

    await harness.app.ontoolresult?.(sampleResult);
    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.uploads).toHaveLength(1);
    expect(harness.widgetStates).toHaveLength(1);
    expect(harness.followUps).toHaveLength(1);
  });

  it('does not attempt an upload when the image payload is missing', async () => {
    const harness = createHarness();
    await harness.app.ontoolresult?.({
      structuredContent: sampleResult.structuredContent,
      content: [{ type: 'text', text: 'metadata only' }],
    });

    expect(harness.uploads).toHaveLength(0);
    expect(harness.widgetStates).toHaveLength(0);
    expect(harness.statusNode.textContent).toContain('لم تصل بيانات صورة الورقة');
  });

  it('rejects unexpected MIME types and malformed Base64 without uploading', async () => {
    const harness = createHarness();

    await harness.app.ontoolresult?.({
      structuredContent: sampleResult.structuredContent,
      content: [{ type: 'image', data: '/9j/2Q==', mimeType: 'image/jp2' }],
    });
    await harness.app.ontoolresult?.({
      structuredContent: { ...sampleResult.structuredContent, scan_leaf_number: 7 },
      content: [{ type: 'image', data: 'not base64!', mimeType: 'image/jpeg' }],
    });

    expect(harness.uploads).toHaveLength(0);
    expect(harness.statusNode.textContent).toContain('ترميز صورة الورقة Base64 غير صالح');
  });

  it('reports missing ChatGPT file APIs instead of claiming the image was attached', async () => {
    const harness = createHarness({ exposeHost: false });

    await harness.app.ontoolresult?.(sampleResult);

    expect(harness.uploads).toHaveLength(0);
    expect(harness.widgetStates).toHaveLength(0);
    expect(harness.statusNode.textContent).toContain('لا يتيح واجهات رفع الملفات');
  });

  it('reuses an uploaded file when the follow-up turn fails and is retried', async () => {
    let rejectNext = true;
    const harness = createHarness({
      sendFollowUpMessage: async () => {
        if (rejectNext) {
          rejectNext = false;
          throw new Error('follow-up unavailable');
        }
      },
    });

    await harness.app.ontoolresult?.(sampleResult);
    expect(harness.statusNode.textContent).toContain('follow-up unavailable');

    await harness.app.ontoolresult?.(sampleResult);
    expect(harness.uploads).toHaveLength(1);
    expect(harness.followUps).toHaveLength(2);
    expect(harness.statusNode.textContent).toContain('رُفعت صورة الورقة');
  });

  it('reports upload failures and permits a retry', async () => {
    let rejectNext = true;
    const harness = createHarness({
      uploadFile: async () => {
        if (rejectNext) {
          rejectNext = false;
          throw new Error('upload unavailable');
        }
        return { fileId: 'file_archive_page_retry' };
      },
    });

    await harness.app.ontoolresult?.(sampleResult);
    expect(harness.statusNode.textContent).toContain('upload unavailable');

    await harness.app.ontoolresult?.(sampleResult);
    expect(harness.uploads).toHaveLength(2);
    expect(harness.followUps).toHaveLength(1);
    expect(harness.statusNode.textContent).toContain('رُفعت صورة الورقة');
  });
});
