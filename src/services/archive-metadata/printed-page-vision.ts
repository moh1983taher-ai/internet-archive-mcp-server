/** Optional, bounded visual reading of the printed number on a native Archive scan. */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const MAX_BYTES = 16 * 1024 * 1024;
const CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
const CACHE_MAX = 512;
const PROMPT =
  'Inspect this complete scanned Arabic book page visually. Find the printed page number (pagination), wherever it is printed. Ignore footnote markers, reference numbers, decorative ornaments and handwritten marks. Read the actual digits as printed; do not infer missing digits or guess a number. Return JSON only with fields printed_digits (string or null), location (short description of exact physical location), and note (brief visual evidence or reason unreadable). If uncertain, return null. Do not transcribe the body text.';

const DECODE = [
  'import sys',
  'from PIL import Image',
  'Image.MAX_IMAGE_PIXELS = 30000000',
  'with Image.open(sys.argv[1]) as im:',
  '    assert im.format == "JPEG2000"',
  '    assert im.width * im.height <= 30000000',
  '    im.convert("L").convert("RGB").save(sys.stdout.buffer, format="JPEG", quality=96, subsampling=0)',
].join('\n');

interface VisionResult {
  number: string;
}

export function normalizePrintedDigits(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const digits = value.trim().replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x6f0 ? code - 0x6f0 : code - 0x660);
  });
  return /^[0-9]{1,5}$/.test(digits) ? String(Number(digits)) : undefined;
}

function safeComponent(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 300 &&
    value !== '.' &&
    value !== '..' &&
    !/[\\/?#]/.test(value) &&
    [...value].every((character) => character.charCodeAt(0) >= 32)
  );
}

export function nativePageUrl(identifier: string, doc: string, zip: string, leaf: number): string {
  if (
    !safeComponent(identifier) ||
    !safeComponent(doc) ||
    zip !== doc + '_jp2.zip' ||
    !Number.isSafeInteger(leaf) ||
    leaf < 0
  ) {
    throw new Error('Unsupported Archive scan member path');
  }
  const member = doc + '_jp2/' + doc + '_' + String(leaf).padStart(4, '0') + '.jp2';
  return (
    'https://archive.org/download/' +
    [identifier, zip, member].map(encodeURIComponent).join('/')
  );
}

async function boundedBody(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.ok || !response.body) throw new Error('Upstream read failed');
  const length = Number(response.headers.get('content-length'));
  if (length > maxBytes) {
    await response.body.cancel();
    throw new Error('Upstream image exceeds size limit');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) throw new Error('Upstream image exceeds size limit');
      chunks.push(part.value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function downloadNative(url: string, signal: AbortSignal): Promise<Buffer> {
  let target = new URL(url);
  for (let redirects = 0; redirects < 5; redirects += 1) {
    if (
      target.protocol !== 'https:' ||
      target.username ||
      target.password ||
      (target.hostname !== 'archive.org' && !target.hostname.endsWith('.archive.org'))
    ) {
      throw new Error('Unexpected Archive download host');
    }
    const response = await fetch(target, { signal, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('Missing Archive redirect');
      target = new URL(location, target);
      continue;
    }
    return boundedBody(response, MAX_BYTES);
  }
  throw new Error('Too many Archive redirects');
}

async function decodeNative(image: Buffer, signal: AbortSignal): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), 'ia-vision-'));
  try {
    const input = join(directory, 'page.jp2');
    await writeFile(input, image, { mode: 0o600 });
    const result = await exec('python3', ['-c', DECODE, input], {
      encoding: 'buffer',
      maxBuffer: 8 * 1024 * 1024,
      signal,
    });
    return result.stdout;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function parseVisionResponse(value: unknown): VisionResult | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const data = value as {
    candidates?: {
      finishReason?: string;
      content?: { parts?: { text?: string; thought?: boolean }[] };
    }[];
  };
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason !== 'STOP') return undefined;
  const raw = candidate.content?.parts
    ?.filter((part) => !part.thought)
    .map((part) => part.text ?? '')
    .join('');
  if (!raw) return undefined;
  try {
    const result = JSON.parse(raw) as { printed_digits?: unknown; location?: unknown };
    const number = normalizePrintedDigits(result?.printed_digits);
    if (!number || typeof result.location !== 'string' || !result.location.trim()) return undefined;
    return { number };
  } catch {
    return undefined;
  }
}

const cache = new Map<string, { result: VisionResult; expires: number }>();
let active = false;
let quotaDate = '';
let requestsToday = 0;

export async function readVisualPageNumber(
  identifier: string,
  doc: string,
  zip: string,
  revision: string,
  leaf: number,
  callerSignal: AbortSignal,
  remainingMs: number,
): Promise<VisionResult | undefined> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (process.env.IA_GEMINI_ENABLED !== 'true' || !key) return undefined;
  const model = process.env.IA_GEMINI_MODEL?.trim() || 'gemini-3.6-flash';
  if (!/^gemini-[a-zA-Z0-9._-]+$/.test(model)) return undefined;
  const cacheKey = JSON.stringify([identifier, doc, zip, revision, leaf, model]);
  const cached = cache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.result;
  if (cached) cache.delete(cacheKey);
  const day = new Date().toISOString().slice(0, 10);
  if (day !== quotaDate) {
    quotaDate = day;
    requestsToday = 0;
  }
  const configured = Number(process.env.IA_GEMINI_DAILY_LIMIT ?? '20');
  const limit = Number.isSafeInteger(configured) && configured > 0 ? Math.min(configured, 200) : 20;
  // Process-local spending/concurrency guard, not a persistent account quota.
  if (active || requestsToday >= limit || remainingMs < 8_000 || callerSignal.aborted) {
    return undefined;
  }
  active = true;
  try {
    const signal = AbortSignal.any([
      callerSignal,
      AbortSignal.timeout(Math.max(1, Math.min(28_000, remainingMs - 1_000))),
    ]);
    const native = await downloadNative(nativePageUrl(identifier, doc, zip, leaf), signal);
    const jpeg = await decodeNative(native, signal);
    signal.throwIfAborted();
    requestsToday += 1;
    const response = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
      {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } },
                { text: PROMPT },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            maxOutputTokens: 1024,
            thinkingConfig: { thinkingLevel: 'MINIMAL' },
          },
        }),
      },
    );
    const result = parseVisionResponse(JSON.parse((await boundedBody(response, 128 * 1024)).toString()));
    if (result) {
      cache.set(cacheKey, { result, expires: Date.now() + CACHE_TTL });
      while (cache.size > CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    }
    return result;
  } catch {
    // The existing search result remains useful even when vision fails.
    return undefined;
  } finally {
    active = false;
  }
}
