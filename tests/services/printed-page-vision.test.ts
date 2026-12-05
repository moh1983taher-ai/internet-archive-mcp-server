import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildVisionPrompt,
  classifyGeminiError,
  fetchGeminiWithRetry,
  nativePageUrl,
  normalizePrintedDigits,
  parseVisionResponse,
  readVisualPageNumber,
} from '@/services/archive-metadata/printed-page-vision.js';

describe('printed page vision', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('normalizes Arabic-Indic and Eastern Arabic-Indic digits without guessing', () => {
    expect(normalizePrintedDigits('٤٩١')).toBe('491');
    expect(normalizePrintedDigits('۳۱۲')).toBe('312');
    expect(normalizePrintedDigits('313')).toBe('313');
    expect(normalizePrintedDigits('page 491')).toBeUndefined();
    expect(normalizePrintedDigits('4R')).toBeUndefined();
    expect(normalizePrintedDigits(null)).toBeUndefined();
  });

  it('builds a volume-specific native JP2 member path with the zero-based leaf', () => {
    const doc = 'شرح مختصر القدوري ج 2';
    const url = new URL(nativePageUrl('1_20240526_20240526_1353', doc, `${doc}_jp2.zip`, 490));
    expect(url.hostname).toBe('archive.org');
    expect(url.pathname.split('/').map(decodeURIComponent)).toEqual([
      '',
      'download',
      '1_20240526_20240526_1353',
      `${doc}_jp2.zip`,
      `${doc}_jp2/${doc}_0490.jp2`,
    ]);
    expect(url.search).toBe('');
    expect(() => nativePageUrl('book', 'vol', 'other_jp2.zip', 490)).toThrow();
    expect(() => nativePageUrl('book', '../vol', '../vol_jp2.zip', 490)).toThrow();
    expect(() => nativePageUrl('book', 'vol', 'vol_jp2.zip', -1)).toThrow();
  });

  it('accepts only a completed reading with digits and a physical location', () => {
    const response = (digits: unknown, finishReason = 'STOP', location = 'bottom center') => ({
      candidates: [
        {
          finishReason,
          content: {
            parts: [
              { thought: true, text: 'not output' },
              { text: JSON.stringify({ printed_digits: digits, location }) },
            ],
          },
        },
      ],
    });
    expect(parseVisionResponse(response('٤٩١'))).toEqual({ number: '491' });
    expect(parseVisionResponse(response(null))).toBeUndefined();
    expect(parseVisionResponse(response('491', 'MAX_TOKENS'))).toBeUndefined();
    expect(parseVisionResponse(response('491', 'STOP', ''))).toBeUndefined();
    expect(parseVisionResponse({})).toBeUndefined();
  });

  it('provides OCR context as data to identify the exact repeated phrase', () => {
    const query = 'وطن السكنى';
    const prompt = buildVisionPrompt(query, 'ولا ينقضه {{{وطن السكنى}}}؛ لأنه أضعف منه');
    expect(prompt).toContain('return null if ambiguous');
    expect(prompt).toContain(
      JSON.stringify({ query, ocrContext: 'ولا ينقضه {{{وطن السكنى}}}؛ لأنه أضعف منه' }),
    );
  });

  it('keeps the visually transcribed passage independent of pagination', () => {
    const response = (value: object) => ({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(value) }] } }],
    });
    expect(
      parseVisionResponse(
        response({
          printed_digits: '٤٩١',
          location: 'bottom',
          visual_text: 'ولا ينقضه وطن السكنى',
        }),
      ),
    ).toEqual({
      number: '491',
      text: 'ولا ينقضه وطن السكنى',
    });
    expect(
      parseVisionResponse(response({ printed_digits: null, visual_text: 'نص مطابق' })),
    ).toEqual({ text: 'نص مطابق' });
    expect(
      parseVisionResponse(
        response({ printed_digits: '491', location: 'bottom', visual_text: null }),
      ),
    ).toEqual({ number: '491' });
    expect(
      parseVisionResponse(response({ printed_digits: null, visual_text: 'x'.repeat(1801) })),
    ).toBeUndefined();
  });

  it('classifies Gemini rejections without exposing raw error messages', () => {
    expect(
      classifyGeminiError({
        error: {
          status: 'FAILED_PRECONDITION',
          message: 'User location is not supported for the API use.',
        },
      }),
    ).toBe('unsupported_location');
    expect(
      classifyGeminiError({
        error: {
          status: 'INVALID_ARGUMENT',
          details: [{ reason: 'API_KEY_INVALID', metadata: { credential: 'secret' } }],
        },
      }),
    ).toBe('invalid_api_key');
    expect(
      classifyGeminiError({
        error: { status: 'INVALID_ARGUMENT', message: 'Invalid thinkingConfig' },
      }),
    ).toBe('invalid_thinking_configuration');
    expect(
      classifyGeminiError({
        error: { status: 'INVALID_ARGUMENT', message: 'sensitive arbitrary text' },
      }),
    ).toBe('invalid_argument');
    expect(
      classifyGeminiError({
        error: { status: 'FAILED_PRECONDITION', message: 'Billing is not enabled' },
      }),
    ).toBe('billing_required');
    expect(classifyGeminiError({ error: { message: 'arbitrary data' } })).toBe('unknown');
  });

  it('does not contact Gemini unless explicitly enabled', async () => {
    vi.stubEnv('IA_GEMINI_ENABLED', 'false');
    vi.stubEnv('GEMINI_API_KEY', 'test-only');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(
      readVisualPageNumber(
        'book',
        'vol',
        'vol_jp2.zip',
        '',
        1,
        new AbortController().signal,
        30000,
      ),
    ).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('retries a transient Gemini 503 only once and counts both requests', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const reserve = vi.fn().mockReturnValue(true);
    const report = vi.fn();
    const result = await fetchGeminiWithRetry('https://example.test', {}, reserve, report);
    expect(result.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledWith('gemini_retry', { status: 503 });
  });

  it('does not retry a rejected API key or exceed the request quota', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response('denied', { status: 403 }));
    vi.stubGlobal('fetch', fetch);
    const reserve = vi.fn().mockReturnValue(true);
    const report = vi.fn();
    const result = await fetchGeminiWithRetry('https://example.test', {}, reserve, report);
    expect(result.status).toBe(403);
    expect(fetch).toHaveBeenCalledTimes(1);

    fetch.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    reserve.mockReturnValueOnce(true).mockReturnValueOnce(false);
    await expect(fetchGeminiWithRetry('https://example.test', {}, reserve, report)).rejects.toThrow(
      'Vision request limit reached',
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('preserves the original result when there is insufficient time or a fetch error', async () => {
    vi.stubEnv('IA_GEMINI_ENABLED', 'true');
    vi.stubEnv('GEMINI_API_KEY', 'test-only');
    const fetch = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetch);
    const signal = new AbortController().signal;
    await expect(
      readVisualPageNumber('book', 'vol', 'vol_jp2.zip', '', 1, signal, 500),
    ).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    await expect(
      readVisualPageNumber('book', 'vol', 'vol_jp2.zip', '', 1, signal, 30000),
    ).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
