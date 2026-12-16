import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import { PDFDocument } from 'pdf-lib';
import { blocksToDocx, blocksToPdf, Block } from '../src/core/docmodel';
import { toXlsxBytes, fromXlsx, toCsv, SheetModel } from '../src/core/xlsxio';
import { presToPptx, pptxToPres, newPres, newSlide } from '../src/core/pptmodel';
import { savePdf, listFields } from '../src/core/pdfops';

const fonts = { regular: new Uint8Array(readFileSync('public/fonts/DejaVuSans.ttf')), bold: new Uint8Array(readFileSync('public/fonts/DejaVuSans-Bold.ttf')) };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVR4nGM8ISf3nwEJMDGgAcICAITGAgtncHskAAAAAElFTkSuQmCC';

async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false, disableFontFace: true }).promise;
  let s = '';
  for (let i = 1; i <= doc.numPages; i++) { const tc = await (await doc.getPage(i)).getTextContent(); s += tc.items.map((it: any) => it.str).join(' ') + '\n'; }
  return s;
}

const blocks: Block[] = [
  { kind: 'h1', runs: [{ text: 'Zahtjev za godišnji odmor' }], align: 'center' },
  { kind: 'p', runs: [{ text: 'Poštovani, ' }, { text: 'molim', b: true }, { text: ' vas ', }, { text: 'čuvajte', i: true }, { text: ' ovo', u: true }], align: 'justify' },
  { kind: 'li', list: 'ul', runs: [{ text: 'Prva stavka' }] },
  { kind: 'li', list: 'ol', listId: 1, runs: [{ text: 'Numerisano jedan' }] },
  { kind: 'li', list: 'ol', listId: 1, runs: [{ text: 'Numerisano dva' }] },
  { kind: 'table', runs: [], rows: [[[{ text: 'Ime' }], [{ text: 'Iznos' }]], [[{ text: 'Đorđe' }], [{ text: '12,50 €' }]]] },
];

describe('format round-trips', () => {
  it('docx: create -> reopen keeps text, headings, bold/italic, lists, tables', async () => {
    const bytes = await blocksToDocx(blocks, 'Test');
    expect(bytes.byteLength).toBeGreaterThan(1000);
    const { value: html } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) }, { styleMap: ['u => u'] });
    expect(html).toContain('<h1>Zahtjev za godišnji odmor</h1>');
    expect(html).toContain('<strong>molim</strong>');
    expect(html).toContain('<em>čuvajte</em>');
    expect(html).toContain('<u> ovo</u>');
    expect(html).toMatch(/<ul><li>Prva stavka<\/li><\/ul>/);
    expect(html).toMatch(/<ol><li>Numerisano jedan<\/li><li>Numerisano dva<\/li><\/ol>/);
    expect(html).toContain('<table>');
    expect(html).toContain('Đorđe');
  });
  it('docx -> pdf export contains Serbian text', async () => {
    const bytes = await blocksToPdf(blocks, fonts);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    const t = await pdfText(bytes);
    for (const w of ['godišnji', 'čuvajte', 'Đorđe', '€']) expect(t).toContain(w);
  });
  it('xlsx: formulas and values survive export/import, csv uses computed values', async () => {
    const sheets: SheetModel[] = [
      { name: 'Troškovi', cells: { A1: 'Stavka', B1: 'Iznos', A2: 'Stan', B2: '850', A3: 'Struja', B3: '62,5', A4: 'Ukupno', B4: '=SUM(B2:B3)', B5: '=AVERAGE(B2:B3)' } },
      { name: 'List2', cells: { A1: '=Troškovi!B4*2' } },
    ];
    const bytes = toXlsxBytes(sheets);
    const back = fromXlsx(bytes);
    expect(back.map(s => s.name)).toEqual(['Troškovi', 'List2']);
    expect(back[0].cells.B4).toBe('=SUM(B2:B3)');
    expect(back[0].cells.B3).toBe('62.5');
    expect(back[1].cells.A1).toBe('=Troškovi!B4*2');
    const wb = XLSX.read(bytes, { type: 'array' });
    expect(wb.Sheets['Troškovi'].B4.v).toBe(912.5); // cached value for Excel/Numbers previews
    expect(wb.Sheets['List2'].A1.v).toBe(1825);
    expect(toCsv(sheets[0], sheets).split('\r\n')[3]).toBe('Ukupno,912.5');
  });
  it('csv import', () => {
    const s = fromXlsx(new TextEncoder().encode('a,b\n1,2\n'), true);
    expect(s[0].cells).toMatchObject({ A1: 'a', B1: 'b', A2: '1', B2: '2' });
  });
  it('pptx: slides, text, colors, background and images survive export/import', async () => {
    const p = newPres();
    const s2 = newSlide(p.w, p.h, 'content');
    s2.bg = '#FDE68A';
    s2.elements[0].text = 'Plan za 2027';
    s2.elements[1].text = 'Prva linija\nDruga linija čćž';
    s2.elements.push({ id: 'img', type: 'image', x: 6, y: 2, w: 2, h: 2, src: PNG });
    p.slides.push(s2);
    const bytes = await presToPptx(p);
    const back = await pptxToPres(bytes);
    expect(back.slides.length).toBe(2);
    expect(back.w).toBeCloseTo(10); expect(back.h).toBeCloseTo(5.625);
    const t1 = back.slides[0].elements.map(e => e.text);
    expect(t1).toContain('Naslov prezentacije');
    const b = back.slides[1];
    expect(b.bg.toUpperCase()).toBe('#FDE68A');
    const texts = b.elements.filter(e => e.type === 'text');
    expect(texts.map(e => e.text)).toEqual(['Plan za 2027', 'Prva linija\nDruga linija čćž']);
    expect(texts[0].fontSize).toBe(32); expect(texts[0].bold).toBe(true);
    expect(texts[0].x).toBeCloseTo(0.5, 1);
    const img = b.elements.find(e => e.type === 'image')!;
    expect(img.src).toMatch(/^data:image\/png;base64,/);
    expect(img.w).toBeCloseTo(2, 1);
  });
  it('pdf: fill form, rotate, delete, reorder, annotate, sign, merge', async () => {
    const mk = async (n: number, label: string, withForm = false) => {
      const d = await PDFDocument.create();
      for (let i = 0; i < n; i++) { const p = d.addPage([595, 842]); p.drawText(label + ' ' + (i + 1), { x: 50, y: 780 }); }
      if (withForm) { const f = d.getForm(); const t = f.createTextField('ime'); t.addToPage(d.getPage(0), { x: 50, y: 700, width: 200, height: 24 }); const c = f.createCheckBox('slazem'); c.addToPage(d.getPage(0), { x: 50, y: 650 }); }
      return d.save();
    };
    const a = await mk(3, 'Dokument A', true), b = await mk(2, 'Dokument B');
    const fields = await listFields([a]);
    expect(fields.map(f => f.name).sort()).toEqual(['ime', 'slazem']);
    // single source: delete page 2, rotate page 3, reorder
    const out1 = await savePdf({
      srcs: [a], pages: [{ src: 0, index: 2, rot: 90 }, { src: 0, index: 0, rot: 0 }], pageKeys: ['k2', 'k0'],
      annots: { k0: [{ id: '1', kind: 'text', x: 50, y: 100, size: 14, text: 'Potpisano čćšđž', color: '#1d4ed8' }, { id: '2', kind: 'ink', strokes: [[[10, 10], [50, 60], [90, 20]]], width: 2, color: '#000000' }, { id: '3', kind: 'highlight', x: 40, y: 50, w: 200, h: 20, color: '#facc15' }, { id: '4', kind: 'image', x: 300, y: 700, w: 120, h: 40, src: PNG }] },
      fieldValues: { '0:ime': 'Dario Perić', '0:slazem': true }, font: fonts.regular,
    });
    const d1 = await PDFDocument.load(out1);
    expect(d1.getPageCount()).toBe(2);
    expect(d1.getPage(0).getRotation().angle).toBe(90);
    expect(d1.getForm().getTextField('ime').getText()).toBe('Dario Perić');
    expect(d1.getForm().getCheckBox('slazem').isChecked()).toBe(true);
    const t1 = await pdfText(out1);
    expect(t1.indexOf('Dokument A 3')).toBeLessThan(t1.indexOf('Dokument A 1'));
    expect(t1).toContain('Potpisano čćšđž');
    // merge two sources
    const out2 = await savePdf({ srcs: [a, b], pages: [{ src: 0, index: 0, rot: 0 }, { src: 1, index: 1, rot: 180 }, { src: 1, index: 0, rot: 0 }], pageKeys: ['x', 'y', 'z'], annots: {}, fieldValues: { '0:ime': 'Spojeno' }, font: fonts.regular });
    const d2 = await PDFDocument.load(out2);
    expect(d2.getPageCount()).toBe(3);
    expect(d2.getPage(1).getRotation().angle).toBe(180);
    const t2 = await pdfText(out2);
    expect(t2).toMatch(/Dokument A 1[\s\S]*Dokument B 2[\s\S]*Dokument B 1/);
    expect(t2).toContain('Spojeno'); // flattened form value
  });
});
