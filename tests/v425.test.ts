import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AI_PROVIDERS, AI_PROVIDER_ORDER, AI_STORAGE_KEY, callAi, configuredProviders, loadAiSettings, modelFor, saveAiSettings, selectProvider, setProviderModel, type AiSettings } from '../src/ai/ai';
import { formatPages, groupBlocks, parseCustomRange, parsePageRange } from '../src/core/pdfTranslate';
import { recordTranslated, translateProgress } from '../src/core/translateProgress';
import { analyzeLetter, findLetterDeadline, parseAiLetter } from '../src/utils/letterAssist';
import { addCalendarEntry, dueItems, groupOf, inboxKpis, loadCalendar, missingRows, monthGrid } from '../src/utils/inboxModel';
import type { InboxRecord } from '../src/utils/smartInbox';
import { DICTS725 } from '../src/i18n725';
import { buildLaunchFile } from '../src/core/filedetect';

const store = new Map<string, string>();
const mem = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
beforeEach(() => { store.clear(); vi.stubGlobal('localStorage', mem); });
afterEach(() => vi.unstubAllGlobals());
const NOW = new Date(2026, 11, 23, 12);

describe('AI providers', () => {
  it('free tier first, paid next, local last; Groq default model', () => {
    expect(AI_PROVIDER_ORDER).toEqual(['gemini', 'groq', 'openrouter', 'mistral', 'cerebras', 'github', 'sambanova', 'deepseek', 'xai', 'local']);
    expect(new Set(AI_PROVIDER_ORDER)).toEqual(new Set(Object.keys(AI_PROVIDERS)));
    expect(AI_PROVIDERS.groq.defaultModel).toBe('openai/gpt-oss-20b');
  });
  it('every provider keeps its own model through switching, saving and loading', () => {
    let s = loadAiSettings(mem);
    s = setProviderModel(selectProvider(s, 'mistral'), 'mistral', 'mistral-mine');
    s = setProviderModel(selectProvider(s, 'openrouter'), 'openrouter', 'router-mine');
    saveAiSettings(s, mem);
    s = loadAiSettings(mem);
    expect(s.model).toBe('router-mine');
    expect(modelFor(s, 'mistral')).toBe('mistral-mine');
    expect(modelFor(s, 'groq')).toBe('openai/gpt-oss-20b');
    s = selectProvider(s, 'mistral');
    expect(s.model).toBe('mistral-mine');
    expect(modelFor(s, 'openrouter')).toBe('router-mine');
  });
  it('the old single saved model belongs to its provider only; a retired one is replaced', () => {
    store.set(AI_STORAGE_KEY, JSON.stringify({ provider: 'mistral', model: 'old-mistral', apiKeys: { mistral: 'm', groq: 'q' } }));
    expect(modelFor(loadAiSettings(mem), 'mistral')).toBe('old-mistral');
    expect(modelFor(loadAiSettings(mem), 'groq')).toBe('openai/gpt-oss-20b');
    store.set(AI_STORAGE_KEY, JSON.stringify({ provider: 'groq', model: 'llama-3.3-70b-versatile', apiKeys: { groq: 'q' } }));
    expect(loadAiSettings(mem).model).toBe('openai/gpt-oss-20b');
  });
  it('lists every configured provider in display order', () => {
    const s = { ...loadAiSettings(mem), apiKeys: { xai: 'x', gemini: 'g', groq: ' ', mistral: 'm' } } as AiSettings;
    expect(configuredProviders({ ...s, localUrl: '' }).filter(p => p !== 'local')).toEqual(['gemini', 'mistral', 'xai']);
  });
});

describe('failover on empty and retired models', () => {
  const chat = (text: string) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
  const fail = (status: number, message: string) => new Response(JSON.stringify({ error: { message } }), { status });
  const run = async (first: () => Response, provider: 'groq' | 'local' = 'groq') => {
    const seen: string[] = [];
    store.set(AI_STORAGE_KEY, JSON.stringify({ provider, model: '', models: { mistral: 'mistral-mine' }, apiKeys: { groq: 'q', mistral: 'm' } }));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      seen.push(new URL(url).hostname + ' ' + JSON.parse(String(init.body)).model);
      return url.includes('mistral.ai') ? chat('ODGOVOR') : first();
    }));
    const r = await callAi(provider, 'q', 'some-model', [{ role: 'user', content: 'x' }]).catch(e => 'ERR ' + e.message);
    return { r, seen };
  };
  it.each([
    ['empty answer', () => chat('')], ['404', () => fail(404, 'not found')], ['410', () => fail(410, 'gone')],
    ['decommissioned model', () => fail(400, 'The model has been decommissioned')], ['error inside 200', () => new Response(JSON.stringify({ error: { message: 'overloaded', code: 503 } }), { status: 200 })],
  ])('%s -> next provider with its own saved model', async (_n, first) => {
    const { r, seen } = await run(first);
    expect(r).toBe('ODGOVOR');
    expect(seen[1]).toBe('api.mistral.ai mistral-mine');
  });
  it.each([['empty', () => chat('')], ['404', () => fail(404, 'no model')]])('local stays local on %s', async (_n, first) => {
    const { r, seen } = await run(first, 'local');
    expect(r).toMatch(/^ERR/);
    expect(seen.every(x => !x.includes('mistral.ai'))).toBe(true);
  });
});

describe('translation page range', () => {
  it('empty or invalid never means all pages', () => {
    for (const bad of ['', '   ', 'abc', '0', '20-10', '600', '5-x', '1,,x']) expect(parseCustomRange(bad, 507), bad).toBeNull();
    expect(parsePageRange('', 507)).toEqual([]);
  });
  it('accepts the usual ways to write a range and clamps the end', () => {
    expect(parseCustomRange('15-24', 507)).toHaveLength(10);
    expect(parseCustomRange('15 – 17', 507)).toEqual([15, 16, 17]);
    expect(parseCustomRange('1, 3, 5-6', 507)).toEqual([1, 3, 5, 6]);
    expect(parseCustomRange('505-900', 507)).toEqual([505, 506, 507]);
    expect(formatPages([15, 16, 17, 20])).toMatch(/^15–17, ?20$/);
  });
  it('joins fragmented runs of one line and keeps separate columns apart', () => {
    const at = (str: string, x: number, width: number) => ({ str, width, transform: [10, 0, 0, 10, x, 700] });
    expect(groupBlocks([at('Der Betrag', 50, 50), at('ist zu', 104, 28), at('zahlen.', 136, 34)], 0).map(b => b.text)).toEqual(['Der Betrag ist zu zahlen.']);
    expect(groupBlocks([at('Links.', 50, 30), at('Rechts', 330, 34)], 0)).toHaveLength(2);
  });
  it('remembers the last page and offers the next 10 per document', () => {
    recordTranslated('Knjiga.pdf', 507, 'sr', Array.from({ length: 17 }, (_, i) => i + 1), mem);
    expect(translateProgress('Knjiga.pdf', 507, 'sr', mem)).toMatchObject({ last: 17, next: { from: 18, to: 27 } });
    expect(translateProgress('Druga.pdf', 507, 'sr', mem)).toBeNull();
    expect(translateProgress('Knjiga.pdf', 300, 'sr', mem)).toBeNull();
    recordTranslated('Kratko.pdf', 20, 'sr', Array.from({ length: 15 }, (_, i) => i + 1), mem);
    expect(translateProgress('Kratko.pdf', 20, 'sr', mem)!.next).toEqual({ from: 16, to: 20 });
    recordTranslated('Kratko.pdf', 20, 'sr', [16, 17, 18, 19, 20], mem);
    expect(translateProgress('Kratko.pdf', 20, 'sr', mem)!.next).toBeNull();
  });
});

const FINANZAMT = 'Finanzamt Stuttgart II\nStuttgart, 14.12.2026\nSteuernummer: 95/123/45678\nBescheid für 2025 über Einkommensteuer\nEs ergibt sich eine Nachzahlung von 312,40 EUR.\nBitte zahlen Sie den Betrag bis zum 28.12.2026.\nGegen diesen Bescheid ist der Einspruch innerhalb eines Monats zulässig.';
const DAK = 'DAK-Gesundheit\nStuttgart, 10.12.2026\nbitte senden Sie uns eine Kopie des Personalausweises und eine Immatrikulationsbescheinigung bis zum 15.01.2027 zu.';

describe('Behörden Assistent (offline)', () => {
  it('answers the four questions for a tax assessment', () => {
    const r = analyzeLetter('Bescheid', FINANZAMT, NOW);
    expect(r.sender.name).toMatch(/Finanzamt/);
    expect(r.letterKind).toBe('Bescheid');
    expect(r.amountEur).toBe(312.4);
    expect(r.deadline).toMatchObject({ iso: '2026-12-28', daysLeft: 5 });
    expect(r.until).toContain('28.12.2026');
    expect(r.todo.join(' ')).toMatch(/uplati[\s\S]*Einspruch/);
    expect(r.todo.filter(x => /Einspruch/.test(x))).toHaveLength(1);
    expect(r.docs).toEqual([]);
  });
  it('lists the requested documents of a health insurance letter', () => {
    const r = analyzeLetter('DAK', DAK, NOW);
    expect(r.sender.kind).toBe('krankenkasse');
    expect(r.deadline?.iso).toBe('2027-01-15');
    expect(r.docs.length).toBe(2);
    expect(r.todo[0]).toContain('15.01.2027');
  });
  it('the date of the letter is not a deadline, and an empty scan says so', () => {
    expect(findLetterDeadline('Finanzamt\nStuttgart, 14.12.2026\nVielen Dank für Ihre Nachricht.', NOW)).toBeNull();
    const r = analyzeLetter('scan', '', NOW);
    expect(r.readable).toBe(false);
    expect(r.todo.join(' ')).toMatch(/OCR/);
  });
  it('reads the AI answer, also inside a code block, and rejects junk', () => {
    const fence = String.fromCharCode(96).repeat(3);
    const j = JSON.stringify({ sta_je_ovo: 'Račun', sta_uraditi: ['Plati'], do_kada: 'Do 02.01.2027', rok_iso: '2027-01-02', dokumenti: [] });
    expect(parseAiLetter(fence + 'json\n' + j + '\n' + fence)).toMatchObject({ what: 'Račun', todo: ['Plati'] });
    expect(parseAiLetter('Žao mi je, ne mogu.')).toBeNull();
  });
});

describe('Smart Inbox model', () => {
  const rec = (docId: string, x: Partial<InboxRecord>): InboxRecord => ({ docId, title: docId, category: 'Ostalo', status: 'novo', updatedAt: NOW.getTime(), ...x } as InboxRecord);
  it('counts new, due in 7 days, done this month and total', () => {
    const recs = [rec('a', {}), rec('b', { status: 'akcija', deadlineISO: '2026-12-28' }), rec('c', { status: 'placeno', deadlineISO: '2026-12-24', completedAt: NOW.getTime() }), rec('d', { status: 'akcija', deadlineISO: '2027-02-01' })];
    expect(inboxKpis(recs, [], 4, NOW)).toMatchObject({ fresh: 1, due7: 1, doneMonth: 1, total: 4 });
  });
  it('sorts deadlines by urgency and does not list a saved deadline twice', () => {
    const recs = [rec('spat', { status: 'akcija', deadlineISO: '2027-02-01' }), rec('bald', { status: 'akcija', deadlineISO: '2026-12-28' })];
    addCalendarEntry({ title: 'bald', dateISO: '2026-12-28', docId: 'bald' }, mem);
    addCalendarEntry({ title: 'Zubar', dateISO: '2027-01-05' }, mem);
    addCalendarEntry({ title: 'Zubar', dateISO: '2027-01-05' }, mem);
    expect(loadCalendar(mem)).toHaveLength(2);
    expect(dueItems(recs, loadCalendar(mem), NOW).map(d => [d.title, d.days])).toEqual([['bald', 5], ['Zubar', 13], ['spat', 40]]);
  });
  it('a category chosen by hand wins; done attachments leave the list', () => {
    expect(groupOf(rec('a', { group: 'ugovori' }))).toBe('ugovori');
    const r = rec('a', { status: 'akcija', missing: [{ id: '1', label: 'Pasoš', done: false }, { id: '2', label: 'Ugovor', done: true }] });
    expect(missingRows([r]).map(x => x.item.label)).toEqual(['Pasoš']);
  });
  it('month grid starts on Monday', () => {
    const g = monthGrid(2026, 11);
    expect(g[0]).toEqual([null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
    expect(g.flat().filter(Boolean)).toHaveLength(31);
  });
});

describe('texts and Android launch', () => {
  it('every language has every new text with the same placeholders', () => {
    const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    for (const [lang, d] of Object.entries(DICTS725)) for (const [k, v] of Object.entries(DICTS725.sr)) {
      const got = (d as Record<string, string>)[k];
      expect(got?.trim(), lang + ':' + k).toBeTruthy();
      expect(vars(got), lang + ':' + k).toBe(vars(v));
    }
  });
  it('Office files opened from Android keep their real extension', () => {
    const b = new Uint8Array([0x50, 0x4b, 3, 4]);
    expect(buildLaunchFile(b, { name: 'Plan', ext: 'pptx' }).name).toBe('Plan.pptx');
    expect(buildLaunchFile(b, { name: 'Plan', ext: '.xlsx' }).name).toBe('Plan.xlsx');
  });
});
