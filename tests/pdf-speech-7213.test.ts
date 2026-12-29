import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import { transformSync } from 'esbuild';
import { visiblePageText, joinTextItems, currentPageSpeechReader, collectPaintedText, hiddenTextItems } from '../src/core/pdfVisibleText';

const OPS = { beginText: 1, setFont: 2, moveText: 3, showText: 4, constructPath: 5, fill: 6 };

function mockPage(lines: { text: string; x?: number; y: number; covered?: boolean }[]) {
  const fnArray: number[] = [];
  const argsArray: any[] = [];
  const items: any[] = [];
  const add = (fn: number, args: any[]) => { fnArray.push(fn); argsArray.push(args); };
  for (const l of lines) {
    const x = l.x ?? 50;
    add(OPS.beginText, []);
    add(OPS.setFont, ['f', 10]);
    add(OPS.moveText, [x, l.y]);
    add(OPS.showText, [[...l.text].map(c => ({ unicode: c, width: 500 }))]);
    if (l.covered) add(OPS.constructPath, [OPS.fill, [], [x - 1, l.y - 4, x + l.text.length * 5 + 1, l.y + 10]]);
    items.push({ str: l.text, transform: [10, 0, 0, 10, x, l.y], width: l.text.length * 5, height: 10, hasEOL: true });
  }
  return {
    getTextContent: vi.fn(async () => ({ items })),
    getOperatorList: vi.fn(async () => ({ fnArray, argsArray })),
  };
}

describe('visible PDF text fallback', () => {
  it('returns all text of a normal page', async () => {
    const p = mockPage([{ text: 'Hallo Welt', y: 700 }, { text: 'Zweite Zeile', y: 680 }]);
    expect(await visiblePageText(p, OPS)).toBe('Hallo Welt\nZweite Zeile\n');
  });

  it('keeps only the visible translation', async () => {
    const p = mockPage([
      { text: 'Benutzerhandbuch', y: 700, covered: true },
      { text: 'Korisnički priručnik', x: 200, y: 700 },
    ]);
    expect((await visiblePageText(p, OPS)).trim()).toBe('Korisnički priručnik');
  });

  it('falls back to the original text when every item appears hidden', async () => {
    const p = mockPage([{ text: 'Prvi red', y: 700, covered: true }, { text: 'Drugi red', y: 680, covered: true }]);
    const all = joinTextItems((await p.getTextContent()).items);
    expect(all.trim()).not.toBe('');
    expect(await visiblePageText(p, OPS)).toBe(all);
  });

  it('falls back when cleaning leaves only whitespace or the operator list fails', async () => {
    const p = mockPage([{ text: 'Original', y: 700, covered: true }, { text: '---', x: 200, y: 700 }]);
    const clean = (s: string) => s === '---' ? ' ' : s;
    expect(await visiblePageText(p, OPS, clean)).toContain('Original');
    p.getOperatorList.mockRejectedValueOnce(new Error('unavailable'));
    expect(await visiblePageText(p, OPS)).toBe('Original\n---\n');
  });

  it('returns empty text for an empty page', async () => {
    expect((await visiblePageText(mockPage([]), OPS)).trim()).toBe('');
  });
});

/** Runs the actual reading functions from the PDF editor with mocked document state. */
function editor(count = 507) {
  const src = fs.readFileSync(new URL('../src/editors/pdf.ts', import.meta.url), 'utf8');
  const part = (start: string, end: string) => {
    const a = src.indexOf(start), b = src.indexOf(end, a + start.length);
    if (a < 0 || b < 0) throw new Error('missing function: ' + start);
    return src.slice(a, b);
  };
  const code = [
    part('  async function pageText(', '  /** Hidden (covered) text pieces'),
    part('  function readText(', '  onSpeakingChange('),
  ].join('\n');
  const js = transformSync(code, { loader: 'ts', target: 'es2022' }).code;
  const normal = mockPage([{ text: 'Normalna stranica', y: 700 }]);
  const covered = mockPage([{ text: 'Potpuno prekriveni tekst', y: 700, covered: true }]);
  const pages = new Map<number, ReturnType<typeof mockPage>>();
  let index = 0;
  const getPage = vi.fn(async (n: number) => {
    if (!pages.has(n)) pages.set(n, n === 3 ? covered : mockPage([{ text: 'Stranica ' + n, y: 700 }]));
    return pages.get(n)!;
  });
  pages.set(1, normal);
  const doc = { getPage };
  const state = {
    pages: Array.from({ length: count }, (_, i) => ({ key: 'k' + i, src: 0, index: i, rot: 0 })),
    annots: {} as Record<string, any[]>,
  };
  let play: (() => Promise<string>) | undefined;
  const offerOcr = vi.fn();
  const env = {
    docsReady: async () => {}, state, docs: [doc], pdfjs: { OPS },
    cleanText: (s: string) => s,
    ocrResults: new Map(), ocrKeyOfRef: (r: any) => r.key + ':' + r.rot,
    textQuality: () => 'ok', ocrPlainText: () => '',
    visiblePageText, currentPageSpeechReader, collectPaintedText, hiddenTextItems,
    currentPage: () => index, isSpeaking: () => false, stopSpeaking: () => {},
    offerOcr, root: {}, getLang: () => 'sr', selectionForSpeech: async () => '',
    openReadAloudBar: (_root: unknown, get: () => Promise<string>) => { play = get; },
  };
  const api = new Function(...Object.keys(env), js + '\nreturn { toggleReadAloud, pageSpeechText, pageText };')(...Object.values(env));
  return { api, getPage, pages, state, doc, env, offerOcr, setIndex: (i: number) => { index = i; }, play: () => play!() };
}

describe('single-page PDF read aloud', () => {
  it('extracts only the current page of a 507-page PDF and reuses it when Play is pressed', async () => {
    const e = editor();
    const start = performance.now();
    await e.api.toggleReadAloud();
    expect(await e.play()).toBe('Normalna stranica');
    expect(await e.play()).toBe('Normalna stranica');
    expect(performance.now() - start).toBeLessThan(200);
    expect(e.getPage.mock.calls.map(c => c[0])).toEqual([1]);
    expect(e.pages.get(1)!.getTextContent).toHaveBeenCalledTimes(1);
    expect(e.pages.get(1)!.getOperatorList).toHaveBeenCalledTimes(1);

    e.setIndex(1);
    expect(await e.play()).toBe('Stranica 2');
    expect(e.getPage.mock.calls.map(c => c[0])).toEqual([1, 2]);

    e.state.annots.k1 = [{ kind: 'text', text: 'Nova bilješka' }];
    expect(await e.play()).toBe('Stranica 2\nNova bilješka');

    e.env.docs[0] = { getPage: vi.fn(async () => mockPage([{ text: 'Novi prevod', y: 700 }])) };
    expect(await e.play()).toBe('Novi prevod\nNova bilješka');

    e.setIndex(506);
    e.env.docs[0] = e.doc;
    expect(await e.play()).toBe('Stranica 507');
  });

  it('falls back to pageText even when the page also has a text annotation', async () => {
    const e = editor(3);
    e.setIndex(2);
    e.state.annots.k2 = [{ kind: 'text', text: 'Bilješka' }];
    expect(await e.api.pageSpeechText(2)).toBe(await e.api.pageText(2));
    expect(await e.api.pageSpeechText(2)).toBe('Potpuno prekriveni tekst\nBilješka');
    await e.api.toggleReadAloud();
    expect(e.offerOcr).not.toHaveBeenCalled();
    expect(await e.play()).toBe('Potpuno prekriveni tekst\nBilješka');
  });

  it('uses pageText if visible extraction throws', async () => {
    const e = editor(1);
    e.pages.get(1)!.getTextContent.mockRejectedValueOnce(new Error('temporary'));
    expect(await e.api.pageSpeechText(0)).toBe('Normalna stranica');
  });

  it('retries after an extraction error', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('fail')).mockResolvedValue('Tekst');
    const read = currentPageSpeechReader(() => 0, load, () => []);
    await expect(read()).rejects.toThrow('fail');
    expect(await read()).toBe('Tekst');
    expect(load).toHaveBeenCalledTimes(2);
  });
});
