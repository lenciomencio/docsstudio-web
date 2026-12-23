import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { callAi, loadAiSettings, AI_PROVIDERS, AI_STORAGE_KEY, AI_REQUEST_TIMEOUT_MS } from '../src/ai/ai';

const okChoice = (text: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
const msgs = [{ role: 'user' as const, content: 'Zdravo' }];

describe('Android native aiFetch for SambaNova (7.2.8)', () => {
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

  it('uses gpt-oss-120b by default and migrates the retired SambaNova default', () => {
    expect(AI_PROVIDERS.sambanova.defaultModel).toBe('gpt-oss-120b');
    store.set(AI_STORAGE_KEY, JSON.stringify({ provider: 'sambanova', model: 'Meta-Llama-3.3-70B-Instruct', models: { sambanova: 'Meta-Llama-3.3-70B-Instruct' }, apiKeys: { sambanova: 's' } }));
    const s = loadAiSettings();
    expect(s.model).toBe('gpt-oss-120b');
    expect(s.models?.sambanova).toBeUndefined();
    store.set(AI_STORAGE_KEY, JSON.stringify({ provider: 'sambanova', models: { sambanova: 'gemma-4-31B-it' }, apiKeys: { sambanova: 's' } }));
    expect(loadAiSettings().model).toBe('gemma-4-31B-it');
  });

  it('sends SambaNova through DocsAndroid.aiFetch instead of fetch to /ai-proxy', async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const aiFetch = vi.fn((url: string, headersJson: string, body: string) => {
      calls.push({ url, headers: JSON.parse(headersJson), body });
      return JSON.stringify({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: 'OK native' } }] }) });
    });
    vi.stubGlobal('window', { DocsAndroid: { aiFetch, getAiProxyUrl: () => 'http://127.0.0.1:43210/ai-proxy' } });
    const fetchMock = vi.fn(async () => { throw new Error('Software caused connection abort'); });
    vi.stubGlobal('fetch', fetchMock);

    const r = await callAi('sambanova', 'sn_key', 'gpt-oss-120b', msgs, undefined, { noFailover: true });
    expect(r).toBe('OK native');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls[0].url).toBe('https://api.sambanova.ai/v1/chat/completions');
    expect(calls[0].headers.Authorization).toBe('Bearer sn_key');
    expect(JSON.parse(calls[0].body).model).toBe('gpt-oss-120b');
  });

  it('surfaces native HTTP errors and native error text', async () => {
    vi.stubGlobal('window', { DocsAndroid: { aiFetch: () => JSON.stringify({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Invalid API key' } }) }) } });
    await expect(callAi('sambanova', 'bad', '', msgs, undefined, { noFailover: true })).rejects.toThrow('Invalid API key');

    vi.stubGlobal('window', { DocsAndroid: { aiFetch: () => JSON.stringify({ error: 'UnknownHostException: Unable to resolve host api.sambanova.ai' }) } });
    await expect(callAi('sambanova', 'k', '', msgs, undefined, { noFailover: true }))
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
