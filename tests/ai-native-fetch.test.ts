import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { callAi, AI_REQUEST_TIMEOUT_MS } from '../src/ai/ai';

const msgs = [{ role: 'user' as const, content: 'Zdravo' }];

describe('Android native aiFetch fallback (7.2.8+)', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('uses direct fetch first and falls back to DocsAndroid.aiFetch on a network error', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const aiFetch = vi.fn((url: string, headersJson: string) => {
      calls.push({ url, headers: JSON.parse(headersJson) });
      return JSON.stringify({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: 'OK native' } }] }) });
    });
    vi.stubGlobal('window', { DocsAndroid: { aiFetch, getAiProxyUrl: () => 'http://127.0.0.1:43210/ai-proxy' } });
    const fetchMock = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    vi.stubGlobal('fetch', fetchMock);
    const r = await callAi('groq', 'gsk_key', '', msgs, undefined, { noFailover: true });
    expect(r).toBe('OK native');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls[0].url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(calls[0].headers.Authorization).toBe('Bearer gsk_key');
  });

  it('surfaces native error text', async () => {
    vi.stubGlobal('window', { DocsAndroid: { aiFetch: () => JSON.stringify({ error: 'UnknownHostException: Unable to resolve host api.groq.com' }) } });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(callAi('groq', 'k', '', msgs, undefined, { noFailover: true }))
      .rejects.toThrow(/Android AI veza nije uspjela: UnknownHostException: Unable to resolve host/);
  });

  it('stops waiting after 60 s with a Serbian timeout message', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', {});
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    })));
    const p = callAi('groq', 'gsk', '', msgs, undefined, { noFailover: true });
    const assertion = expect(p).rejects.toThrow(/nije odgovorio u roku od 60 sekundi/);
    await vi.advanceTimersByTimeAsync(AI_REQUEST_TIMEOUT_MS + 10);
    await assertion;
  });
});
