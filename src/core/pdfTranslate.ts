// Layout-preserving PDF translation. Always works on a COPY: the input bytes are never modified.
// Text blocks are read with their coordinates, translated, and written into the original boxes; pictures, logos,
// table lines and everything else on the page stay as they are.
import { PDFDocument, PDFFont, PDFPage, degrees, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { openPdf, pdfjsLib } from './pdftext';
import { hasRTL, embedRtlFont, drawRtlText, rtlWidth, type RtlFont } from './rtltext';
import { stripTextInBoxes, textFillColors, type StripBox } from './pdfStripText';
import type { PdfFonts } from './docmodel';

export const MIN_FONT_PT = 6;
export interface TLine { u: number; v: number; w: number; text: string }
export interface TBlock { page: number; angle: number; size: number; bold: boolean; lines: TLine[]; text: string; strip?: StripBox[]; paint?: number; color?: [number, number, number] }
export interface Overflow { page: number; original: string; translated: string }
export interface TranslateResult { bytes: Uint8Array; pages: number; blocks: number; translated: number; overflow: Overflow[]; pagesWithoutText: number[] }
/** Returns one translation per input text, in the same order. */
export type Translator = (texts: string[]) => Promise<string[]>;
const translatable = (s: string) => {
  const letters = (s.match(/\p{L}/gu) ?? []).length;
  return letters >= 2 && !/^\s*(?:https?:\/\/|www\.)\S+\s*$|^\s*\S+@\S+\s*$|^\s*[A-Z]{2}\d{2}[\d\s]{10,}\s*$/.test(s);
};

type TextItem = { str: string; transform: number[]; width: number; bold?: boolean; paint?: number; color?: [number, number, number] };
const INK: [number, number, number] = [0.07, 0.07, 0.09];
const colorDist = (a: [number, number, number], b: [number, number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const sameInk = (a: [number, number, number], b: [number, number, number]) => colorDist(a, b) < 0.12;

/** Match each text item to the fill colour recorded at its origin in the content stream. */
function withStreamColors<T extends TextItem>(items: T[], paints: { x: number; y: number; color: [number, number, number] }[]): T[] {
  if (!paints.length) return items;
  return items.map(it => {
    const ix = it.transform?.[4] ?? 0, iy = it.transform?.[5] ?? 0;
    let best = paints[0], bestD = Infinity;
    for (const p of paints) {
      const d = Math.abs(p.x - ix) + Math.abs(p.y - iy);
      if (d < bestD) { bestD = d; best = p; }
    }
    return bestD < 1.5 ? { ...it, color: best.color } : it;
  });
}

async function renderPagePixels(page: any, scale: number): Promise<{ ctx: any; vp: any; width: number; height: number } | null> {
  try {
    const vp = page.getViewport({ scale });
    const width = Math.max(1, Math.floor(vp.width)), height = Math.max(1, Math.floor(vp.height));
    let canvas: any;
    if (typeof document !== 'undefined') {
      canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
    } else {
      const load = new Function('s', 'return import(s)') as (s: string) => Promise<any>;
      const { createCanvas } = await load('@napi-rs/canvas');
      canvas = createCanvas(width, height);
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
    return { ctx, vp, width, height };
  } catch { return null; }
}

/** Ink colour of the glyphs as painted on the page. The operator list can report the wrong fill after Q. */
function renderedInk(view: { ctx: any; vp: any; width: number; height: number }, it: TextItem): [number, number, number] | null {
  const tr = it.transform ?? [];
  const size = Math.hypot(tr[2] ?? 0, tr[3] ?? 0) || Math.hypot(tr[0] ?? 0, tr[1] ?? 0) || 1;
  const along = Math.hypot(tr[0] ?? 0, tr[1] ?? 0) || 1;
  const ux = (tr[0] ?? 1) / along, uy = (tr[1] ?? 0) / along;
  const vx = (tr[2] ?? 0) / size, vy = (tr[3] ?? size) / size;
  const width = Math.max(it.width || 0, size * 0.4);
  const pixels: [number, number, number][] = [];
  const stepsX = Math.max(6, Math.min(48, Math.round(width * 1.5)));
  const stepsY = Math.max(5, Math.min(18, Math.round(size * 1.4)));
  for (let iy = 0; iy <= stepsY; iy++) {
    for (let ix = 0; ix <= stepsX; ix++) {
      const u = (ix / stepsX) * width;
      const v = -size * 0.22 + (iy / stepsY) * size * 0.95;
      const px = (tr[4] ?? 0) + ux * u + vx * v;
      const py = (tr[5] ?? 0) + uy * u + vy * v;
      const [cx, cy] = view.vp.convertToViewportPoint(px, py);
      const x = Math.round(cx), y = Math.round(cy);
      if (x < 0 || y < 0 || x >= view.width || y >= view.height) continue;
      const p = view.ctx.getImageData(x, y, 1, 1).data;
      pixels.push([p[0] / 255, p[1] / 255, p[2] / 255]);
    }
  }
  if (pixels.length < 8) return null;
  const counts = new Map<string, number>();
  for (const p of pixels) {
    const key = p.map(v => Math.round(v * 10)).join(',');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let modeKey = '', modeN = 0;
  for (const [k, n] of counts) if (n > modeN) { modeN = n; modeKey = k; }
  const mode = modeKey.split(',').map(v => Number(v) / 10) as [number, number, number];
  const far = pixels.filter(p => colorDist(p, mode) > 0.28).sort((a, b) => colorDist(b, mode) - colorDist(a, mode));
  if (far.length < 4) return null;
  const extreme = far[0];
  const core = far.filter(p => colorDist(p, extreme) < 0.12);
  const ink = [0, 1, 2].map(i => core.reduce((s, p) => s + p[i], 0) / core.length) as [number, number, number];
  if (ink[0] < 0.08 && ink[1] < 0.08 && ink[2] < 0.08) return [0, 0, 0];
  if (ink[0] > 0.94 && ink[1] > 0.94 && ink[2] > 0.94) return [1, 1, 1];
  return ink;
}

/** Keep the stream fill when the rendered glyphs agree; otherwise use the colour that was actually painted. */
async function withRenderedColors<T extends TextItem>(page: any, items: T[]): Promise<T[]> {
  const view = await renderPagePixels(page, 2);
  if (!view) return items;
  return items.map(it => {
    if (!it.str?.trim()) return it;
    const ink = renderedInk(view, it);
    if (!ink) return it;
    if (!it.color || colorDist(it.color, ink) > 0.35) return { ...it, color: ink };
    return it;
  });
}
const itemMetrics = (it: TextItem) => {
  const [a, b, c, d, e, f] = it.transform;
  const size = Math.hypot(c, d) || Math.hypot(a, b) || 1;
  const len = Math.max(it.width, size * 0.3);
  if (Math.abs(b) < 1e-4 && a >= 0) {
    return { x: e, y: f - size * 0.28, w: len, h: size * 1.12, size };
  }
  const th = Math.atan2(b, a), cos = Math.cos(th), sin = Math.sin(th);
  const corners: [number, number][] = [
    [0, -size * 0.28],
    [len, -size * 0.28],
    [0, size * 0.84],
    [len, size * 0.84],
  ].map(([u, v]) => [e + u * cos - v * sin, f + u * sin + v * cos]);
  const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, size };
};
const boxesOverlap = (a: StripBox, b: StripBox) => {
  const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ix <= 0.4 || iy <= 0.4) return false;
  const smaller = Math.min(a.w * a.h, b.w * b.h) || 1;
  return (ix * iy) / smaller > 0.35;
};
/** Later paint covers earlier paint. A re-translated page keeps only the topmost wording. */
export function visibleTextItems<T extends TextItem>(items: T[]): { visible: T[]; hidden: T[] } {
  const boxes = items.map(itemMetrics);
  const hidden = new Set<number>();
  for (let i = 0; i < items.length; i++) {
    if (!items[i].str?.trim()) continue;
    for (let j = i + 1; j < items.length; j++) {
      if (!items[j].str?.trim()) continue;
      if (boxesOverlap(boxes[i], boxes[j])) { hidden.add(i); break; }
    }
  }
  return { visible: items.filter((_, i) => !hidden.has(i)), hidden: items.filter((_, i) => hidden.has(i)) };
}
const lineStripBox = (line: TLine, size: number, angle: number): StripBox => {
  const th = (angle * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
  const corners: [number, number][] = [
    [line.u - 1.2, line.v - size * 0.18],
    [line.u + line.w + 1.2, line.v - size * 0.18],
    [line.u - 1.2, line.v + size * 0.78],
    [line.u + line.w + 1.2, line.v + size * 0.78],
  ].map(([u, v]) => [u * c - v * s, u * s + v * c]);
  const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};
type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];
const mulMat = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const readMat = (args: any): Mat | null => {
  const m = Array.isArray(args) && args.length >= 6 && typeof args[0] === 'number' ? args : args?.[0];
  if (!m) return null;
  return [
    Number(m[0] ?? m.a ?? 1), Number(m[1] ?? m.b ?? 0),
    Number(m[2] ?? m.c ?? 0), Number(m[3] ?? m.d ?? 1),
    Number(m[4] ?? m.e ?? 0), Number(m[5] ?? m.f ?? 0),
  ];
};
/** Rendering modes 3 and 7 paint nothing. OCR layers over photos use them, and must stay untouched. */
async function withoutInvisibleText<T extends { transform: number[] }>(ops: { fnArray: number[]; argsArray: any[] } | null, items: T[]): Promise<T[]> {
  if (!ops) return items;
  try {
    const { OPS } = await pdfjsLib();
    let ctm: Mat = [...IDENT];
    let tm: Mat = [...IDENT];
    let tlm: Mat = [...IDENT];
    let mode = 0, tl = 0;
    const stack: { ctm: Mat; mode: number; tl: number }[] = [];
    const hidden: { x: number; y: number }[] = [];
    const recordIfHidden = () => {
      if (mode !== 3 && mode !== 7) return;
      const m = mulMat(ctm, tm);
      hidden.push({ x: m[4], y: m[5] });
    };
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], args = ops.argsArray[i];
      if (fn === OPS.save) stack.push({ ctm: [...ctm] as Mat, mode, tl });
      else if (fn === OPS.restore) {
        const s = stack.pop();
        if (s) { ctm = s.ctm; mode = s.mode; tl = s.tl; }
      } else if (fn === OPS.transform) {
        const m = readMat(args);
        if (m) ctm = mulMat(ctm, m);
      } else if (fn === OPS.beginText) {
        tm = [...IDENT]; tlm = [...IDENT];
      } else if (fn === OPS.setTextRenderingMode) {
        mode = Number(args?.[0] ?? 0);
      } else if (fn === OPS.setLeading) {
        tl = Number(args?.[0] ?? 0);
      } else if (fn === OPS.setTextMatrix) {
        const m = readMat(args);
        if (m) { tm = m; tlm = [...m] as Mat; }
      } else if (fn === OPS.moveText || fn === OPS.setLeadingMoveText) {
        const tx = Number(args?.[0] ?? 0), ty = Number(args?.[1] ?? 0);
        if (fn === OPS.setLeadingMoveText) tl = -ty;
        tlm = mulMat(tlm, [1, 0, 0, 1, tx, ty]);
        tm = [...tlm] as Mat;
      } else if (fn === OPS.nextLine) {
        tlm = mulMat(tlm, [1, 0, 0, 1, 0, -tl]);
        tm = [...tlm] as Mat;
      } else if (fn === OPS.nextLineShowText || fn === OPS.nextLineSetSpacingShowText) {
        tlm = mulMat(tlm, [1, 0, 0, 1, 0, -tl]);
        tm = [...tlm] as Mat;
        recordIfHidden();
      } else if (fn === OPS.showText || fn === OPS.showSpacedText) {
        recordIfHidden();
      }
    }
    if (!hidden.length) return items;
    return items.filter(it => !hidden.some(h => Math.abs((it.transform?.[4] ?? 0) - h.x) < 0.8 && Math.abs((it.transform?.[5] ?? 0) - h.y) < 0.8));
  } catch { return items; }
}
const attachStripBoxes = (blocks: TBlock[], hidden: TextItem[]) => {
  const hiddenBoxes = hidden.filter(it => it.str?.trim()).map(it => ({ it, box: itemMetrics(it) }));
  for (const b of blocks) {
    const boxes = b.lines.map(l => lineStripBox(l, b.size, b.angle));
    for (const h of hiddenBoxes) if (boxes.some(box => boxesOverlap(box, h.box))) boxes.push(h.box);
    b.strip = boxes;
  }
};

/** Groups the text items of one page into blocks. Coordinates are in a frame rotated with the text (u along, v up). */
export function groupBlocks(items: { str: string; transform: number[]; width: number; bold?: boolean; paint?: number; color?: [number, number, number] }[], page: number): TBlock[] {
  type Seg = TLine & { size: number; angle: number; bold: boolean; paint: number; color: [number, number, number] };
  const segs: Seg[] = [];
  const src = items.filter(i => i.str?.trim()).map((i, idx) => {
    const [a, b, , , e, f] = i.transform;
    const th = Math.atan2(b, a);
    const c = Math.cos(th), s = Math.sin(th);
    return { str: i.str, w: i.width, size: Math.hypot(i.transform[2], i.transform[3]) || Math.hypot(a, b), angle: Math.round((th * 180) / Math.PI * 10) / 10, u: e * c + f * s, v: -e * s + f * c, bold: !!i.bold, paint: i.paint ?? idx, color: i.color ?? INK };
  }).sort((x, y) => x.angle - y.angle || (Math.abs(y.v - x.v) > 1.5 ? y.v - x.v : x.u - y.u));
  for (const it of src) {
    const last = segs[segs.length - 1];
    const gap = last ? it.u - (last.u + last.w) : 0;
    // wide word gaps of justified text: only when the sentence clearly runs on, so table columns stay apart
    const runsOn = !!last && last.bold === it.bold && Math.abs(last.size - it.size) < 0.3 && /[\p{L},]\s*$/u.test(last.text) && /^\s*\p{Ll}/u.test(it.str);
    if (last && last.angle === it.angle && sameInk(last.color, it.color) && Math.abs(last.v - it.v) <= Math.max(1.5, it.size * 0.3) && Math.abs(last.size - it.size) < it.size * 0.35 && gap > -it.size && gap < it.size * (runsOn ? 1.8 : 1.1)) {
      last.text += (gap > it.size * 0.15 && !/\s$/.test(last.text) && !/^\s/.test(it.str) ? ' ' : '') + it.str;
      last.w = it.u + it.w - last.u;
    } else segs.push({ text: it.str, u: it.u, v: it.v, w: it.w, size: it.size, angle: it.angle, bold: it.bold, paint: it.paint, color: it.color });
  }
  const blocks: TBlock[] = [];
  for (const s of segs) {
    // continue a paragraph only when the line above clearly runs on; addresses and lists stay separate lines
    const b = blocks.find(k => {
      const p = k.lines[k.lines.length - 1];
      const dv = p.v - s.v;
      return k.angle === s.angle && k.bold === s.bold && sameInk(k.color ?? INK, s.color) && Math.abs(k.size - s.size) < 0.6 && Math.abs(k.lines[0].u - s.u) < s.size * 0.6 && dv > s.size * 0.7 && dv < s.size * 1.8
        && s.paint >= (k.paint ?? 0)
        && (/^\p{Ll}/u.test(s.text.trim()) || (p.text.trim().length >= 45 && !/[:]$/.test(p.text.trim())));
    });
    const line = { u: s.u, v: s.v, w: s.w, text: s.text };
    if (b) { b.lines.push(line); b.paint = Math.max(b.paint ?? 0, s.paint); } else blocks.push({ page, angle: s.angle, size: s.size, bold: s.bold, lines: [line], text: '', paint: s.paint, color: s.color });
  }
  for (const b of blocks) b.text = b.lines.reduce((t, l) => (/\p{L}-$/u.test(t) && /^\p{Ll}/u.test(l.text.trim()) ? t.slice(0, -1) + l.text.trim() : (t ? t + ' ' : '') + l.text.trim()), '').replace(/\s+/g, ' ').trim();
  return blocks;
}

/** Parses a 1-based page range specification like "1-10, 15", "2 do 5", "current", or "all", clamping out-of-range values safely. */
export function parsePageRange(spec: string, total: number, currentPage = 1): number[] {
  if (total <= 0) return [];
  const cur = Math.min(total, Math.max(1, Math.round(currentPage || 1)));
  const raw = (spec ?? '').trim().toLowerCase();
  if (!raw) return []; // an empty range is never "everything"
  if (raw === 'all' || raw === 'sve' || raw === 'alle') return Array.from({ length: total }, (_, i) => i + 1);
  if (raw === 'current' || raw === 'trenutna' || raw === 'ova' || raw === 'aktuelle') return [cur];
  const norm = raw
    .replace(/\b(?:do|to|bis)\b/g, '-')
    .replace(/[–—]/g, '-')
    .replace(/\s*-\s*/g, '-');
  const out: number[] = [];
  for (const tok of norm.split(/[,;\s]+/).filter(Boolean)) {
    if (tok === 'all' || tok === 'sve' || tok === 'alle') { for (let i = 1; i <= total; i++) out.push(i); continue; }
    if (tok === 'current' || tok === 'trenutna' || tok === 'ova') { out.push(cur); continue; }
    if (tok === 'last' || tok === 'zadnja' || tok === 'letzte') { out.push(total); continue; }
    const m = /^(\d+)(?:-(\d+))?$/.exec(tok);
    if (!m) continue;
    let a = Math.min(total, Math.max(1, Number(m[1])));
    let b = m[2] ? Math.min(total, Math.max(1, Number(m[2]))) : a;
    if (a > b) [a, b] = [b, a];
    for (let i = a; i <= b; i++) out.push(i);
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/**
 * The typed "page range" field. Every part has to be understood and has to exist in the document;
 * an empty or unclear entry gives null, so the caller stops instead of translating something else.
 */
export function parseCustomRange(spec: string, total: number): number[] | null {
  const norm = (spec ?? '').trim().toLowerCase().replace(/\b(?:do|to|bis)\b/g, '-').replace(/[–—]/g, '-').replace(/\s*-\s*/g, '-');
  const toks = norm.split(/[,;\s]+/).filter(Boolean);
  if (!toks.length || total <= 0) return null;
  const out = new Set<number>();
  for (const tok of toks) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(tok);
    if (!m) return null;
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a || a > total) return null;
    for (let i = a; i <= Math.min(b, total); i++) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}

/** [1, 2, 3, 7] -> "1–3, 7" */
export function formatPages(pages: number[], dash = '–'): string {
  const out: string[] = [];
  for (let i = 0; i < pages.length;) {
    let k = i;
    while (k + 1 < pages.length && pages[k + 1] === pages[k] + 1) k++;
    out.push(k > i ? pages[i] + dash + pages[k] : String(pages[i]));
    i = k + 1;
  }
  return out.join(', ');
}

export async function readBlocks(bytes: Uint8Array, pageNums?: number[]): Promise<{ blocks: TBlock[]; pages: number; pagesWithoutText: number[] }> {
  const doc = await openPdf(bytes);
  let colorDoc: PDFDocument | null = null;
  try { colorDoc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false }); } catch { colorDoc = null; }
  const blocks: TBlock[] = [];
  const none: number[] = [];
  const pages = doc.numPages;
  const targets = pageNums
    ? [...new Set(pageNums.map(n => Math.round(n)).filter(n => n >= 1 && n <= pages))].sort((a, b) => a - b)
    : Array.from({ length: pages }, (_, i) => i + 1);
  try {
    for (const n of targets) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      const bold = new Map<string, boolean>();
      let ops: { fnArray: number[]; argsArray: any[] } | null = null;
      try {
        ops = await page.getOperatorList();
        for (const it of tc.items) if (it.fontName && !bold.has(it.fontName) && page.commonObjs.has(it.fontName)) { const f = page.commonObjs.get(it.fontName); bold.set(it.fontName, !!f?.bold || /bold|black|heavy/i.test(f?.name ?? '')); }
      } catch { /* bold stays unknown */ }
      const visibleItems = await withoutInvisibleText(ops, tc.items.map((i: any, paint: number) => ({ ...i, bold: bold.get(i.fontName), paint }))) as TextItem[];
      let paints: { x: number; y: number; color: [number, number, number] }[] = [];
      try { if (colorDoc) paints = textFillColors(colorDoc, n - 1); } catch { paints = []; }
      const items: TextItem[] = await withRenderedColors(page, withStreamColors(visibleItems, paints));
      const { visible, hidden } = visibleTextItems(items);
      const b = groupBlocks(visible, n);
      attachStripBoxes(b, hidden);
      if (!b.length) none.push(n);
      blocks.push(...b);
      page.cleanup();
    }
  } finally { await doc.loadingTask?.destroy?.(); }
  return { blocks, pages, pagesWithoutText: none };
}

type Measure = (s: string, size: number) => number;
/** Word wrap; a word longer than the box is split. */
export function wrapText(text: string, width: number, size: number, m: Measure): string[] {
  const out: string[] = [];
  let line = '';
  for (let word of text.split(/\s+/).filter(Boolean)) {
    if (line && m(line + ' ' + word, size) <= width) { line += ' ' + word; continue; }
    if (line) out.push(line);
    while (word.length > 1 && m(word, size) > width) {
      let n = word.length - 1;
      while (n > 1 && m(word.slice(0, n), size) > width) n--;
      out.push(word.slice(0, n)); word = word.slice(n);
    }
    line = word;
  }
  if (line) out.push(line);
  return out;
}
const LEAD = 1.2;
/** Largest size at which the text fits the box; null when it does not fit even at the readable minimum. */
export function fitText(text: string, width: number, height: number, size: number, m: Measure, min = MIN_FONT_PT): { size: number; lines: string[] } | null {
  const lo = Math.min(size, Math.max(min, size * 0.55));
  for (let s = size; ; s = Math.max(lo, s - 0.25)) {
    const lines = wrapText(text, width, s, m);
    if (s + (lines.length - 1) * s * LEAD <= height + 0.01) return { size: s, lines };
    if (s <= lo) return null;
  }
}

export async function translatePdfLayout(input: Uint8Array, o: { translate: Translator; fonts: PdfFonts; mode?: 'overlay' | 'bilingual'; onProgress?: (done: number, total: number) => void; annexTitle?: string; pages?: number[] }): Promise<TranslateResult> {
  if (o.pages && !o.pages.length) throw new Error('NO_PAGES');
  const original = input.slice(); // private copy: nothing below can reach the caller's bytes
  const { blocks, pages, pagesWithoutText } = await readBlocks(original, o.pages);
  const todo = blocks.filter(b => translatable(b.text));
  const uniq = [...new Set(todo.map(b => b.text))];
  const map = new Map<string, string>();
  o.onProgress?.(0, uniq.length);
  for (let i = 0; i < uniq.length;) {
    let n = 0, len = 0;
    while (i + n < uniq.length && n < 60 && (n === 0 || len + uniq[i + n].length < 5000)) { len += uniq[i + n].length; n++; }
    const part = uniq.slice(i, i + n);
    const res = await o.translate(part);
    part.forEach((t, k) => { const r = (res[k] ?? '').replace(/\s+/g, ' ').trim(); if (r) map.set(t, r); });
    i += n;
    o.onProgress?.(i, uniq.length);
  }

  const doc = await PDFDocument.load(original, { ignoreEncryption: true, updateMetadata: false });
  doc.registerFontkit(fontkit);
  let reg: PDFFont | undefined, boldF: PDFFont | undefined, rtl: RtlFont | undefined;
  const overflow: Overflow[] = [];
  let translated = 0;
  type Pending = { b: TBlock; tr: string; fit: { size: number; lines: string[] }; font?: PDFFont; isR: boolean; u0: number; u1: number; top: number };
  const pending: Pending[] = [];
  for (const b of todo) {
    const tr = map.get(b.text);
    if (!tr || tr === b.text) continue;
    const isR = hasRTL(tr);
    if (isR && !o.fonts.arabic) { overflow.push({ page: b.page, original: b.text, translated: tr }); continue; }
    if (isR) rtl ??= await embedRtlFont(doc, o.fonts.arabic!);
    else if (b.bold) boldF ??= await doc.embedFont(o.fonts.bold, { subset: true });
    else reg ??= await doc.embedFont(o.fonts.regular, { subset: true });
    const font = b.bold ? boldF : reg;
    const m: Measure = isR ? (s, z) => rtlWidth(rtl!, s, z) : (s, z) => font!.widthOfTextAtSize(s, z);

    const u0 = Math.min(...b.lines.map(l => l.u)), u1 = Math.max(...b.lines.map(l => l.u + l.w));
    const top = b.lines[0].v, bot = b.lines[b.lines.length - 1].v;
    const peers = blocks.filter(x => x !== b && x.page === b.page && x.angle === b.angle);
    // Keep the translation inside the source block. A short line must not run across the page.
    let right = u1;
    for (const p of peers) for (const l of p.lines) if (l.u >= u1 - 0.5 && l.v <= top + b.size && l.v >= bot - b.size) right = Math.min(right, l.u - b.size * 0.4);
    right = Math.max(right, u1);
    // room below ends at the next block underneath; one extra line at most
    let floor = bot - b.size * LEAD;
    for (const p of peers) for (const l of p.lines) if (l.v < bot - 1 && l.u < right && l.u + l.w > u0) floor = Math.max(floor, l.v + p.size * 1.05);
    const height = b.size + (top - Math.min(bot, floor));
    // Shrink first so a one-line label stays on one line inside its own width.
    let fit = fitText(tr, right - u0, b.size + (top - bot), b.size, m, MIN_FONT_PT) ?? fitText(tr, right - u0, height, b.size, m);
    // A one-line source stays one line when the replacement is only a little wider than the box.
    if (fit && b.lines.length === 1 && fit.lines.length > 1) {
      let s = b.size;
      while (s > MIN_FONT_PT && m(tr, s) > right - u0) s = Math.max(MIN_FONT_PT, s - 0.25);
      if (m(tr, s) <= right - u0 + b.size * 0.8) fit = { size: s, lines: [tr] };
    }
    if (!fit) { overflow.push({ page: b.page, original: b.text, translated: tr }); continue; } // the original text stays visible
    pending.push({ b, tr, fit, font, isR, u0, u1, top });
  }
  // Remove source glyphs (and any earlier translation painted in the same place) before drawing.
  const stripByPage = new Map<number, StripBox[]>();
  for (const p of pending) {
    const boxes = p.b.strip?.length ? p.b.strip : p.b.lines.map(l => lineStripBox(l, p.b.size, p.b.angle));
    stripByPage.set(p.b.page, [...(stripByPage.get(p.b.page) ?? []), ...boxes]);
  }
  // Buried layers are already attached to the block being replaced. Do not strip the
  // whole page: overflow text and neighbouring dates must stay.
  const pendingBlocks = new Set(pending.map(p => p.b));
  const keepByPage = new Map<number, StripBox[]>();
  for (const b of blocks) {
    if (pendingBlocks.has(b)) continue;
    const boxes = b.lines.map(l => lineStripBox(l, b.size, b.angle));
    keepByPage.set(b.page, [...(keepByPage.get(b.page) ?? []), ...boxes]);
  }
  for (const [pageNo, boxes] of stripByPage) {
    stripTextInBoxes(doc, pageNo - 1, boxes, keepByPage.get(pageNo) ?? []);
  }
  for (const p of pending) {
    const { b, fit, font, isR, u0, u1, top } = p;
    const page = doc.getPage(b.page - 1);
    const th = (b.angle * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
    const at = (u: number, v: number): [number, number] => [u * c - v * s, u * s + v * c];
    // Source glyphs are gone from the stream. Draw the translation in the source fill colour, with no cover rectangle.
    const ink = b.color ?? INK;
    const color = rgb(ink[0], ink[1], ink[2]);
    fit.lines.forEach((ln, i) => {
      const v = top - i * fit.size * LEAD;
      const [x, y] = at(isR ? Math.max(u0, u1 - rtlWidth(rtl!, ln, fit.size)) : u0, v);
      if (isR) drawRtlText(page, ln, { x, y, size: fit.size, font: rtl!, color, rotate: b.angle });
      else page.drawText(ln, { x, y, size: fit.size, font: font!, color, rotate: degrees(b.angle) });
    });
    translated++;
  }
  let bytes = await doc.save();
  const bilingualIndices = o.pages && o.pages.length ? [...new Set(o.pages.map(n => Math.round(n) - 1).filter(i => i >= 0 && i < pages))].sort((a, b) => a - b) : undefined;
  if ((o.mode ?? 'overlay') === 'bilingual') bytes = await bilingual(original, bytes, overflow, o.fonts, o.annexTitle ?? '', bilingualIndices);
  return { bytes, pages, blocks: todo.length, translated, overflow, pagesWithoutText };
}

/** Original on the left, translation on the right; text that did not fit follows in full on extra pages. */
async function bilingual(orig: Uint8Array, trans: Uint8Array, overflow: Overflow[], fonts: PdfFonts, annexTitle: string, pageIndices?: number[]): Promise<Uint8Array> {
  const out = await PDFDocument.create({ updateMetadata: false });
  out.registerFontkit(fontkit);
  const [a, b] = await Promise.all([orig, trans].map(x => PDFDocument.load(x, { ignoreEncryption: true, updateMetadata: false })));
  const n = a.getPageCount();
  const place = async (d: PDFDocument, i: number, page: PDFPage, x: number) => {
    const p = d.getPage(i);
    const r = ((p.getRotation().angle % 360) + 360) % 360;
    const cb = p.getCropBox();
    if (!p.node.Contents()) return; // empty page
    const e = await out.embedPage(p, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height });
    const w = cb.width, h = cb.height;
    const pos = r === 90 ? { x, y: w } : r === 180 ? { x: x + w, y: h } : r === 270 ? { x: x + h, y: 0 } : { x, y: 0 };
    page.drawPage(e, { ...pos, width: w, height: h, rotate: degrees(-r) });
  };
  const indices = pageIndices && pageIndices.length ? pageIndices : Array.from({ length: n }, (_, i) => i);
  for (const i of indices) {
    const p = a.getPage(i), cb = p.getCropBox(), side = p.getRotation().angle % 180 !== 0;
    const w = side ? cb.height : cb.width, h = side ? cb.width : cb.height;
    const page = out.addPage([w * 2, h]);
    await place(a, i, page, 0);
    await place(b, i, page, w);
    page.drawLine({ start: { x: w, y: 0 }, end: { x: w, y: h }, thickness: 0.7, color: rgb(0.7, 0.7, 0.75) });
  }
  if (overflow.length) {
    const { blocksToPdf } = await import('./docmodel');
    const annex = await PDFDocument.load(await blocksToPdf([
      ...(annexTitle ? [{ kind: 'h2' as const, runs: [{ text: annexTitle }] }] : []),
      ...overflow.flatMap((v, i) => [{ kind: 'p' as const, runs: [{ text: i + 1 + '. (' + v.page + ') ' + v.original, i: true }] }, { kind: 'p' as const, rtl: hasRTL(v.translated), runs: [{ text: v.translated }] }]),
    ], fonts));
    for (const p of await out.copyPages(annex, annex.getPageIndices())) out.addPage(p);
  }
  return out.save();
}

/** Continuing in an already translated copy keeps its name instead of stacking suffixes. */
export const translatedName = (name: string) => name.replace(/\.pdf$/i, '').replace(/(?:_translated)+$/i, '') + '_translated';

/** Reads numbered lines "[[3]] text" from an AI reply. Missing numbers come back empty, so the original text stays. */
export function parseNumbered(reply: string, n: number): string[] {
  const out = Array<string>(n).fill('');
  const re = /\[\[\s*(\d+)\s*\]\]\s*([\s\S]*?)(?=\[\[\s*\d+\s*\]\]|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(reply)) !== null) { const i = Number(m[1]) - 1; if (i >= 0 && i < n) out[i] = m[2].trim(); }
  return out;
}
const isSerbian = (langName: string) => /srpski|serbian|српски/i.test(langName);
const serbianLatin = (langName: string) => isSerbian(langName) && /ijekavica|latinica|latin|srpski \(ijekav/i.test(langName) && !/ćiril|ciril|cyril|ћирил/i.test(langName);
const serbianCyrillic = (langName: string) => isSerbian(langName) && /ćiril|ciril|cyril|ћирил/i.test(langName);
export const translatePrompt = (texts: string[], langName: string) => {
  let rules = 'Translate every numbered text into ' + langName + '. Keep the numbers [[1]], [[2]] and keep marks like ⟦1⟧, all figures, dates and amounts exactly as they are. Be concise so the text fits the same space. Reply only with the numbered translations.';
  if (serbianLatin(langName)) {
    rules += ' Write Serbian ijekavian (ijekavica) in Latin script. Use ijekavian forms such as mlijeko, vrijeme, djeca, promjena, njemački, rješenje, vidjeti. Do not use ekavian (mleko, vreme, promena, nemački, rešenje, videti). Do not use Croatian-only wording where Serbian differs: write hiljada not tisuća, sedmica or nedjelja not tjedan, tačno not točno, preduzeće not tvrtka, voz not vlak, and similarly for other Serbian vs Croatian pairs.';
  } else if (serbianCyrillic(langName)) {
    rules += ' Write Serbian ijekavian (ијекавица) in Cyrillic script. Do not use ekavian forms and do not use Croatian-only wording where Serbian differs.';
  }
  return rules + '\n\n' + texts.map((t, i) => '[[' + (i + 1) + ']] ' + t).join('\n');
};
