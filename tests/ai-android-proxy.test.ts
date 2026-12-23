import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { callAi, AI_PROVIDERS, AI_PROVIDER_ORDER, AI_FAILOVER_ORDER, AI_STORAGE_KEY } from '../src/ai/ai';

const okChoice = (text: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });

const msgs = [{ role: 'user' as const, content: 'Zdravo' }];

describe('Android native AI CORS proxy & provider ordering', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('places free no-card providers first and keeps groq default model openai/gpt-oss-20b', () => {
    expect(AI_PROVIDER_ORDER).toEqual([
      'gemini', 'groq', 'openrouter', 'github', 'sambanova',
      'mistral', 'cerebras', 'deepseek', 'xai', 'local',
    ]);
    expect(AI_FAILOVER_ORDER).toEqual([
      'gemini', 'groq', 'openrouter', 'github', 'sambanova',
      'mistral', 'cerebras', 'deepseek', 'xai',
    ]);
    expect(AI_PROVIDERS.groq.defaultModel).toBe('openai/gpt-oss-20b');
  });

  it('routes GitHub Models and SambaNova through Android native proxy when available', async () => {
    const proxyUrl = 'http://127.0.0.1:43210/ai-proxy';
    vi.stubGlobal('window', { DocsAndroid: { getAiProxyUrl: () => proxyUrl } });

    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      seen.push({ url, headers: (init.headers || {}) as Record<string, string>, body: String(init.body) });
      return okChoice('Radi kroz Android proxy!');
    }));

    const gh = await callAi('github', 'github_pat_abc', '', msgs, undefined, { noFailover: true });
    expect(gh).toBe('Radi kroz Android proxy!');
    expect(seen[0].url).toBe(proxyUrl);
    expect(seen[0].headers['X-Target-Url']).toBe('https://models.github.ai/inference/chat/completions');
    expect(seen[0].headers['Authorization']).toBe('Bearer github_pat_abc');

    const sn = await callAi('sambanova', 'sn_key_123', '', msgs, undefined, { noFailover: true });
    expect(sn).toBe('Radi kroz Android proxy!');
    expect(seen[1].url).toBe(proxyUrl);
    expect(seen[1].headers['X-Target-Url']).toBe('https://api.sambanova.ai/v1/chat/completions');
    expect(seen[1].headers['Authorization']).toBe('Bearer sn_key_123');
  });

  it('falls back to Android proxy when another cloud provider hits Failed to fetch', async () => {
    const proxyUrl = 'http://127.0.0.1:43211/ai-proxy';
    vi.stubGlobal('window', { DocsAndroid: { getAiProxyUrl: () => proxyUrl } });

    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      if (url.startsWith('https://')) throw new TypeError('Failed to fetch');
      expect((init.headers as Record<string, string>)['X-Target-Url']).toBe('https://api.groq.com/openai/v1/chat/completions');
      return okChoice('Fallback OK');
    }));

    const r = await callAi('groq', 'gsk_test', '', msgs, undefined, { noFailover: true });
    expect(r).toBe('Fallback OK');
    expect(urls).toEqual(['https://api.groq.com/openai/v1/chat/completions', proxyUrl]);
  });

  it('shows clear Serbian CORS error in web browser when GitHub Models or SambaNova fails to fetch', async () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));

    await expect(callAi('github', 'github_pat_abc', '', msgs, undefined, { noFailover: true }))
      .rejects.toThrow(/GitHub Models blokira direktne zahtjeve iz web browsera \(CORS\)\. Koristi ga u DocsStudio Android aplikaciji\./);

    await expect(callAi('sambanova', 'sn_key', '', msgs, undefined, { noFailover: true }))
      .rejects.toThrow(/SambaNova blokira direktne zahtjeve iz web browsera \(CORS\)\. Koristi ga u DocsStudio Android aplikaciji\./);
  });

  it('fails over in browser from CORS-blocked GitHub Models to another saved key', async () => {
    vi.stubGlobal('window', {});
    store.set(AI_STORAGE_KEY, JSON.stringify({ provider: 'github', model: '', apiKeys: { github: 'gh', groq: 'gq' } }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('models.github.ai')) throw new TypeError('Failed to fetch');
      return okChoice('Groq preuzeo');
    }));

    const r = await callAi('github', 'gh', '', msgs);
    expect(r).toBe('Groq preuzeo');
  });
});
