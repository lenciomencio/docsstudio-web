import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readFileSync } from 'node:fs';
import { AI_STORAGE_KEY, callAi, loadAiSettings } from '../src/ai/ai';
import { translatePdfLayout } from '../src/core/pdfTranslate';
import { aiTranslator } from '../src/utils/aiTranslator';

const store = new Map<string, string>();
let hosts: string[] = [];
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const chat = (content: string, more: object = {}) => json({ choices: [{ message: { content, ...more } }] });
/** An answer whose connection drops after the headers arrived. */
const cutOff = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('\n\n')); c.error(new TypeError('network error')); } }), { status: 200 });
function serve(deepseek: (n: number, body: any) => Response) {
  hosts = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const host = new URL(url).host; hosts.push(host);
    if (host !== 'api.deepseek.com') throw new TypeError('Unable to resolve host "' + host + '"');
    return deepseek(hosts.length, JSON.parse(String(init.body)));
  }));
}
beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  // Gemini is the general default and has a key: exactly the setup in which translation used to jump to Google
  store.set(AI_STORAGE_KEY, JSON.stringify({ provider: 'gemini', model: '', models: { deepseek: 'deepseek-flash' }, apiKeys: { gemini: 'g', groq: 'q', deepseek: 'd' } }));
});
afterEach(() => vi.unstubAllGlobals());
const make = () => aiTranslator({ provider: 'deepseek', settings: loadAiSettings(), target: 'Hrvatski' });

describe('PDF translation stays on the chosen provider', () => {
  const failures: [string, () => Response, RegExp][] = [
    ['402 balance', () => json({ error: { message: 'Insufficient Balance' } }, 402), /^DeepSeek: Insufficient Balance$/],
    ['429', () => json({ error: { message: 'Rate limit reached' } }, 429), /^DeepSeek: Rate limit reached$/],
    ['503', () => json({ error: { message: 'overloaded' } }, 503), /^DeepSeek: overloaded$/],
    ['network error', () => { throw new TypeError('Failed to fetch'); }, /^DeepSeek: Failed to fetch$/],
    ['empty content', () => chat(''), /^DeepSeek: Prazan odgovor/],
    ['reasoning only', () => chat('', { reasoning_content: 'hmm' }), /^DeepSeek: Model je vratio samo razmišljanje/],
    ['connection cut mid-answer', cutOff, /^DeepSeek: Veza je prekinuta/],
  ];
  it.each(failures)('%s: own error, no other host', async (_n, reply, msg) => {
    serve(reply);
    await expect(make()(['Hallo Welt'])).rejects.toThrow(msg);
    expect(hosts).toEqual(['api.deepseek.com']);
  });

  it('uses the saved DeepSeek model and returns the translations', async () => {
    let model = '';
    serve((_n, b) => { model = b.model; return chat('[[1]] Bok svijete\n[[2]] Stroj'); });
    expect(await make()(['Hallo Welt', 'Maschine'])).toEqual(['Bok svijete', 'Stroj']);
    expect(model).toBe('deepseek-flash');
  });

  it('a failure in a later batch of a real PDF stops there, without calling Gemini or Groq', async () => {
    const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica);
    for (let p = 0; p < 4; p++) { const page = d.addPage([595, 842]); for (let i = 0; i < 35; i++) page.drawText('Eintrag Nummer ' + (p * 35 + i), { x: 50, y: 800 - i * 22, size: 9, font: f }); }
    serve((n, b) => n < 3 ? chat([...String(b.messages[1].content).matchAll(/^\[\[(\d+)\]\]/gm)].map(m => '[[' + m[1] + ']] Unos').join('\n')) : cutOff());
    const font = (n: string) => new Uint8Array(readFileSync(new URL('../public/fonts/' + n, import.meta.url)));
    const progress: string[] = [];
    await expect(translatePdfLayout(await d.save(), { translate: make(), fonts: { regular: font('DejaVuSans.ttf'), bold: font('DejaVuSans-Bold.ttf') } as any, onProgress: (a, t) => progress.push(a + '/' + t) })).rejects.toThrow(/^DeepSeek: Veza je prekinuta/);
    expect(progress).toEqual(['0/140', '60/140', '120/140']);
    expect(hosts).toEqual(Array(3).fill('api.deepseek.com'));
  });

  it('ordinary AI chat still fails over (this is what put the Google error on screen)', async () => {
    serve(cutOff);
    await expect(callAi('deepseek', 'd', 'deepseek-flash', [{ role: 'user', content: 'x' }])).rejects.toThrow();
    expect(hosts.slice(0, 2)).toEqual(['api.deepseek.com', 'generativelanguage.googleapis.com']);
  });
});
