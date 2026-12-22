// Whole-document PDF tools (pdf-lib based, run on the device): watermark, page numbers / header-footer,
// crop, extract/split, images -> PDF, invisible OCR text layer, PDF text -> table/paragraphs.
import { PDFDocument, PDFFont, PDFPage, degrees, rgb, StandardFonts, pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize, setTextMatrix, showText, setTextRenderingMode, TextRenderingMode, PDFName, PDFString, PDFHexString } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { hexToRgb } from './pdfops';
import { hasRTL, embedRtlFont, drawRtlText, rtlWidth, RtlFont } from './rtltext';

export interface Fonts { regular?: Uint8Array; arabic?: Uint8Array }

async function load(bytes: Uint8Array) { return PDFDocument.load(bytes, { ignoreEncryption: true }); }

/** Font helper: DejaVu for Latin/Cyrillic, Noto Arabic (shaped) for RTL text. */
async function fontsFor(doc: PDFDocument, f: Fonts) {
  let reg: PDFFont;
  if (f.regular) { doc.registerFontkit(fontkit); reg = await doc.embedFont(f.regular, { subset: true }); }
  else reg = await doc.embedFont(StandardFonts.Helvetica);
  let rtl: RtlFont | undefined;
  const rtlFont = async () => { if (!rtl && f.arabic) rtl = await embedRtlFont(doc, f.arabic); return rtl; };
  return { reg, rtlFont };
}

/** Maps display coordinates (top-left origin, page as shown after rotation R) to PDF user space. */
export function displayMapper(page: PDFPage, R: number) {
  const box = page.getCropBox();
  const W = box.width, H = box.height, ox = box.x, oy = box.y;
  const dw = R % 180 ? H : W, dh = R % 180 ? W : H;
  const map = (X: number, Y: number): [number, number] => {
    switch (R) {
      case 90: return [ox + Y, oy + X];
      case 180: return [ox + W - X, oy + Y];
      case 270: return [ox + W - Y, oy + H - X];
      default: return [ox + X, oy + H - Y];
    }
  };
  return { map, dw, dh };
}
const rotOf = (p: PDFPage) => ((p.getRotation().angle % 360) + 360) % 360;

async function drawLabel(page: PDFPage, text: string, o: { x: number; y: number; size: number; color: ReturnType<typeof rgb>; rotate: number; opacity?: number }, F: Awaited<ReturnType<typeof fontsFor>>) {
  if (hasRTL(text)) { const rf = await F.rtlFont(); if (rf) { drawRtlText(page, text, { x: o.x, y: o.y, size: o.size, font: rf, color: o.color, rotate: o.rotate }); return; } }
  page.drawText(text, { x: o.x, y: o.y, size: o.size, font: F.reg, color: o.color, rotate: degrees(o.rotate), opacity: o.opacity });
}
async function textWidth(text: string, size: number, F: Awaited<ReturnType<typeof fontsFor>>) {
  if (hasRTL(text)) { const rf = await F.rtlFont(); if (rf) return rtlWidth(rf, text, size); }
  try { return F.reg.widthOfTextAtSize(text, size); } catch { return text.length * size * 0.55; }
}

export interface WatermarkOpts { text: string; size?: number; opacity?: number; color?: string; angle?: number; pages?: number[] }
export async function addWatermark(bytes: Uint8Array, o: WatermarkOpts, fonts: Fonts = {}): Promise<Uint8Array> {
  const doc = await load(bytes);
  const F = await fontsFor(doc, fonts);
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    if (o.pages && !o.pages.includes(i)) continue;
    const page = pages[i], R = rotOf(page);
    const { map, dw, dh } = displayMapper(page, R);
    const size = o.size ?? Math.round(Math.min(dw, dh) / 9);
    const angle = o.angle ?? 45;
    const w = await textWidth(o.text, size, F);
    // centre of the text in display space, then the text runs along "angle" (counter-clockwise on screen)
    const a = (angle * Math.PI) / 180;
    const sx = dw / 2 - (Math.cos(a) * w) / 2 + (Math.sin(a) * size * 0.35);
    const sy = dh / 2 + (Math.sin(a) * w) / 2 + (Math.cos(a) * size * 0.35);
    const [x, y] = map(sx, sy);
    const color = hexToRgb(o.color ?? '#9ca3af');
    const rotate = angle + R;
    if (hasRTL(o.text)) await drawLabel(page, o.text, { x, y, size, color, rotate }, F);
    else page.drawText(o.text, { x, y, size, font: F.reg, color, rotate: degrees(rotate), opacity: o.opacity ?? 0.3 });
  }
  return doc.save();
}

export type Pos = 'tl' | 'tc' | 'tr' | 'bl' | 'bc' | 'br';
export interface HeaderFooterOpts { numbers?: boolean; numberPos?: Pos; format?: string; start?: number; header?: string; footer?: string; size?: number; color?: string; skipFirst?: boolean }
export function formatPageLabel(fmt: string, n: number, total: number) { return fmt.replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(total)); }
export async function addHeaderFooter(bytes: Uint8Array, o: HeaderFooterOpts, fonts: Fonts = {}): Promise<Uint8Array> {
  const doc = await load(bytes);
  const F = await fontsFor(doc, fonts);
  const pages = doc.getPages();
  const total = pages.length + (o.start ?? 1) - 1;
  for (let i = 0; i < pages.length; i++) {
    if (o.skipFirst && i === 0) continue;
    const page = pages[i], R = rotOf(page);
    const { map, dw, dh } = displayMapper(page, R);
    const size = o.size ?? Math.max(8, Math.round(dw / 60));
    const margin = Math.max(16, dh * 0.03);
    const color = hexToRgb(o.color ?? '#374151');
    const put = async (text: string, pos: Pos) => {
      if (!text) return;
      const w = await textWidth(text, size, F);
      const X = pos[1] === 'l' ? margin : pos[1] === 'c' ? (dw - w) / 2 : dw - margin - w;
      const Y = pos[0] === 't' ? margin + size * 0.8 : dh - margin;
      const [x, y] = map(X, Y);
      await drawLabel(page, text, { x, y, size, color, rotate: R }, F);
    };
    if (o.header) await put(o.header, 'tc');
    if (o.footer) await put(o.footer, o.numbers && (o.numberPos ?? 'bc') === 'bc' ? 'bl' : 'bc');
    if (o.numbers) await put(formatPageLabel(o.format ?? '{n} / {total}', i + (o.start ?? 1), total), o.numberPos ?? 'bc');
  }
  return doc.save();
}

/** Crop margins are fractions (0..0.45) of the displayed page: top/right/bottom/left as the user sees it. */
export interface CropMargins { top: number; right: number; bottom: number; left: number }
export function cropToUnrotated(m: CropMargins, R: number): CropMargins {
  // returns margins on the unrotated page: top = high y, bottom = low y, left = low x, right = high x
  switch (R) {
    case 90: return { left: m.top, top: m.right, right: m.bottom, bottom: m.left };
    case 180: return { bottom: m.top, left: m.right, top: m.bottom, right: m.left };
    case 270: return { right: m.top, bottom: m.right, left: m.bottom, top: m.left };
    default: return m;
  }
}
export const cropPages = (bytes: Uint8Array, m: CropMargins, pages?: number[]) => cropEach(bytes, i => pages && !pages.includes(i) ? null : m);
/** Crops each listed page (zero-based) to its own box, given in fractions of the page as displayed. */
export const cropPageBoxes = (bytes: Uint8Array, boxes: Map<number, { x: number; y: number; w: number; h: number }>) => cropEach(bytes, i => {
  const b = boxes.get(i);
  return b ? { left: b.x, top: b.y, right: 1 - b.x - b.w, bottom: 1 - b.y - b.h } : null;
});
async function cropEach(bytes: Uint8Array, marginsOf: (i: number) => CropMargins | null): Promise<Uint8Array> {
  const doc = await load(bytes);
  doc.getPages().forEach((page, i) => {
    const m = marginsOf(i);
    if (!m) return;
    const u = cropToUnrotated(m, rotOf(page));
    const b = page.getCropBox();
    const x = b.x + b.width * u.left, y = b.y + b.height * u.bottom;
    const w = b.width * (1 - u.left - u.right), hh = b.height * (1 - u.top - u.bottom);
    if (w < 10 || hh < 10) return;
    page.setCropBox(x, y, w, hh);
    page.setTrimBox(x, y, w, hh);
  });
  return doc.save();
}

/** "1-3, 5, 8-" -> zero-based indices (in order, de-duplicated). */
export function parseRanges(spec: string, total: number): number[] {
  const out: number[] = [];
  for (const part of spec.split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d*)\s*[-–]\s*(\d*)$/.exec(part);
    let a: number, b: number;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : total; }
    else if (/^\d+$/.test(part)) a = b = +part;
    else continue;
    if (a > b) [a, b] = [b, a];
    for (let i = Math.max(1, a); i <= Math.min(total, b); i++) if (!out.includes(i - 1)) out.push(i - 1);
  }
  return out;
}

export async function extractPages(bytes: Uint8Array, indices: number[]): Promise<Uint8Array> {
  const src = await load(bytes);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  copied.forEach(p => out.addPage(p));
  return out.save();
}
/** Split into chunks of "every" pages, or by explicit range groups like "1-3; 4-6". */
export async function splitPdf(bytes: Uint8Array, every: number): Promise<Uint8Array[]> {
  const src = await load(bytes);
  const n = src.getPageCount(), parts: Uint8Array[] = [];
  for (let i = 0; i < n; i += Math.max(1, every)) parts.push(await extractPages(bytes, Array.from({ length: Math.min(every, n - i) }, (_, k) => i + k)));
  return parts;
}

export interface ImgInput { bytes: Uint8Array; mime: string; w: number; h: number }
/** Each image becomes a page: 'fit' = page has the image size (max 842pt long side), 'a4' = image centred on A4 with margins. */
export async function imagesToPdf(imgs: ImgInput[], size: 'fit' | 'a4' = 'a4'): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const im of imgs) {
    const img = im.mime === 'image/png' ? await doc.embedPng(im.bytes) : await doc.embedJpg(im.bytes);
    if (size === 'fit') {
      const s = Math.min(1, 842 / Math.max(im.w, im.h)) || 1;
      const page = doc.addPage([im.w * s, im.h * s]);
      page.drawImage(img, { x: 0, y: 0, width: im.w * s, height: im.h * s });
    } else {
      const land = im.w > im.h;
      const [PW, PH] = land ? [841.89, 595.28] : [595.28, 841.89];
      const M = 24, s = Math.min((PW - 2 * M) / im.w, (PH - 2 * M) / im.h);
      const page = doc.addPage([PW, PH]);
      page.drawImage(img, { x: (PW - im.w * s) / 2, y: (PH - im.h * s) / 2, width: im.w * s, height: im.h * s });
    }
  }
  return doc.save();
}

/** Builds a PDF whose pages are images (used for redaction and strong compression): each page dw x dh points. */
export async function rasterPagesPdf(pages: { jpg: Uint8Array; dw: number; dh: number; words?: OcrWord[]; imgW?: number; imgH?: number }[], fonts: Fonts = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const p of pages) {
    const img = await doc.embedJpg(p.jpg);
    const page = doc.addPage([p.dw, p.dh]);
    page.drawImage(img, { x: 0, y: 0, width: p.dw, height: p.dh });
  }
  let bytes = await doc.save();
  for (let i = 0; i < pages.length; i++) if (pages[i].words?.length) bytes = await addInvisibleText(bytes, i, pages[i].words!, pages[i].imgW!, pages[i].imgH!, fonts);
  return bytes;
}

export interface OcrWord { text: string; x0: number; y0: number; x1: number; y1: number }
/**
 * Adds OCR words as invisible (render mode 3) text so the page becomes searchable and copyable.
 * Word boxes are in pixels of an image of the page as displayed (imgW x imgH), i.e. after rotation.
 */
export async function addInvisibleText(bytes: Uint8Array, pageIndex: number, words: OcrWord[], imgW: number, imgH: number, fonts: Fonts = {}, extraRot = 0): Promise<Uint8Array> {
  const doc = await load(bytes);
  const page = doc.getPage(pageIndex);
  const R = (rotOf(page) + extraRot) % 360;
  const { map, dw, dh } = displayMapper(page, R);
  const sx = dw / imgW, sy = dh / imgH;
  doc.registerFontkit(fontkit);
  const reg = fonts.regular ? await doc.embedFont(fonts.regular, { subset: true }) : await doc.embedFont(StandardFonts.Helvetica);
  let ar: PDFFont | undefined;
  // unit vectors of display +x and display "up" in PDF space
  const o = map(0, 0), ux = map(1, 0), uy = map(0, -1);
  const vx: [number, number] = [ux[0] - o[0], ux[1] - o[1]], vu: [number, number] = [uy[0] - o[0], uy[1] - o[1]];
  const ops: any[] = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
  const keys = new Map<PDFFont, PDFName>();
  const keyOf = (f: PDFFont) => { let k = keys.get(f); if (!k) { k = page.node.newFontDictionary(f.name, f.ref); keys.set(f, k); } return k; };
  for (const wd of words) {
    const text = wd.text.replace(/[\u0000-\u001F]/g, '').trim();
    if (!text) continue;
    let font = reg;
    if (hasRTL(text) && fonts.arabic) { ar ??= await doc.embedFont(fonts.arabic, { subset: true }); font = ar; }
    const X = wd.x0 * sx, Y1 = wd.y1 * sy, w = (wd.x1 - wd.x0) * sx, hgt = (wd.y1 - wd.y0) * sy;
    if (w <= 0 || hgt <= 0) continue;
    const size = Math.max(1, hgt * 0.9);
    let enc;
    try { enc = font.encodeText(text + ' '); } catch { continue; }
    let natural = 0;
    try { natural = font.widthOfTextAtSize(text + ' ', size); } catch { natural = text.length * size * 0.5; }
    const hs = natural > 0 ? w / natural : 1;
    const [ex, ey] = map(X, Y1 - hgt * 0.15);
    ops.push(setFontAndSize(keyOf(font), size), setTextMatrix(vx[0] * hs, vx[1] * hs, vu[0], vu[1], ex, ey), showText(enc));
  }
  ops.push(endText(), popGraphicsState());
  page.pushOperators(...ops);
  return doc.save();
}

/** Adds a real PDF comment (sticky note) annotation that other readers show as a note icon. */
export function addNoteAnnotation(doc: PDFDocument, page: PDFPage, x: number, y: number, text: string, color: [number, number, number]) {
  const annot = doc.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [x, y - 20, x + 20, y], Contents: PDFHexString.fromText(text), Name: 'Comment',
    C: color, F: 4, Open: false, T: PDFString.of('DocsStudio'),
  });
  page.node.addAnnot(doc.context.register(annot));
}

export interface TItem { str: string; x: number; y: number; w: number; h: number }
/** Groups text items (top-left coordinates) into lines. */
export function groupLines(items: TItem[]): TItem[][] {
  const sorted = items.filter(i => i.str.trim()).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: TItem[][] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last[0].y - it.y) <= Math.max(2, Math.min(last[0].h, it.h) * 0.5)) last.push(it);
    else lines.push([it]);
  }
  lines.forEach(l => l.sort((a, b) => a.x - b.x));
  return lines;
}
/** Best-effort table detection: splits each line into cells at large horizontal gaps and aligns cells to column starts. */
export function itemsToTable(items: TItem[]): string[][] {
  const lines = groupLines(items);
  const rowsCells: { x: number; text: string }[][] = lines.map(l => {
    const cells: { x: number; text: string; end: number }[] = [];
    for (const it of l) {
      const c = cells[cells.length - 1];
      const gap = c ? it.x - c.end : Infinity;
      if (c && gap < Math.max(it.h, 4) * 1.2) { c.text += (gap > it.h * 0.15 ? ' ' : '') + it.str; c.end = it.x + it.w; }
      else cells.push({ x: it.x, text: it.str, end: it.x + it.w });
    }
    return cells.map(c => ({ x: c.x, text: c.text.trim() }));
  });
  // column anchors from all cell starts
  const xs = rowsCells.flat().map(c => c.x).sort((a, b) => a - b);
  const cols: number[] = [];
  for (const x of xs) if (!cols.length || x - cols[cols.length - 1] > 12) cols.push(x);
  return rowsCells.map(row => {
    const out: string[] = Array(cols.length).fill('');
    for (const c of row) {
      let k = 0;
      for (let j = 0; j < cols.length; j++) if (c.x >= cols[j] - 6) k = j;
      out[k] = out[k] ? out[k] + ' ' + c.text : c.text;
    }
    while (out.length && !out[out.length - 1]) out.pop();
    return out;
  });
}
/** Lines -> paragraphs (joins lines that continue the previous one). */
export function itemsToParagraphs(items: TItem[]): string[] {
  const lines = groupLines(items);
  const paras: string[] = [];
  let prevY = -1, prevH = 0;
  for (const l of lines) {
    const text = l.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const gap = prevY < 0 ? 0 : l[0].y - prevY;
    if (paras.length && gap < prevH * 1.8) paras[paras.length - 1] += ' ' + text;
    else paras.push(text);
    prevY = l[0].y; prevH = l[0].h || 10;
  }
  return paras;
}
