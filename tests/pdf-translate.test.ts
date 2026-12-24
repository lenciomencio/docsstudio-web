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
});
