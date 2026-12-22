import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  AI_STORAGE_KEY, buildAiRequest, parseAiResponse,
  loadAiSettings, saveAiSettings, clearAiKey, extractSafeContext,
} from '../src/ai/ai';
import { TEMPLATES } from '../src/core/templates';
import { mergePdfs, splitPdf, parsePageRange } from '../src/core/batchpdf';
import { applyScanFilterPixels } from '../src/core/scanner';
import { Engine } from '../src/core/formula';
import { computeAutoFitWidths } from '../src/editors/xlsx';

describe('Phase 2: AI Assistant (BYOK local-only storage & providers)', () => {
  it('stores API keys strictly in localStorage and supports clearing them', () => {
    const map = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };
    saveAiSettings({ provider: 'groq', model: 'llama-3.3-70b-versatile', apiKeys: { groq: 'gsk_test_123' } }, fakeStorage);
    expect(map.has(AI_STORAGE_KEY)).toBe(true);
    const loaded = loadAiSettings(fakeStorage);
    expect(loaded.provider).toBe('groq');
    expect(loaded.apiKeys.groq).toBe('gsk_test_123');
    const afterClear = clearAiKey('groq', fakeStorage);
    expect(afterClear.apiKeys.groq).toBeUndefined();
  });

  it('formats requests and parses responses for Gemini, Groq, and Grok/xAI', () => {
    const gem = buildAiRequest('gemini', 'AIzaTest', 'gemini-3.5-flash-lite', [{ role: 'user', content: 'Sažmi' }], 'Tekst dokumenta');
    expect(gem.url).toContain('generativelanguage.googleapis.com');
    expect(gem.url).toContain('gemini-3.5-flash-lite');
    expect(parseAiResponse('gemini', { candidates: [{ content: { parts: [{ text: 'Sažetak OK' }] } }] })).toBe('Sažetak OK');

    const groq = buildAiRequest('groq', 'gsk_test', 'llama-3.3-70b-versatile', [{ role: 'user', content: 'Prevedi' }]);
    expect(groq.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect((groq.init.headers as Record<string, string>).Authorization).toBe('Bearer gsk_test');
    expect(parseAiResponse('groq', { choices: [{ message: { content: 'Prevod OK' } }] })).toBe('Prevod OK');

    const xai = buildAiRequest('xai', 'xai-test', 'grok-3-mini', [{ role: 'user', content: 'Ključne tačke' }]);
    expect(xai.url).toBe('https://api.x.ai/v1/chat/completions');
    expect(parseAiResponse('xai', { choices: [{ message: { content: 'Tačke OK' } }] })).toBe('Tačke OK');
  });

  it('safely truncates huge PDF context so 255-page PDFs never freeze', () => {
    const big = 'A'.repeat(40_000);
    const out = extractSafeContext(big, 10_000);
    expect(out.truncated).toBe(true);
    expect(out.text.length).toBeLessThan(10_200);
  });
});

describe('Phase 2: Ready-to-Use Templates (Šabloni)', () => {
  it('provides all 6 required templates including working Excel formulas', () => {
    expect(TEMPLATES.map(t => t.id)).toEqual(['invoice', 'contract', 'official-letter', 'cv', 'monthly-budget', 'expense-log']);
    const budget = TEMPLATES.find(t => t.id === 'monthly-budget')!.buildState() as { sheets: any[] };
    const eng = new Engine(budget.sheets);
    expect(eng.get('Budžet', 'B4')).toBe(2650);
    expect(eng.get('Budžet', 'B11')).toBe(1850);
    expect(eng.get('Budžet', 'B13')).toBe(800);
  });
});

describe('Phase 2: Batch PDF Tools & Scanner Filters & Excel Auto-fit', () => {
  it('parses page ranges, merges PDFs, and splits pages offline', async () => {
    expect(parsePageRange('1-2, 4, 2', 5)).toEqual([0, 1, 3]);
    const a = await PDFDocument.create(); a.addPage([595, 842]); a.addPage([595, 842]);
    const b = await PDFDocument.create(); b.addPage([595, 842]);
    const merged = await mergePdfs([await a.save(), await b.save()]);
    const mergedDoc = await PDFDocument.load(merged);
    expect(mergedDoc.getPageCount()).toBe(3);

    const split = await splitPdf(merged, '1, 3');
    const splitDoc = await PDFDocument.load(split);
    expect(splitDoc.getPageCount()).toBe(2);
  });

  it('applies B&W scan filter cleanly', () => {
    const px = new Uint8ClampedArray([220, 220, 220, 255, 30, 30, 30, 255]);
    applyScanFilterPixels(px, 'bw');
    expect(px[0]).toBe(255);
    expect(px[4]).toBe(0);
  });

  it('computes Excel column auto-fit widths', () => {
    const sh = { name: 'S1', cells: { A1: 'Kategorija troškova u decembru', B1: '123' } };
    const widths = computeAutoFitWidths(sh, new Engine([sh]));
    expect(widths[0]).toBeGreaterThan(widths[1]);
    expect(widths[0]).toBeLessThanOrEqual(300);
  });
});
