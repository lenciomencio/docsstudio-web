import { describe, it, expect } from 'vitest';
import { PDFDocument, PDFName, StandardFonts, TextRenderingMode, setTextRenderingMode } from 'pdf-lib';
import { stripPageText } from '../src/core/pdfStrip';
import { splitBuried } from '../src/core/pdfTranslate';

/** Standard fonts come without a width table, so the test adds one (600 per glyph). */
async function page(invisible = false) {
  const d = await PDFDocument.create();
  const font = await d.embedFont(StandardFonts.Helvetica);
  const p = d.addPage([300, 200]);
  if (invisible) p.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
  p.drawText('REMOVE', { x: 50, y: 100, size: 10, font });
  const saved = await PDFDocument.load(await d.save());
  for (const [, o] of saved.context.enumerateIndirectObjects()) {
    const dict = o as any;
    if (dict.get?.(PDFName.of('BaseFont'))) { dict.set(PDFName.of('FirstChar'), saved.context.obj(0)); dict.set(PDFName.of('Widths'), saved.context.obj(Array(256).fill(600))); }
  }
  return PDFDocument.load(await saved.save());
}
const box = { angle: 0, u0: 50, u1: 90, v: 100, size: 10 };
const item = (str: string, x: number, y: number, size: number, width: number) => ({ str, width, transform: [size, 0, 0, size, x, y] });

describe('removing original PDF text', () => {
  it('removes the glyphs inside the box', async () => {
    expect(stripPageText(await page(), 0, [box])).toEqual([6]);
  });
  it('still asks for a cover over invisible OCR text', async () => {
    expect(stripPageText(await page(true), 0, [box])).toEqual([0]);
  });
  it('treats an older layer as buried but keeps a superscript and its base', () => {
    const layers = splitBuried([item('Grundlagen', 50, 100, 10, 60), item('Osnove', 50, 100, 10, 40)]);
    expect(layers.visible.map(i => i.str)).toEqual(['Osnove']);
    const formula = splitBuried([item('K3X t', 50, 100, 10, 30), item('3', 70, 104, 6, 4)]);
    expect(formula.visible).toHaveLength(2);
  });
});
