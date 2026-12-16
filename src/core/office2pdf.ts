// Excel and PowerPoint -> PDF on the device.
import { PDFDocument, PDFFont, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { Engine, displayValue, addr } from './formula';
import type { SheetModel } from './xlsxio';
import { usedRange } from './xlsxio';
import type { Block, PdfFonts } from './docmodel';
import type { Pres } from './pptmodel';
import { hexToRgb, dataUrlBytes } from './pdfops';
import { hasRTL, embedRtlFont, drawRtlText, rtlWidth, RtlFont } from './rtltext';

/** Every sheet becomes a heading and a table (computed values, not formulas). */
export function sheetsToBlocks(sheets: SheetModel[]): Block[] {
  const eng = new Engine(sheets);
  const blocks: Block[] = [];
  for (const s of sheets) {
    const { maxC, maxR } = usedRange(s.cells);
    if (maxC < 0 || maxR < 0) continue;
    if (sheets.length > 1) blocks.push({ kind: 'h2', runs: [{ text: s.name }] });
    const rows: Block['rows'] = [];
    for (let r = 0; r <= maxR; r++) {
      const row = [];
      for (let c = 0; c <= maxC; c++) row.push([{ text: displayValue(eng.get(s.name, addr(c, r))) }]);
      rows.push(row);
    }
    blocks.push({ kind: 'table', runs: [], rows });
  }
  if (!blocks.length) blocks.push({ kind: 'p', runs: [{ text: '' }] });
  return blocks;
}

function wrap(text: string, width: number, size: number, measure: (s: string) => number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const cand = line + word;
      if (line && measure(cand.trimEnd()) > width) { out.push(line.trimEnd()); line = word.trimStart(); }
      else line = cand;
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** Slides -> PDF pages (same aspect ratio, 72 pt per inch): background, text boxes and pictures. */
export async function presToPdf(p: Pres, fonts: PdfFonts): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const reg = await pdf.embedFont(fonts.regular, { subset: true });
  const bold = await pdf.embedFont(fonts.bold, { subset: true });
  let ar: RtlFont | undefined;
  const K = 72, W = p.w * K, H = p.h * K;
  for (const s of p.slides) {
    const page = pdf.addPage([W, H]);
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: hexToRgb(s.bg || '#ffffff') });
    for (const e of s.elements) {
      const x = e.x * K, top = H - e.y * K, w = e.w * K, hh = e.h * K;
      if (e.type === 'image' && e.src) {
        try {
          const { bytes, mime } = dataUrlBytes(e.src);
          const img = mime === 'image/jpeg' ? await pdf.embedJpg(bytes) : await pdf.embedPng(bytes);
          page.drawImage(img, { x, y: top - hh, width: w, height: hh });
        } catch (err) { console.warn(err); }
        continue;
      }
      const text = e.text ?? '';
      if (!text.trim()) continue;
      const size = (e.fontSize ?? 18);
      const rtl = hasRTL(text) && !!fonts.arabic;
      if (rtl && !ar) ar = await embedRtlFont(pdf, fonts.arabic!);
      const font: PDFFont = e.bold ? bold : reg;
      const measure = (t: string) => { try { return rtl ? rtlWidth(ar!, t, size) : font.widthOfTextAtSize(t, size); } catch { return t.length * size * 0.55; } };
      const lines = wrap(text, w - 8, size, measure);
      let y = top - size * 1.05 - 4;
      const color = hexToRgb(e.color || '#111827');
      for (const line of lines) {
        if (y < top - hh - size) break;
        const lw = measure(line);
        const align = e.align ?? (rtl ? 'right' : 'left');
        const lx = align === 'center' ? x + (w - lw) / 2 : align === 'right' ? x + w - 4 - lw : x + 4;
        if (rtl && hasRTL(line)) drawRtlText(page, line, { x: lx, y, size, font: ar!, color });
        else try { page.drawText(line, { x: lx, y, size, font, color }); } catch (err) { console.warn(err); }
        y -= size * 1.2;
      }
    }
  }
  void rgb;
  return pdf.save();
}
