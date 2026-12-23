import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parsePageRange, translatePdfLayout, readBlocks, translatePrompt } from '../src/core/pdfTranslate';
import { pdfPagesText } from '../src/core/pdftext';

function testFonts() {
  const dir = resolve(process.cwd(), 'public/fonts');
  return {
    regular: new Uint8Array(readFileSync(resolve(dir, 'DejaVuSans.ttf'))),
    bold: new Uint8Array(readFileSync(resolve(dir, 'DejaVuSans-Bold.ttf'))),
  };
}

async function multiPagePdf(texts: string[]): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (const t of texts) {
    const p = d.addPage([400, 300]);
    p.drawText(t, { x: 40, y: 240, size: 14, font: f, color: rgb(0, 0, 0) });
  }
  return d.save();
}

describe('parsePageRange', () => {
  it('parses standard ranges, Croatian/German/English connectors, lists, current, and all', () => {
    expect(parsePageRange('1-5', 10)).toEqual([1, 2, 3, 4, 5]);
    expect(parsePageRange('2 do 5', 10)).toEqual([2, 3, 4, 5]);
    expect(parsePageRange('2–5', 10)).toEqual([2, 3, 4, 5]);
    expect(parsePageRange('1, 3, 5-6', 10)).toEqual([1, 3, 5, 6]);
    expect(parsePageRange('current', 10, 4)).toEqual([4]);
    expect(parsePageRange('all', 4)).toEqual([1, 2, 3, 4]);
  });

  it('clamps out-of-range page numbers safely', () => {
    expect(parsePageRange('0-99', 5)).toEqual([1, 2, 3, 4, 5]);
    expect(parsePageRange('10', 5)).toEqual([5]);
    expect(parsePageRange('5-2', 10)).toEqual([2, 3, 4, 5]);
    expect(parsePageRange('current', 5, 99)).toEqual([5]);
  });
});

describe('translatePdfLayout page-range selection', () => {
  it('translates only page 2 when pages: [2] is passed on a 3-page PDF', async () => {
    const src = await multiPagePdf(['Erste Seite Original', 'Zweite Seite Original', 'Dritte Seite Original']);
    const seen: string[] = [];
    const r = await translatePdfLayout(src, {
      fonts: testFonts(),
      pages: [2],
      translate: async texts => {
        seen.push(...texts);
        return texts.map(t => t.replace('Zweite Seite Original', 'Druga stranica prijevod'));
      },
    });
    expect(seen).toEqual(['Zweite Seite Original']);
    expect(r.pages).toBe(3);
    expect(r.translated).toBe(1);

    const p1 = (await readBlocks(r.bytes, [1])).blocks.map(b => b.text).join(' ');
    const p2 = (await readBlocks(r.bytes, [2])).blocks.map(b => b.text).join(' ');
    const p3 = (await readBlocks(r.bytes, [3])).blocks.map(b => b.text).join(' ');
    expect(p1).toContain('Erste Seite Original');
    expect(p2).toContain('Druga stranica');
    expect(p2).toContain('prijevod');
    expect(p1).not.toContain('Druga');
    expect(p3).not.toContain('Druga');
    expect(p3).toContain('Dritte Seite Original');
    expect(p2).not.toContain('Zweite Seite Original');
  });
});

describe('overlay translation removes the source language', () => {
  it('extractable text keeps the translation and drops the German source', async () => {
    const src = await multiPagePdf(['Dieses Handbuch beschreibt Funktionen', 'Seite bleibt']);
    const r = await translatePdfLayout(src, {
      fonts: testFonts(),
      translate: async texts => texts.map(t => t.startsWith('Dieses') ? 'Ovaj priručnik opisuje funkcije' : t),
    });
    const text = (await pdfPagesText(r.bytes)).map(p => p.text).join('\n');
    expect(text).toContain('Ovaj priručnik opisuje funkcije');
    expect(text).not.toContain('Dieses Handbuch');
    expect(text).not.toContain('beschreibt');
    expect(text).toContain('Seite bleibt');
  });

  it('a second translation of an already overlaid PDF leaves neither German nor the previous wording', async () => {
    const src = await multiPagePdf(['Externer Zugriff über die Schnittstelle']);
    const first = await PDFDocument.load(src);
    const page = first.getPage(0);
    const font = await first.embedFont(StandardFonts.Helvetica);
    page.drawRectangle({ x: 38, y: 236, width: 260, height: 18, color: rgb(1, 1, 1) });
    page.drawText('Spoljni pristup preko interfejsa', { x: 40, y: 240, size: 14, font, color: rgb(0, 0, 0) });
    const overlaid = await first.save();
    const before = (await pdfPagesText(overlaid))[0].text;
    expect(before).toContain('Externer Zugriff');
    expect(before).toContain('Spoljni pristup');

    const r = await translatePdfLayout(overlaid, {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'Vanjski pristup preko sucelja'),
    });
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('Vanjski pristup preko sucelja');
    expect(text).not.toContain('Externer Zugriff');
    expect(text).not.toContain('Spoljni pristup');
  });

  it('overflow keeps the original and does not draw the translation on top of it', async () => {
    const src = await multiPagePdf(['Kurzer Satz']);
    const long = 'sehr langer Text '.repeat(80).trim();
    const r = await translatePdfLayout(src, {
      fonts: testFonts(),
      translate: async () => [long],
    });
    expect(r.overflow).toHaveLength(1);
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('Kurzer Satz');
    expect(text).not.toContain('sehr langer Text');
  });

  it('asks for Serbian ijekavian Latin and rejects ekavian and Croatian-only wording', () => {
    const p = translatePrompt(['Hallo'], 'srpski (ijekavica, latinica)');
    expect(p).toMatch(/ijekavian|ijekavica/);
    expect(p).toMatch(/ekavian/);
    expect(p).toMatch(/tisuća/);
    expect(p).toMatch(/njemački/);
    expect(translatePrompt(['Hallo'], 'English')).not.toMatch(/ijekavian/);
  });
});
