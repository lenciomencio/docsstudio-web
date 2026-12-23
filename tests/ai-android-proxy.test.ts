import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { callAi, loadAiSettings, AI_PROVIDERS, AI_PROVIDER_ORDER, AI_FAILOVER_ORDER, AI_STORAGE_KEY } from '../src/ai/ai';

const okChoice = (text: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
const msgs = [{ role: 'user' as const, content: 'Zdravo' }];

describe('Android AI proxy fallback & provider ordering', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lists the remaining providers in order without retired github/sambanova', () => {
    expect(AI_PROVIDER_ORDER).toEqual(['gemini', 'groq', 'openrouter', 'mistral', 'cerebras', 'deepseek', 'xai', 'local']);
    expect(AI_FAILOVER_ORDER).toEqual(['gemini', 'groq', 'openrouter', 'mistral', 'cerebras', 'deepseek', 'xai']);
    expect('github' in AI_PROVIDERS).toBe(false);
    expect('sambanova' in AI_PROVIDERS).toBe(false);
    expect(AI_PROVIDERS.groq.defaultModel).toBe('openai/gpt-oss-20b');
  });

  it('gracefully migrates saved localStorage settings that still have retired provider github', () => {
    store.set(AI_STORAGE_KEY, JSON.stringify({ provider: 'github', model: 'openai/gpt-4.1-mini', models: { github: 'openai/gpt-4.1-mini' }, apiKeys: { github: 'github_pat_old', groq: 'gsk_live' } }));
    const migrated = loadAiSettings();
    expect(migrated.provider).toBe('groq');
    expect((migrated.apiKeys as Record<string, string>).github).toBeUndefined();
  });

  it('gracefully migrates saved localStorage settings that still have removed provider sambanova', () => {
    store.set(AI_STORAGE_KEY, JSON.stringify({
      provider: 'sambanova', model: 'gpt-oss-120b',
      models: { sambanova: 'gpt-oss-120b', openrouter: 'openrouter/free' },
      apiKeys: { sambanova: 'sn_old', openrouter: 'or_live' },
    }));
    const migrated = loadAiSettings();
    expect(migrated.provider).toBe('openrouter');
    expect(migrated.model).toBe(AI_PROVIDERS.openrouter.defaultModel);
    expect((migrated.apiKeys as Record<string, string>).sambanova).toBeUndefined();
    expect(migrated.apiKeys.openrouter).toBe('or_live');
    expect((migrated.models as Record<string, string>).sambanova).toBeUndefined();

    store.set(AI_STORAGE_KEY, JSON.stringify({ provider: 'sambanova', model: 'gpt-oss-120b', apiKeys: { sambanova: 'sn_only' } }));
    const fallback = loadAiSettings();
    expect(fallback.provider).toBe('gemini');
    expect(fallback.model).toBe(AI_PROVIDERS.gemini.defaultModel);
    expect(Object.keys(fallback.apiKeys)).toEqual([]);

    store.set(AI_STORAGE_KEY, JSON.stringify({ provider: 'groq', models: {}, apiKeys: { groq: 'g', sambanova: 'sn' } }));
    const keep = loadAiSettings();
    expect(keep.provider).toBe('groq');
    expect((keep.apiKeys as Record<string, string>).sambanova).toBeUndefined();
  });

  it('falls back to the Android localhost proxy when a cloud provider hits Failed to fetch (older APK without aiFetch)', async () => {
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
});
