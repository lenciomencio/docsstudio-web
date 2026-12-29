import { describe, it, expect, vi } from 'vitest';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parsePageRange, translatePdfLayout, readBlocks, translatePrompt, visibleTextItems } from '../src/core/pdfTranslate';
import { pdfPagesText } from '../src/core/pdftext';

function testFonts() {
  const dir = resolve(process.cwd(), 'public/fonts');
  return {
    regular: new Uint8Array(readFileSync(resolve(dir, 'DejaVuSans.ttf'))),
    bold: new Uint8Array(readFileSync(resolve(dir, 'DejaVuSans-Bold.ttf'))),
  };
}

async function pageStream(bytes: Uint8Array): Promise<string> {
  const loaded = await PDFDocument.load(bytes);
  const { decodePDFRawStream, PDFRawStream, PDFArray } = await import('pdf-lib');
  const parts: string[] = [];
  const walk = (obj: any) => {
    obj = loaded.context.lookup(obj);
    if (obj instanceof PDFArray) { for (let i = 0; i < obj.size(); i++) walk(obj.get(i)); }
    else if (obj instanceof PDFRawStream) parts.push(new TextDecoder('latin1').decode(decodePDFRawStream(obj).decode()));
  };
  walk(loaded.getPage(0).node.Contents());
  return parts.join('\n');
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

  it('keeps a TJ array intact when none of its items are removed', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Andere Zeile bleibt', { x: 40, y: 200, size: 12, font });
    // A kept TJ array must be rewritten as '[...] TJ', not '[...]] TJ'.
    const raw = [
      'BT',
      '/F1 12 Tf',
      '1 0 0 1 40 240 Tm',
      '[(Deuts) 7.9 (c) 21.2 (h \\(de\\))] TJ',
      'ET',
    ].join('\n');
    const loaded = await PDFDocument.load(await d.save());
    const helv = loaded.getPage(0).node.Resources()!.lookup(loaded.context.obj('Font')) as any;
    const fontName = helv.keys()[0].toString();
    const stream = loaded.context.flateStream(raw.replace('/F1', fontName));
    loaded.getPage(0).node.addContentStream(loaded.context.register(stream));
    const { stripTextInBoxes } = await import('../src/core/pdfStripText');
    stripTextInBoxes(loaded, 0, [{ x: 38, y: 196, w: 140, h: 16 }]);
    const bytes = await loaded.save();
    const text = (await pdfPagesText(bytes))[0].text;
    expect(text).toContain('Deutsch (de)');
    expect(text).not.toContain('Andere Zeile bleibt');
    const again = await PDFDocument.load(bytes);
    const contents = again.getPage(0).node.Contents();
    const { decodePDFRawStream, PDFRawStream, PDFArray } = await import('pdf-lib');
    const parts: string[] = [];
    const walk = (obj: any) => {
      obj = again.context.lookup(obj);
      if (obj instanceof PDFArray) { for (let i = 0; i < obj.size(); i++) walk(obj.get(i)); }
      else if (obj instanceof PDFRawStream) parts.push(new TextDecoder('latin1').decode(decodePDFRawStream(obj).decode()));
    };
    walk(contents);
    expect(parts.join('\n')).not.toMatch(/\]\s*\]\s*TJ/);
    expect(parts.join('\n')).toMatch(/\]\s*TJ/);
  });

  it('does not translate or paint over invisible OCR text', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Sichtbarer Satz', { x: 40, y: 240, size: 14, font });
    const loaded = await PDFDocument.load(await d.save());
    const helv = loaded.getPage(0).node.Resources()!.lookup(loaded.context.obj('Font')) as any;
    const fontName = helv.keys()[0].toString();
    const ocr = loaded.context.flateStream(['BT', '3 Tr', `${fontName} 10 Tf`, '1 0 0 1 40 120 Tm', '(BODEAGUECONDOJDOGO) Tj', 'ET'].join('\n'));
    loaded.getPage(0).node.addContentStream(loaded.context.register(ocr));
    const src = await loaded.save();
    const seen: string[] = [];
    const r = await translatePdfLayout(src, {
      fonts: testFonts(),
      translate: async texts => { seen.push(...texts); return texts.map(() => 'Vidljiva recenica'); },
    });
    expect(seen.join(' ')).toContain('Sichtbarer Satz');
    expect(seen.join(' ')).not.toContain('BODEAGUECONDOJDOGO');
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('Vidljiva recenica');
    expect(text).toContain('BODEAGUECONDOJDOGO');
    expect(text).not.toContain('Sichtbarer Satz');
  });

  it('keeps a date that sits directly under a translated label', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Deutsch (de)', { x: 280, y: 55, size: 9, font });
    page.drawText('12/2001', { x: 300, y: 45, size: 9, font });
    const r = await translatePdfLayout(await d.save(), {
      fonts: testFonts(),
      translate: async texts => texts.map(t => t.startsWith('Deutsch') ? 'Njemački (de)' : t),
    });
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('Njemački (de)');
    expect(text).toContain('12/2001');
    expect(text).not.toContain('Deutsch (de)');
  });

  it('does not paint a sampled box colour past the coloured region onto white', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawRectangle({ x: 40, y: 100, width: 140, height: 36, color: rgb(0.878, 0.969, 0.702) });
    page.drawText('Hinweistext der weit ueber den gruenen Kasten hinausgeht und im Rand weiterlaeuft', { x: 50, y: 114, size: 9, font });
    const green: [number, number, number] = [0.878, 0.969, 0.702];
    const r = await translatePdfLayout(await d.save(), {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'Napomena koja ostaje unutar okvira'),
      sampleBg: async (_page, corners) => {
        const x = (corners[0][0] + corners[1][0]) / 2;
        return x < 180 ? green : [1, 1, 1];
      },
    });
    const loaded = await PDFDocument.load(r.bytes);
    const { decodePDFRawStream, PDFRawStream, PDFArray } = await import('pdf-lib');
    const parts: string[] = [];
    const walk = (obj: any) => {
      obj = loaded.context.lookup(obj);
      if (obj instanceof PDFArray) { for (let i = 0; i < obj.size(); i++) walk(obj.get(i)); }
      else if (obj instanceof PDFRawStream) parts.push(new TextDecoder('latin1').decode(decodePDFRawStream(obj).decode()));
    };
    walk(loaded.getPage(0).node.Contents());
    const stream = parts.join('\n');
    const greenRects = [...stream.matchAll(/0\.87\d* 0\.96\d* 0\.70\d* rg[\s\S]{0,160}?1 0 0 1 ([\d.]+) ([\d.]+) cm[\s\S]{0,80}?([\d.]+) ([\d.]+) l/g)];
    const covers = greenRects.filter(m => Number(m[4]) < 20);
    expect(covers.length).toBeGreaterThan(0);
    for (const m of covers) {
      const x = Number(m[1]), w = Number(m[3]);
      expect(x + w).toBeLessThanOrEqual(181);
    }
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('Napomena koja ostaje unutar okvira');
    expect(text).not.toContain('Hinweistext');
  });

  it('paints the green cover behind a white title instead of sampling the title letters', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 500]);
    page.drawRectangle({ x: 0, y: 0, width: 400, height: 500, color: rgb(0.55, 0.82, 0.18) });
    const font = await d.embedFont(StandardFonts.HelveticaBold);
    page.drawText('TNC 426', { x: 80, y: 300, size: 28, font, color: rgb(1, 1, 1) });
    const green: [number, number, number] = [0.55, 0.82, 0.18];
    const r = await translatePdfLayout(await d.save(), {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'TNC 426 prevod naslova'),
      sampleBg: async (_page, corners) => {
        const y0 = Math.min(corners[0][1], corners[1][1]), y1 = Math.max(corners[0][1], corners[1][1]);
        const x = (corners[0][0] + corners[1][0]) / 2;
        const inLine = y1 > 298 && y0 < 324;
        const onLetter = inLine && x > 80 && x < 200 && Math.floor(x) % 4 < 2;
        return onLetter ? [1, 1, 1] : green;
      },
    });
    const stream = await pageStream(r.bytes);
    expect(stream).toMatch(/0\.55\d* 0\.82\d* 0\.18\d* rg[\s\S]{0,90}?1 0 0 1 79\.4 294\.96 cm/);
    expect(stream).not.toMatch(/1 1 1 rg[\s\S]{0,90}?1 0 0 1 79\.4 294\.96 cm/);
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('prevod');
    expect(text).toContain('naslova');
  });

  it('does not paint grey ticks where an older translation overlaps the German text', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Externer Zugriff', { x: 40, y: 200, size: 12, font });
    const loaded = await PDFDocument.load(await d.save());
    loaded.getPage(0).drawText('Spoljni pristup', { x: 40, y: 200, size: 12, font: await loaded.embedFont(StandardFonts.Helvetica) });
    const r = await translatePdfLayout(await loaded.save(), {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'Vanjski pristup'),
      sampleBg: async (_page, corners) => {
        const y0 = Math.min(corners[0][1], corners[1][1]), y1 = Math.max(corners[0][1], corners[1][1]);
        const x = (corners[0][0] + corners[1][0]) / 2;
        const onLetter = y1 > 198 && y0 < 211 && x > 40 && x < 150 && Math.floor(x) % 4 < 2;
        return onLetter ? [0.45, 0.45, 0.45] : [1, 1, 1];
      },
    });
    const stream = await pageStream(r.bytes);
    expect(stream).not.toMatch(/0\.45\d* 0\.45\d* 0\.45\d* rg/);
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('Vanjski pristup');
    expect(text).not.toContain('Externer Zugriff');
    expect(text).not.toContain('Spoljni pristup');
  });

  it('covers a thin coloured header bar with the bar colour, not the white paper above it', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawRectangle({ x: 40, y: 180, width: 220, height: 13, color: rgb(0.602, 0.902, 0) });
    page.drawText('TNC-Typ', { x: 48, y: 183, size: 9, font });
    const green: [number, number, number] = [0.602, 0.902, 0];
    const r = await translatePdfLayout(await d.save(), {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'TNC-tip'),
      sampleBg: async (_page, corners) => {
        const y0 = Math.min(corners[0][1], corners[1][1]), y1 = Math.max(corners[0][1], corners[1][1]);
        const x = (corners[0][0] + corners[1][0]) / 2;
        const insideBar = y0 >= 180 && y1 <= 193;
        if (!insideBar) return [1, 1, 1];
        const onLetter = x > 48 && x < 90 && Math.floor(x) % 3 === 0;
        return onLetter ? [0, 0, 0] : green;
      },
    });
    const stream = await pageStream(r.bytes);
    expect(stream).toMatch(/0\.60\d* 0\.90\d* 0(?:\.0+)? rg[\s\S]{0,120}?1 0 0 1 47\./);
    expect(stream).not.toMatch(/1 1 1 rg[\s\S]{0,120}?1 0 0 1 47\./);
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('TNC-tip');
    expect(text).not.toContain('TNC-Typ');
  });

  it('does not paint letter ink over a gradient behind the text', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.HelveticaBold);
    page.drawText('Einfuehrung', { x: 48, y: 180, size: 12, font });
    const r = await translatePdfLayout(await d.save(), {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'Uvod'),
      sampleBg: async (_page, corners) => {
        const x = (corners[0][0] + corners[1][0]) / 2;
        const y0 = Math.min(corners[0][1], corners[1][1]), y1 = Math.max(corners[0][1], corners[1][1]);
        const onLetter = y1 > 180 && y0 < 192 && x > 48 && x < 130 && Math.floor(x) % 8 < 5;
        if (onLetter) return [0, 0, 0];
        const t = Math.max(0, Math.min(1, (x - 48) / 40));
        return [0.81 + 0.18 * t, 0.91 + 0.08 * t, 0.71 + 0.28 * t];
      },
    });
    const stream = await pageStream(r.bytes);
    expect(stream).not.toMatch(/0 0 0 rg[\s\S]{0,80}?1 0 0 1 47\./);
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('Uvod');
    expect(text).not.toContain('Einfuehrung');
  });

  it('asks for Serbian ijekavian Latin and rejects ekavian and Croatian-only wording', () => {
    const p = translatePrompt(['Hallo'], 'srpski (ijekavica, latinica)');
    expect(p).toMatch(/ijekavian|ijekavica/);
    expect(p).toMatch(/ekavian/);
    expect(p).toMatch(/tisuća/);
    expect(p).toMatch(/njemački/);
    expect(translatePrompt(['Hallo'], 'English')).not.toMatch(/ijekavian/);
  });

  it('does not duplicate an inline image (BI..EI) followed by another operator', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Weg damit', { x: 40, y: 200, size: 12, font });
    const loaded = await PDFDocument.load(await d.save());
    const raw = [
      'q',
      '10 0 0 10 20 20 cm',
      'BI /W 1 /H 1 /CS /G /BPC 8 ID A EI',
      '0 0 0 rg',
      'Q',
    ].join('\n');
    loaded.getPage(0).node.addContentStream(loaded.context.register(loaded.context.flateStream(raw)));
    const { stripTextInBoxes } = await import('../src/core/pdfStripText');
    stripTextInBoxes(loaded, 0, [{ x: 38, y: 196, w: 120, h: 16 }]);
    const stream = await pageStream(await loaded.save());
    expect(stream.match(/\bBI\b/g)?.length).toBe(1);
    expect(stream.match(/\bEI\b/g)?.length).toBe(1);
    expect(stream).toContain('0 0 0 rg');
    expect(stream).not.toContain('EI 0 0 0 rg');
  });

  it('preserves BDC inline dictionaries containing true, false, and null without treating them as operators', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Entfernen', { x: 40, y: 200, size: 12, font });
    const loaded = await PDFDocument.load(await d.save());
    const helv = loaded.getPage(0).node.Resources()!.lookup(loaded.context.obj('Font')) as any;
    const fontName = helv.keys()[0].toString();
    const raw = [
      '/Artifact << /Attached [ /Top ] /Flag true /Hidden false /Note null >> BDC',
      'BT',
      `${fontName} 12 Tf`,
      '1 0 0 1 40 240 Tm',
      '(Bleibt stehen) Tj',
      'ET',
      'EMC',
    ].join('\n');
    loaded.getPage(0).node.addContentStream(loaded.context.register(loaded.context.flateStream(raw)));
    const { stripTextInBoxes } = await import('../src/core/pdfStripText');
    stripTextInBoxes(loaded, 0, [{ x: 38, y: 196, w: 120, h: 16 }]);
    const bytes = await loaded.save();
    const stream = await pageStream(bytes);
    expect(stream.match(/\/Flag true/g)?.length).toBe(1);
    expect(stream.match(/\/Hidden false/g)?.length).toBe(1);
    expect(stream.match(/\/Note null/g)?.length).toBe(1);
    expect(stream).toMatch(/\/Artifact << .*\/Flag true .*\/Hidden false .*\/Note null >> BDC/);
    const text = (await pdfPagesText(bytes))[0].text;
    expect(text).toContain('Bleibt stehen');
    expect(text).not.toContain('Entfernen');
  });

  it('accounts for cm scaling and negative font size in showAdvance when stripping text', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Anchor', { x: 10, y: 10, size: 10, font });
    const loaded = await PDFDocument.load(await d.save());
    const helv = loaded.getPage(0).node.Resources()!.lookup(loaded.context.obj('Font')) as any;
    const fontName = helv.keys()[0].toString();
    // 0.1x CTM with 120pt font => effective 12pt at (50, 200); plus nearby kept text at (50, 175)
    // Without CTM in showAdvance(), size=120 would make the box 138pt tall and accidentally strip the text at y=175!
    const raw = [
      'q',
      '0.1 0 0 0.1 0 0 cm',
      'BT',
      `${fontName} 120 Tf`,
      '1 0 0 1 500 2000 Tm',
      '(Skaliert weg) Tj',
      '1 0 0 1 500 1750 Tm',
      '(Nahe Zeile bleibt) Tj',
      'ET',
      'Q',
      'q',
      '1 0 0 -1 0 300 cm',
      'BT',
      `${fontName} -12 Tf`,
      '1 0 0 1 50 180 Tm',
      '(Negativ weg) Tj',
      'ET',
      'Q',
    ].join('\n');
    loaded.getPage(0).node.addContentStream(loaded.context.register(loaded.context.flateStream(raw)));
    const { stripTextInBoxes } = await import('../src/core/pdfStripText');
    stripTextInBoxes(loaded, 0, [
      { x: 48, y: 196, w: 90, h: 16 },
      { x: 48, y: 116, w: 90, h: 16 },
    ]);
    const text = (await pdfPagesText(await loaded.save()))[0].text;
    expect(text).not.toContain('Skaliert weg');
    expect(text).not.toContain('Negativ weg');
    expect(text).toContain('Nahe Zeile bleibt');
  });

  it('restores rendering mode after q ... 3 Tr ... Q and translates visible text that follows', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Kopf', { x: 40, y: 270, size: 12, font });
    const loaded = await PDFDocument.load(await d.save());
    const helv = loaded.getPage(0).node.Resources()!.lookup(loaded.context.obj('Font')) as any;
    const fontName = helv.keys()[0].toString();
    const raw = [
      'q',
      '2 0 0 2 10 20 cm',
      'BT',
      '3 Tr',
      `${fontName} 10 Tf`,
      '12 TL',
      '15 40 Td',
      '(OCRHIDDENONE) Tj',
      'T*',
      '(OCRHIDDENTWO) Tj',
      'ET',
      'Q',
      'BT',
      `${fontName} 12 Tf`,
      '1 0 0 1 40 210 Tm',
      '(Sichtbar nach Q) Tj',
      'ET',
    ].join('\n');
    loaded.getPage(0).node.addContentStream(loaded.context.register(loaded.context.flateStream(raw)));
    const seen: string[] = [];
    const r = await translatePdfLayout(await loaded.save(), {
      fonts: testFonts(),
      translate: async texts => {
        seen.push(...texts);
        return texts.map(t => t.includes('Sichtbar') ? 'Vidljivo poslije Q' : t);
      },
    });
    expect(seen.join(' ')).toContain('Sichtbar nach Q');
    expect(seen.join(' ')).not.toContain('OCRHIDDENONE');
    expect(seen.join(' ')).not.toContain('OCRHIDDENTWO');
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('Vidljivo poslije Q');
    expect(text).toContain('OCRHIDDENONE');
    expect(text).toContain('OCRHIDDENTWO');
    expect(text).not.toContain('Sichtbar nach Q');
  });

  it('translates rotated text (90 deg) with properly rotated cover offset and overlap metrics', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 400]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Senkrechter Titel', { x: 100, y: 120, size: 14, font, rotate: degrees(90) });
    const r = await translatePdfLayout(await d.save(), {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'Uspravni naslov'),
    });
    const text = (await pdfPagesText(r.bytes))[0].text;
    expect(text).toContain('Uspravni naslov');
    expect(text).not.toContain('Senkrechter Titel');
    // For 90° rotation, at(u, v - 0.18*size) shifts +x (perpendicular to baseline), not +y!
    // Line origin is (100, 120) => u = 120, v = -100; pad = 0.6 => run.u = 119.4, v' = -100 - 2.52 = -102.52
    // at(119.4, -102.52) = [102.52, 119.4]
    const stream = await pageStream(r.bytes);
    expect(stream).toMatch(/1 0 0 1 102\.5\d* 119\.4 cm/);

    // Verify rotated itemMetrics detects overlap for two 90° items stacked at the same position
    const rotOverlap = visibleTextItems([
      { str: 'Old vertical', transform: [0, 12, -12, 0, 100, 120], width: 80 },
      { str: 'New vertical', transform: [0, 12, -12, 0, 100, 120], width: 80 },
    ]);
    expect(rotOverlap.visible.map(i => i.str)).toEqual(['New vertical']);
    expect(rotOverlap.hidden.map(i => i.str)).toEqual(['Old vertical']);
  });

  it('stabilizes initial paper colour in coverRuns when left edge hits a dark table border', async () => {
    const d = await PDFDocument.create();
    const page = d.addPage([400, 300]);
    const font = await d.embedFont(StandardFonts.Helvetica);
    page.drawText('Tabellenzelle', { x: 60, y: 180, size: 12, font });
    const r = await translatePdfLayout(await d.save(), {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'Celija tabele'),
      sampleBg: async (_page, corners) => {
        const x = (corners[0][0] + corners[1][0]) / 2;
        // Dark vertical table border sits right at x = 59..59.8 (hitting probes[0] and the near-left bg probe)
        if (x >= 58.8 && x <= 59.8) return [0, 0, 0];
        return [1, 1, 1];
      },
    });
    const stream = await pageStream(r.bytes);
    expect(stream).not.toMatch(/0 0 0 rg[\s\S]{0,80}?1 0 0 1 59\.4/);
    expect(stream).toMatch(/1 1 1 rg[\s\S]{0,80}?1 0 0 1 59\.4/);
  });

  it('caches a single getImageData call per page in makeBgSampler()', async () => {
    const { makeBgSampler } = await import('../src/utils/translateUi');
    const prevDoc = (globalThis as any).document;
    let getImageDataCalls = 0;
    const width = 40, height = 40;
    const makePixels = (bg: [number, number, number]) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        // 1 in 6 pixels is dark glyph ink, rest is paper
        const ink = i % 6 === 0;
        data[i * 4] = ink ? 10 : bg[0];
        data[i * 4 + 1] = ink ? 10 : bg[1];
        data[i * 4 + 2] = ink ? 10 : bg[2];
        data[i * 4 + 3] = 255;
      }
      return data;
    };
    const pageColors: Record<number, [number, number, number]> = {
      1: [240, 240, 200],
      2: [200, 230, 250],
    };
    let activePage = 1;
    (globalThis as any).document = {
      createElement: () => ({
        width,
        height,
        getContext: () => ({
          fillStyle: '',
          fillRect: () => {},
          getImageData: (_x: number, _y: number, w: number, h: number) => {
            getImageDataCalls++;
            expect(w).toBe(width);
            expect(h).toBe(height);
            return { data: makePixels(pageColors[activePage]) };
          },
        }),
      }),
    };
    try {
      const fakeDoc = {
        getPage: async (n: number) => {
          activePage = n;
          return {
            getViewport: () => ({
              width,
              height,
              convertToViewportPoint: (x: number, y: number) => [x, y],
            }),
            render: () => ({ promise: Promise.resolve() }),
          };
        },
      };
      const sampler = makeBgSampler(fakeDoc);
      const c1 = await sampler(1, [[5, 5], [20, 20]]);
      const c2 = await sampler(1, [[10, 10], [25, 25]]);
      const c3 = await sampler(1, [[12, 8], [30, 18]]);
      expect(getImageDataCalls).toBe(1);
      expect(c1![0]).toBeCloseTo(240 / 255, 2);
      expect(c2![2]).toBeCloseTo(200 / 255, 2);
      expect(c3![1]).toBeCloseTo(240 / 255, 2);
      const p2 = await sampler(2, [[5, 5], [20, 20]]);
      expect(getImageDataCalls).toBe(2);
      expect(p2![2]).toBeCloseTo(250 / 255, 2);
    } finally {
      (globalThis as any).document = prevDoc;
    }
  });

  it('returns null for a 0×0 canvas in makeBgSampler() and renders that page only once', async () => {
    const { makeBgSampler } = await import('../src/utils/translateUi');
    const pdftext = await import('../src/core/pdftext');
    const render = vi.spyOn(pdftext, 'renderPdfPage');
    const prevDoc = (globalThis as any).document;
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({
        fillStyle: '',
        fillRect: () => {},
        getImageData: () => { throw new DOMException('The source width is 0', 'IndexSizeError'); },
      }),
    };
    (globalThis as any).document = { createElement: () => canvas };
    try {
      const renderPage = vi.fn(() => ({ promise: Promise.resolve() }));
      const fakeDoc = {
        getPage: async () => ({
          getViewport: () => ({ width: 0, height: 0, convertToViewportPoint: (x: number, y: number) => [x, y] }),
          render: renderPage,
        }),
      };
      const sampler = makeBgSampler(fakeDoc);
      for (let i = 0; i < 5; i++) {
        expect(await sampler(1, [[5, 5], [20, 20]])).toBeNull();
      }
      expect(render).toHaveBeenCalledTimes(1);
      expect(render).toHaveBeenCalledWith(fakeDoc, 1, 1.5);
      expect(renderPage).toHaveBeenCalledTimes(1);
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
    } finally {
      render.mockRestore();
      (globalThis as any).document = prevDoc;
    }
  });

  it('does not apply Serbian prompt rules to other Cyrillic or Latin languages', () => {
    expect(translatePrompt(['Hallo'], 'srpski (ćirilica)')).toMatch(/Cyrillic script/);
    for (const code of ['sr', 'sr-RS', 'sr-Latn', 'sr_Latn', 'sr-Latn-RS']) {
      expect(translatePrompt(['Hallo'], code)).toMatch(/Serbian ijekavian \(ijekavica\) in Latin script/);
      expect(translatePrompt(['Hallo'], code)).not.toMatch(/Cyrillic script/);
    }
    for (const code of ['sr-Cyrl', 'SR_CYRL', 'sr-Cyrl-RS']) {
      expect(translatePrompt(['Hallo'], code)).toMatch(/Cyrillic script/);
    }
    for (const lang of ['Russian', 'Bulgarian', 'bosanski', 'hrvatski', 'Russian (Cyrillic)', 'ru-Cyrl', 'hr-Latn', 'bs-Latn', 'Sri Lankan (latinica)', 'Sranan (Cyrillic)']) {
      const prompt = translatePrompt(['Hallo'], lang);
      expect(prompt).toBe(translatePrompt(['Hallo'], 'English').replace('English', lang));
    }
    expect(translatePrompt(['Hallo'], 'Russian (Cyrillic)')).not.toMatch(/Serbian|ijekavian|ијекавица/i);
    expect(translatePrompt(['Hallo'], 'Bulgarian (Cyrillic)')).not.toMatch(/Serbian|ijekavian|ијекавица/i);
    expect(translatePrompt(['Hallo'], 'bosanski (latinica)')).not.toMatch(/Serbian|ijekavian|Croatian-only/i);
    expect(translatePrompt(['Hallo'], 'hrvatski (ijekavica)')).not.toMatch(/Serbian|Croatian-only/i);
  });

  it('handles a real double translatePdfLayout -> translatePdfLayout pass with DejaVuSans (Type0/CID)', async () => {
    const src = await multiPagePdf(['Dieses Handbuch beschreibt neue Funktionen']);
    const pass1 = await translatePdfLayout(src, {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'Ovaj priručnik opisuje nove funkcije i rješenja'),
    });
    const t1 = (await pdfPagesText(pass1.bytes))[0].text;
    expect(t1).toContain('priručnik');
    expect(t1).toContain('rješenja');
    expect(t1).not.toContain('Dieses Handbuch');

    const pass2 = await translatePdfLayout(pass1.bytes, {
      fonts: testFonts(),
      translate: async texts => texts.map(() => 'This manual describes new features and solutions'),
    });
    const t2 = (await pdfPagesText(pass2.bytes))[0].text;
    expect(t2).toContain('This manual describes new features and solutions');
    expect(t2).not.toContain('Dieses Handbuch');
    expect(t2).not.toContain('priručnik');
    expect(t2).not.toContain('rješenja');
  });
});
