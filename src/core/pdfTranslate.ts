// Layout-preserving PDF translation. Always works on a COPY: the input bytes are never modified.
// Text blocks are read with their coordinates, translated, and written into the original boxes; pictures, logos,
// table lines and everything else on the page stay as they are.
import { PDFDocument, PDFFont, PDFPage, degrees, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { openPdf } from './pdftext';
import { hasRTL, embedRtlFont, drawRtlText, rtlWidth, type RtlFont } from './rtltext';
import type { PdfFonts } from './docmodel';
import { stripPageText, type StripBox } from './pdfStrip';

export const MIN_FONT_PT = 6;
export interface TLine { u: number; v: number; w: number; text: string }
export interface TBlock { page: number; angle: number; size: number; bold: boolean; lines: TLine[]; text: string; buried?: StripBox[] }
export interface Overflow { page: number; original: string; translated: string }
export interface TranslateResult { bytes: Uint8Array; pages: number; blocks: number; translated: number; overflow: Overflow[]; pagesWithoutText: number[] }
/** Returns one translation per input text, in the same order. */
export type Translator = (texts: string[]) => Promise<string[]>;
/** Optional: colour of the paper behind a box, so coloured table cells keep their background. */
export type BgSampler = (page: number, corners: [number, number][]) => Promise<[number, number, number] | null>;

const translatable = (s: string) => {
  const letters = (s.match(/\p{L}/gu) ?? []).length;
  return letters >= 2 && !/^\s*(?:https?:\/\/|www\.)\S+\s*$|^\s*\S+@\S+\s*$|^\s*[A-Z]{2}\d{2}[\d\s]{10,}\s*$/.test(s);
};

type Item = { str: string; transform: number[]; width: number };
const frame = (it: Item): StripBox => {
  const [a, b, c, d, e, f] = it.transform, th = Math.atan2(b, a), cos = Math.cos(th), sin = Math.sin(th);
  const u = e * cos + f * sin;
  return { angle: Math.round((th * 1800) / Math.PI) / 10, u0: u, u1: u + it.width, v: -e * sin + f * cos, size: Math.hypot(c, d) || Math.hypot(a, b) || 1 };
};

/**
 * A page that was translated before holds the old wording under the newer one. An item is buried when later
 * items of a similar size cover more than a third of it; superscripts and footnote marks differ too much in size.
 */
export function splitBuried<T extends Item>(items: T[]): { visible: T[]; buried: StripBox[] } {
  const f = items.map(frame), visible: T[] = [], buried: StripBox[] = [];
  items.forEach((it, i) => {
    const a = f[i];
    let covered = 0;
    if (it.str?.trim() && it.width > 0) for (let j = i + 1; j < items.length; j++) {
      const b = f[j], ratio = b.size / a.size;
      if (!items[j].str?.trim() || b.angle !== a.angle || ratio < 0.75 || ratio > 1.33 || Math.abs(b.v - a.v) > a.size * 0.6) continue;
      covered += Math.max(0, Math.min(a.u1, b.u1) - Math.max(a.u0, b.u0));
    }
    if (covered > it.width * 0.35) buried.push(a); else visible.push(it);
  });
  return { visible, buried };
}

/** Groups the text items of one page into blocks. Coordinates are in a frame rotated with the text (u along, v up). */
export function groupBlocks(items: { str: string; transform: number[]; width: number; bold?: boolean }[], page: number): TBlock[] {
  type Seg = TLine & { size: number; angle: number; bold: boolean };
  const segs: Seg[] = [];
  const src = items.filter(i => i.str?.trim()).map(i => {
    const [a, b, , , e, f] = i.transform;
    const th = Math.atan2(b, a);
    const c = Math.cos(th), s = Math.sin(th);
    return { str: i.str, w: i.width, size: Math.hypot(i.transform[2], i.transform[3]) || Math.hypot(a, b), angle: Math.round((th * 180) / Math.PI * 10) / 10, u: e * c + f * s, v: -e * s + f * c, bold: !!i.bold };
  }).sort((x, y) => x.angle - y.angle || (Math.abs(y.v - x.v) > 1.5 ? y.v - x.v : x.u - y.u));
  for (const it of src) {
    const last = segs[segs.length - 1];
    const gap = last ? it.u - (last.u + last.w) : 0;
    // wide word gaps of justified text: only when the sentence clearly runs on, so table columns stay apart
    const runsOn = !!last && last.bold === it.bold && Math.abs(last.size - it.size) < 0.3 && /[\p{L},]\s*$/u.test(last.text) && /^\s*\p{Ll}/u.test(it.str);
    if (last && last.angle === it.angle && Math.abs(last.v - it.v) <= Math.max(1.5, it.size * 0.3) && Math.abs(last.size - it.size) < it.size * 0.35 && gap > -it.size && gap < it.size * (runsOn ? 1.8 : 1.1)) {
      last.text += (gap > it.size * 0.15 && !/\s$/.test(last.text) && !/^\s/.test(it.str) ? ' ' : '') + it.str;
      last.w = it.u + it.w - last.u;
    } else segs.push({ text: it.str, u: it.u, v: it.v, w: it.w, size: it.size, angle: it.angle, bold: it.bold });
  }
  const blocks: TBlock[] = [];
  for (const s of segs) {
    // continue a paragraph only when the line above clearly runs on; addresses and lists stay separate lines
    const b = blocks.find(k => {
      const p = k.lines[k.lines.length - 1];
      const dv = p.v - s.v;
      return k.angle === s.angle && k.bold === s.bold && Math.abs(k.size - s.size) < 0.6 && Math.abs(k.lines[0].u - s.u) < s.size * 0.6 && dv > s.size * 0.7 && dv < s.size * 1.8
        && (/^\p{Ll}/u.test(s.text.trim()) || (p.text.trim().length >= 45 && !/[:]$/.test(p.text.trim())));
    });
    const line = { u: s.u, v: s.v, w: s.w, text: s.text };
    if (b) b.lines.push(line); else blocks.push({ page, angle: s.angle, size: s.size, bold: s.bold, lines: [line], text: '' });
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
      try {
        await page.getOperatorList();
        for (const it of tc.items) if (it.fontName && !bold.has(it.fontName) && page.commonObjs.has(it.fontName)) { const f = page.commonObjs.get(it.fontName); bold.set(it.fontName, !!f?.bold || /bold|black|heavy/i.test(f?.name ?? '')); }
      } catch { /* bold stays unknown */ }
      const { visible, buried } = splitBuried(tc.items.map((i: any) => ({ ...i, bold: bold.get(i.fontName) })));
      const b = groupBlocks(visible, n);
      // an old layer goes away together with the block painted over it
      for (const old of buried) {
        const owner = b.find(k => k.angle === old.angle && k.lines.some(l => Math.abs(l.v - old.v) <= k.size * 0.8 && old.u0 < l.u + l.w && old.u1 > l.u));
        if (owner) (owner.buried ??= []).push(old);
      }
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

export async function translatePdfLayout(input: Uint8Array, o: { translate: Translator; fonts: PdfFonts; mode?: 'overlay' | 'bilingual'; sampleBg?: BgSampler; onProgress?: (done: number, total: number) => void; annexTitle?: string; pages?: number[] }): Promise<TranslateResult> {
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
  // every block is measured first, so all original glyphs of a page are removed in one pass before drawing
  const jobs: { b: TBlock; paint: (covered: boolean[]) => Promise<void> }[] = [];
  for (const b of todo) {
    const tr = map.get(b.text);
    if (!tr || tr === b.text) continue;
    const page = doc.getPage(b.page - 1);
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
    // room to the right ends at the next block in the same rows, otherwise at the widest text of the page
    let right = Math.max(u1, ...peers.map(p => Math.max(...p.lines.map(l => l.u + l.w))));
    for (const p of peers) for (const l of p.lines) if (l.u >= u1 - 0.5 && l.v <= top + b.size && l.v >= bot - b.size) right = Math.min(right, l.u - b.size * 0.4);
    right = Math.max(right, u1);
    // pictures are not in the text layer: stay as wide as the column (blocks starting at the same left edge)
    const column = peers.filter(p => Math.abs(p.lines[0].u - u0) < b.size * 0.6);
    if (column.length) right = Math.min(right, Math.max(u1, ...column.flatMap(p => p.lines.map(l => l.u + l.w))));
    // room below ends at the next block underneath; one extra line at most
    let floor = bot - b.size * LEAD;
    for (const p of peers) for (const l of p.lines) if (l.v < bot - 1 && l.u < right && l.u + l.w > u0) floor = Math.max(floor, l.v + p.size * 1.05);
    const height = b.size + (top - Math.min(bot, floor));
    const fit = fitText(tr, right - u0, b.size + (top - bot), b.size, m, Math.max(MIN_FONT_PT, b.size * 0.8)) ?? fitText(tr, right - u0, height, b.size, m);
    if (!fit) { overflow.push({ page: b.page, original: b.text, translated: tr }); continue; } // the original text stays visible

    jobs.push({ b, paint: async gone => {
    const th = (b.angle * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
    const at = (u: number, v: number): [number, number] => [u * c - v * s, u * s + v * c];
    const pad = 0.6;
    const first = b.lines[0];
    const bg = (await o.sampleBg?.(b.page, [at(first.u, first.v - b.size * 0.2), at(first.u + first.w, first.v + b.size * 0.8)]).catch(() => null)) ?? [1, 1, 1];
    for (const [i, l] of b.lines.entries()) {
      if (gone[i]) continue; // glyphs removed: nothing to cover, the page background stays untouched
      const [x, y] = at(l.u - pad, l.v - b.size * 0.24);
      page.drawRectangle({ x, y, width: l.w + 2 * pad, height: b.size * 1.08, rotate: degrees(b.angle), color: rgb(bg[0], bg[1], bg[2]) });
    }
    const dark = bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11 < 0.5;
    const color = dark ? rgb(1, 1, 1) : rgb(0.07, 0.07, 0.09);
    fit.lines.forEach((ln, i) => {
      const v = top - i * fit.size * LEAD;
      const [x, y] = at(isR ? Math.max(u0, u1 - rtlWidth(rtl!, ln, fit.size)) : u0, v);
      if (isR) drawRtlText(page, ln, { x, y, size: fit.size, font: rtl!, color, rotate: b.angle });
      else page.drawText(ln, { x, y, size: fit.size, font: font!, color, rotate: degrees(b.angle) });
    });
    translated++;
    } });
  }
  for (const n of new Set(jobs.map(j => j.b.page))) {
    const onPage = jobs.filter(j => j.b.page === n);
    const boxes: StripBox[] = onPage.flatMap(j => j.b.lines.map(l => ({ angle: j.b.angle, u0: l.u, u1: l.u + l.w, v: l.v, size: j.b.size })));
    // old layers go after the visible lines, so the indices of the lines stay unchanged
    const removed = stripPageText(doc, n - 1, [...boxes, ...onPage.flatMap(j => j.b.buried ?? [])]);
    let at = 0;
    for (const j of onPage) await j.paint(j.b.lines.map(() => removed[at++] > 0));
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
export const translatePrompt = (texts: string[], langName: string) =>
  'Translate every numbered text into ' + langName + '. Keep the numbers [[1]], [[2]] and keep marks like ⟦1⟧, all figures, dates and amounts exactly as they are. Be concise so the text fits the same space. Reply only with the numbered translations.\n\n'
  + texts.map((t, i) => '[[' + (i + 1) + ']] ' + t).join('\n');
