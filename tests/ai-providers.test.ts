import { describe, it, expect } from 'vitest';
import { AI_PROVIDERS, buildAiRequest, loadAiSettings, saveAiSettings, aiReady, modelSeesImages } from '../src/ai/ai';
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
describe('OpenRouter & DeepSeek providers', () => {
  it('are registered', () => {
    expect(AI_PROVIDERS.openrouter).toMatchObject({ id: 'openrouter', badge: 'OpenRouter', defaultModel: 'openrouter/free', keyPlaceholder: 'sk-or-v1-...', helpUrl: 'https://openrouter.ai/keys' });
    expect(AI_PROVIDERS.deepseek).toMatchObject({ id: 'deepseek', name: 'DeepSeek API', defaultModel: 'deepseek-chat', helpUrl: 'https://platform.deepseek.com/api_keys' });
  });
  it('settings round-trip and readiness', () => {
    for (const p of ['openrouter', 'deepseek'] as const) {
      const st = mem();
      const s = loadAiSettings(st); s.provider = p; expect(aiReady(s)).toBe(false);
      s.apiKeys[p] = 'k-test'; saveAiSettings(s, st);
      const l = loadAiSettings(st); expect(l.provider).toBe(p); expect(l.apiKeys[p]).toBe('k-test'); expect(aiReady(l)).toBe(true);
    }
  });
  it('builds OpenRouter request', () => {
    const r = buildAiRequest('openrouter', 'k1', '', [{ role: 'user', content: 'hi' }]);
    expect(r.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const h = r.init.headers as Record<string, string>;
    expect(h.Authorization).toBe('Bearer k1');
    expect(h['HTTP-Referer']).toBe('https://lenciomencio.github.io/docsstudio-web/');
    expect(h['X-Title']).toBe('DocsStudio');
    expect(JSON.parse(r.init.body as string).model).toBe('openrouter/free');
  });
  it('builds DeepSeek request', () => {
    const r = buildAiRequest('deepseek', 'k2', '', [{ role: 'user', content: 'hi' }]);
    expect(r.url).toBe('https://api.deepseek.com/chat/completions');
    const h = r.init.headers as Record<string, string>;
    expect(h.Authorization).toBe('Bearer k2'); expect(h['X-Title']).toBeUndefined();
    expect(JSON.parse(r.init.body as string).model).toBe('deepseek-chat');
  });
  it('vision detection', () => {
    expect(modelSeesImages('deepseek', 'deepseek-chat')).toBe(false);
    expect(modelSeesImages('openrouter', 'openrouter/free')).toBe(false);
    expect(modelSeesImages('openrouter', 'google/gemini-2.5-flash')).toBe(true);
  });
});
