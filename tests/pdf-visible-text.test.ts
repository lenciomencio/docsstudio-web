import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { collectPaintedText, hiddenTextItems, joinTextItems, visiblePageText } from '../src/core/pdfVisibleText';
import { speakFailureWasExplained } from '../src/core/tts';

const pdfPath = '/workspace/heidenhain-cost/translated.pdf';

describe('visible PDF text for read aloud', () => {
  it('drops text covered by later painted rectangles and keeps the visible translation', async () => {
    if (!fs.existsSync(pdfPath)) return;
    const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(pdfPath)), useSystemFonts: true }).promise;
    const cover = await doc.getPage(1);
    const coverText = await visiblePageText(cover, pdfjs.OPS);
    expect(coverText).toContain('Korisnički priručnik');
    expect(coverText).not.toContain('Benutzer-Handbuch');

    const p6 = await doc.getPage(6);
    const all = joinTextItems((await p6.getTextContent()).items);
    expect(all).toContain('Gewindefräszyklen');
    const vis = await visiblePageText(p6, pdfjs.OPS);
    expect(vis).toContain('Nove funkcije NC softvera');
    expect(vis).not.toContain('Gewindefräszyklen');
    expect(vis).not.toContain('Neue Funktionen');
  });

  it('keeps every item when nothing is covered', () => {
    const items = [
      { str: 'Hallo Welt', transform: [1, 0, 0, 1, 10, 100], width: 50, height: 10 },
      { str: 'Zweite Zeile', transform: [1, 0, 0, 1, 10, 80], width: 50, height: 10, hasEOL: true },
    ];
    const runs = [
      { order: 1, str: 'Hallo Welt', x: 10, y: 100, box: { x0: 10, y0: 98, x1: 60, y1: 108 }, hidden: false },
    ];
    expect(hiddenTextItems(items, runs as any)).toEqual([false, false]);
    expect(joinTextItems(items)).toBe('Hallo WeltZweite Zeile\n');
  });

  it('marks the matched hidden item', () => {
    const items = [
      { str: 'Benutzer-Handbuch', transform: [1, 0, 0, 1, 458.8, 119.6] },
      { str: 'Korisnički priručnik', transform: [1, 0, 0, 1, 458.8, 119.6] },
    ];
    const runs = [
      { order: 1, str: 'Benutzer-Handbuch', x: 458.8, y: 119.6, box: { x0: 0, y0: 0, x1: 1, y1: 1 }, hidden: true },
      { order: 9, str: 'Korisnički priručnik', x: 458.8, y: 119.6, box: { x0: 0, y0: 0, x1: 1, y1: 1 }, hidden: false },
    ];
    expect(hiddenTextItems(items, runs as any)).toEqual([true, false]);
    expect(joinTextItems(items, [true, false])).toBe('Korisnički priručnik');
    void collectPaintedText;
  });
});

describe('read aloud bar toast', () => {
  it('does not replace the detailed no_offline_voice message with the generic toast', () => {
    expect(speakFailureWasExplained({ ok: false, reason: 'no_offline_voice' })).toBe(true);
    expect(speakFailureWasExplained({ ok: false, reason: 'not_ready', message: 'Glas se još učitava.' })).toBe(true);
    expect(speakFailureWasExplained(null)).toBe(false);
    expect(speakFailureWasExplained({ ok: false, reason: 'empty' })).toBe(false);
  });
});
