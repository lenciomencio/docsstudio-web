import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { addWatermark, addHeaderFooter, cropPages, cropToUnrotated, parseRanges, extractPages, splitPdf, imagesToPdf, addInvisibleText, itemsToTable, itemsToParagraphs, formatPageLabel, rasterPagesPdf } from '../src/core/pdftools';
import { setQpdfWasm, encryptPdf, decryptPdf, needsPassword, optimizePdf } from '../src/core/qpdf';
import { savePdf, rotateAnnots, Annot } from '../src/core/pdfops';

const font = new Uint8Array(readFileSync('public/fonts/DejaVuSans.ttf'));
const arabic = new Uint8Array(readFileSync('public/fonts/NotoSansArabic-Regular.ttf'));
const fonts = { regular: font, arabic };

async function sample(n = 3, rotate = 0): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) { const p = d.addPage([595, 842]); p.drawText('Page ' + (i + 1) + ' hello', { x: 50, y: 780, size: 18, font: f }); if (rotate) p.setRotation({ type: 'degrees', angle: rotate } as any); }
  return d.save();
}
async function texts(bytes: Uint8Array): Promise<string[]> {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false, disableFontFace: true } as any).promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) { const tc = await (await doc.getPage(i)).getTextContent(); out.push((tc.items as any[]).map(x => x.str).join(' ')); }

  return out;
}
// 1x1 white PNG / tiny JPEG
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));

beforeAll(() => setQpdfWasm(new URL('../node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm', import.meta.url).pathname));

describe('pdftools', () => {
  it('parses page ranges', () => {
    expect(parseRanges('1-3, 5', 10)).toEqual([0, 1, 2, 4]);
    expect(parseRanges('8-', 10)).toEqual([7, 8, 9]);
    expect(parseRanges('3-1,2,99', 5)).toEqual([0, 1, 2]);
    expect(parseRanges('abc', 5)).toEqual([]);
    expect(formatPageLabel('Page {n} of {total}', 2, 9)).toBe('Page 2 of 9');
  });
  it('watermark adds text on every page (Latin, Cyrillic and Arabic)', async () => {
    const out = await addWatermark(await sample(2), { text: 'POVJERLJIVO Тајно' }, fonts);
    const t = await texts(out);
    expect(t[0]).toContain('POVJERLJIVO'); expect(t[1]).toContain('Тајно');
    const ar = await addWatermark(await sample(1), { text: 'سري' }, fonts);
    expect((await PDFDocument.load(ar)).getPageCount()).toBe(1);
  });
  it('page numbers, header and footer', async () => {
    const out = await addHeaderFooter(await sample(3), { numbers: true, format: '{n} / {total}', header: 'Ugovor', footer: 'Firma d.o.o.' }, fonts);
    const t = await texts(out);
    expect(t[0]).toContain('1 / 3'); expect(t[2]).toContain('3 / 3'); expect(t[1]).toContain('Ugovor'); expect(t[1]).toContain('Firma');
    const skip = await texts(await addHeaderFooter(await sample(2), { numbers: true, format: '{n}', start: 5, skipFirst: true }, fonts));
    expect(skip[0]).not.toContain('5'); expect(skip[1]).toContain('6');
  });
  it('crop sets the crop box, respecting rotation', async () => {
    const out = await PDFDocument.load(await cropPages(await sample(2), { top: 0.1, right: 0, bottom: 0, left: 0.2 }, [0]));
    const b = out.getPage(0).getCropBox();
    expect(Math.round(b.x)).toBe(119); expect(Math.round(b.height)).toBe(758);
    expect(out.getPage(1).getCropBox().width).toBe(595);
    expect(cropToUnrotated({ top: 1, right: 2, bottom: 3, left: 4 }, 90)).toEqual({ left: 1, top: 2, right: 3, bottom: 4 });
  });
  it('extract and split', async () => {
    const s = await sample(5);
    const ex = await extractPages(s, [4, 0]);
    expect(await texts(ex)).toEqual(['Page 5 hello', 'Page 1 hello']);
    const parts = await splitPdf(s, 2);
    expect(parts.length).toBe(3);
    expect((await PDFDocument.load(parts[2])).getPageCount()).toBe(1);
  });
  it('images -> PDF', async () => {
    const out = await PDFDocument.load(await imagesToPdf([{ bytes: PNG, mime: 'image/png', w: 400, h: 300 }, { bytes: PNG, mime: 'image/png', w: 300, h: 400 }], 'a4'));
    expect(out.getPageCount()).toBe(2);
    expect(out.getPage(0).getWidth()).toBeGreaterThan(out.getPage(0).getHeight());
    const fit = await PDFDocument.load(await imagesToPdf([{ bytes: PNG, mime: 'image/png', w: 200, h: 100 }], 'fit'));
    expect(fit.getPage(0).getWidth()).toBe(200);
  });
  it('invisible OCR text is extractable, also on rotated pages', async () => {
    for (const rot of [0, 90]) {
      const s = await sample(1, rot);
      const out = await addInvisibleText(s, 0, [{ text: 'Skenirani', x0: 100, y0: 100, x1: 300, y1: 130 }, { text: 'Ћирилица', x0: 320, y0: 100, x1: 500, y1: 130 }, { text: 'مرحبا', x0: 100, y0: 200, x1: 250, y1: 230 }], rot ? 842 : 595, rot ? 595 : 842, fonts);
      const t = (await texts(out))[0];
      expect(t).toContain('Skenirani'); expect(t).toContain('Ћирилица');
    }
  });
  it('raster pages PDF (redaction output) has no original text', async () => {
    const jpg = new Uint8Array(readFileSync('tests/fixtures/tiny.jpg'));
    const out = await rasterPagesPdf([{ jpg, dw: 595, dh: 842 }]);
    const t = await texts(out);
    expect(t[0].trim()).toBe('');
  });
  it('table and paragraph reconstruction', () => {
    const items = [
      { str: 'Ime', x: 50, y: 100, w: 30, h: 10 }, { str: 'Iznos', x: 200, y: 100, w: 40, h: 10 },
      { str: 'Ana', x: 50, y: 115, w: 25, h: 10 }, { str: '12,50', x: 200, y: 115, w: 35, h: 10 },
      { str: 'Marko', x: 50, y: 130, w: 40, h: 10 }, { str: 'Petrović', x: 93, y: 130, w: 50, h: 10 }, { str: '7', x: 200, y: 130, w: 8, h: 10 },
    ];
    expect(itemsToTable(items)).toEqual([['Ime', 'Iznos'], ['Ana', '12,50'], ['Marko Petrović', '7']]);
    const paras = itemsToParagraphs([{ str: 'Prvi red', x: 50, y: 100, w: 50, h: 10 }, { str: 'nastavak.', x: 50, y: 112, w: 50, h: 10 }, { str: 'Novi pasus', x: 50, y: 160, w: 50, h: 10 }]);
    expect(paras).toEqual(['Prvi red nastavak.', 'Novi pasus']);
  });
});

describe('qpdf (AES-256)', () => {
  it('protects with a password and removes it', async () => {
    const s = await sample(2);
    const enc = await encryptPdf(s, { userPassword: 'tajna123' });
    expect(await needsPassword(enc)).toBe(true);
    expect(await needsPassword(s)).toBe(false);
    await expect(PDFDocument.load(enc)).rejects.toThrow();
    await expect(decryptPdf(enc, 'pogresna')).rejects.toThrow('BAD_PASSWORD');
    const dec = await decryptPdf(enc, 'tajna123');
    expect(await texts(dec)).toEqual(['Page 1 hello', 'Page 2 hello']);
    const opened = await pdfjs.getDocument({ data: enc.slice(), password: 'tajna123' } as any).promise;
    expect(opened.numPages).toBe(2);

  });
  it('optimises without breaking the file', async () => {
    const s = await sample(4);
    const o = await optimizePdf(s);
    expect(o.length).toBeLessThanOrEqual(s.length);
    expect((await PDFDocument.load(o)).getPageCount()).toBe(4);
  });
});

describe('new annotation kinds', () => {
  it('save draws markup, notes, shapes and redaction boxes; notes become real comments', async () => {
    const s = await sample(1);
    const annots: Annot[] = [
      { id: 'a', kind: 'markup', style: 'highlight', rects: [[50, 50, 100, 20]], color: '#facc15' },
      { id: 'b', kind: 'markup', style: 'underline', rects: [[50, 80, 100, 20]], color: '#dc2626' },
      { id: 'c', kind: 'markup', style: 'strike', rects: [[50, 110, 100, 20]], color: '#1d4ed8' },
      { id: 'd', kind: 'note', x: 300, y: 300, text: 'Provjeriti iznos', color: '#facc15' },
      { id: 'e', kind: 'shape', shape: 'rect', x: 10, y: 400, w: 100, h: 50, color: '#dc2626', width: 2 },
      { id: 'f', kind: 'shape', shape: 'ellipse', x: 150, y: 400, w: 100, h: 50, color: '#dc2626', width: 2 },
      { id: 'g', kind: 'shape', shape: 'arrow', x: 300, y: 400, w: 100, h: -50, color: '#dc2626', width: 2 },
      { id: 'h', kind: 'shape', shape: 'line', x: 300, y: 500, w: 100, h: 0, color: '#dc2626', width: 2 },
    ];
    const out = await savePdf({ srcs: [s], pages: [{ src: 0, index: 0, rot: 0 }], pageKeys: ['k'], annots: { k: annots }, fieldValues: {}, font });
    const doc = await pdfjs.getDocument({ data: out.slice() } as any).promise;
    const an = await (await doc.getPage(1)).getAnnotations();
    expect(an.some((a: any) => a.subtype === 'Text' && (a.contentsObj?.str ?? a.contents) === 'Provjeriti iznos')).toBe(true);
  
  });
  it('rotateAnnots handles markup, note and shapes', () => {
    const r = rotateAnnots([
      { id: 'a', kind: 'markup', style: 'highlight', rects: [[10, 20, 30, 5]], color: '#000' },
      { id: 'n', kind: 'note', x: 10, y: 20, text: 'x', color: '#000' },
      { id: 's', kind: 'shape', shape: 'line', x: 10, y: 20, w: 30, h: 0, color: '#000', width: 1 },
    ], 100, 200, 90);
    expect((r[0] as any).rects[0]).toEqual([175, 10, 5, 30]);
    expect([(r[1] as any).x, (r[1] as any).y]).toEqual([180, 10]);
    const sh = r[2] as any; expect([sh.x, sh.y, sh.x + sh.w, sh.y + sh.h]).toEqual([180, 10, 180, 40]);
  });
});
