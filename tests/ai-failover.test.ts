import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { callAi, AI_PROVIDERS, AI_STORAGE_KEY, AI_FAILOVER_ORDER, buildAiRequest } from '../src/ai/ai';
const ok = (provider: string, text: string) => new Response(JSON.stringify(provider === 'gemini' ? { candidates: [{ content: { parts: [{ text }] } }] } : { choices: [{ message: { content: text } }] }), { status: 200 });
const err = (status: number, msg = 'err') => new Response(JSON.stringify({ error: { message: msg } }), { status });
const store = new Map<string, string>();
function setSettings(s: object) { store.set(AI_STORAGE_KEY, JSON.stringify(s)); }
const hostOf = (u: string) => u.includes('mistral.ai') ? 'mistral' : u.includes('cerebras') ? 'cerebras' : u.includes('models.github.ai') ? 'github' : u.includes('sambanova') ? 'sambanova' : u.includes('googleapis') ? 'gemini' : u.includes('groq') ? 'groq' : u.includes('openrouter') ? 'openrouter' : u.includes('deepseek') ? 'deepseek' : u.includes('x.ai') ? 'xai' : 'local';
let calls: { p: string; model?: string; hasImg: boolean }[] = [];
function mockFetch(plan: Record<string, () => Response | Promise<Response>>) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const p = hostOf(url); const b = String(init.body);
    calls.push({ p, model: p === 'gemini' ? url.split('/models/')[1].split(':')[0] : JSON.parse(b).model, hasImg: b.includes('image') });
    return plan[p]();
  }));
}
beforeEach(() => { store.clear(); vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }); });
afterEach(() => vi.unstubAllGlobals());
const msgs = [{ role: 'user' as const, content: 'hi' }];
describe('AI provider failover', () => {
  it('429 -> next saved provider with its own defaultModel + onFailover', async () => {
    setSettings({ provider: 'gemini', model: 'gemini-x', apiKeys: { gemini: 'g', openrouter: 'o' } });
    mockFetch({ gemini: () => err(429, 'quota'), openrouter: () => ok('openrouter', 'ZDRAVO') });
    const fo = vi.fn();
    const r = await callAi('gemini', 'g', 'gemini-x', msgs, undefined, { onFailover: fo, imageJpg: 'AAAA' });
    expect(r).toBe('ZDRAVO');
    expect(calls.map(c => c.p)).toEqual(['gemini', 'openrouter']);
    expect(calls[1].model).toBe(AI_PROVIDERS.openrouter.defaultModel);
    expect(calls[1].hasImg).toBe(false);
    expect(fo).toHaveBeenCalledWith('gemini', 'openrouter', 'quota');
  });
  it('402 -> fails over cleanly', async () => {
    setSettings({ provider: 'deepseek', model: 'deepseek-chat', apiKeys: { deepseek: 'd', groq: 'q' } });
    mockFetch({ deepseek: () => err(402, 'Insufficient Balance'), groq: () => ok('groq', 'OK') });
    expect(await callAi('deepseek', 'd', 'deepseek-chat', msgs)).toBe('OK');
    expect(calls[1]).toMatchObject({ p: 'groq', model: AI_PROVIDERS.groq.defaultModel });
  });
  it('local never fails over to cloud', async () => {
    setSettings({ provider: 'local', model: '', apiKeys: { gemini: 'g', groq: 'q' } });
    mockFetch({ local: () => err(503), gemini: () => ok('gemini', 'X'), groq: () => ok('groq', 'X') });
    await expect(callAi('local', '', '', msgs)).rejects.toThrow();
    expect(calls.every(c => c.p === 'local')).toBe(true);
  });
  it('all providers fail -> descriptive error', async () => {
    setSettings({ provider: 'gemini', model: '', apiKeys: { gemini: 'g', groq: 'q', xai: 'x' } });
    mockFetch({ gemini: () => err(429, 'quota'), groq: () => err(503, 'down'), xai: () => err(402, 'credit') });
    await expect(callAi('gemini', 'g', '', msgs)).rejects.toThrow(/Gemini.*Groq.*quota|Svi sačuvani/);
    expect(calls.map(c => c.p)).toEqual(['gemini', 'groq', 'xai']);
  });
  it('no failover on 400', async () => {
    setSettings({ provider: 'gemini', model: '', apiKeys: { gemini: 'g', groq: 'q' } });
    mockFetch({ gemini: () => err(400, 'bad'), groq: () => ok('groq', 'X') });
    await expect(callAi('gemini', 'g', '', msgs)).rejects.toThrow('bad');
    expect(calls.length).toBe(1);
  });
  it('no failover on AbortError', async () => {
    setSettings({ provider: 'gemini', model: '', apiKeys: { gemini: 'g', groq: 'q' } });
    mockFetch({ gemini: () => { throw new DOMException('aborted', 'AbortError'); }, groq: () => ok('groq', 'X') });
    await expect(callAi('gemini', 'g', '', msgs)).rejects.toThrow('aborted');
    expect(calls.length).toBe(1);
  });
  it('new free providers: registered, endpoints, order', async () => {
    const ep = { mistral: 'https://api.mistral.ai/v1/chat/completions', cerebras: 'https://api.cerebras.ai/v1/chat/completions', github: 'https://models.github.ai/inference/chat/completions', sambanova: 'https://api.sambanova.ai/v1/chat/completions' } as const;
    for (const [p, url] of Object.entries(ep)) {
      const r = buildAiRequest(p as keyof typeof ep, 'k', '', msgs);
      expect(r.url).toBe(url);
      expect(JSON.parse(r.init.body as string).model).toBe(AI_PROVIDERS[p as keyof typeof ep].defaultModel);
    }
    expect(AI_FAILOVER_ORDER).toEqual(['gemini', 'groq', 'mistral', 'cerebras', 'openrouter', 'github', 'sambanova', 'deepseek', 'xai']);
    setSettings({ provider: 'groq', model: '', apiKeys: { groq: 'q', mistral: 'm', cerebras: 'c', github: 'h', sambanova: 's', deepseek: 'd' } });
    mockFetch({ groq: () => err(429), mistral: () => err(429), cerebras: () => err(503), github: () => err(402, 'credit'), sambanova: () => ok('sambanova', 'SN'), deepseek: () => ok('deepseek', 'X') });
    expect(await callAi('groq', 'q', '', msgs)).toBe('SN');
    expect(calls.map(c => c.p + ':' + c.model)).toEqual(['groq:llama-3.3-70b-versatile', 'mistral:mistral-small-latest', 'cerebras:llama-3.3-70b', 'github:openai/gpt-4.1-mini', 'sambanova:Meta-Llama-3.3-70B-Instruct']);
  });
});
