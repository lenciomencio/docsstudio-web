// v7.2.12: text of a PDF page as it is VISIBLE on screen, for "Čitaj naglas".
//
// DocsStudio translates a PDF by painting an opaque rectangle over each original line and drawing the
// translation on top. The original (e.g. German) text stays inside the PDF, so page.getTextContent()
// returns the hidden original AND the visible translation. Reading that aloud mixes both languages.
// This helper walks the page's operator list, finds filled areas painted AFTER a piece of text that
// cover it, and drops those hidden pieces. Text that is merely invisible (render mode 3, e.g. the OCR
// layer of a scan) is kept, because it is the only text of that page.

export interface PdfTextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
}

interface Run { order: number; str: string; x: number; y: number; box: Box; hidden: boolean }
interface Box { x0: number; y0: number; x1: number; y1: number }
interface Fill extends Box { order: number }

type M = [number, number, number, number, number, number];

const mul = (m: M, n: ArrayLike<number>): M => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const boxOf = (pts: [number, number][]): Box => ({
  x0: Math.min(...pts.map(p => p[0])), x1: Math.max(...pts.map(p => p[0])),
  y0: Math.min(...pts.map(p => p[1])), y1: Math.max(...pts.map(p => p[1])),
});
function overlaps(a: Box, b: Box): boolean {
  const ix = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const iy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (ix <= 0 || iy <= 0) return false;
  const aw = a.x1 - a.x0, ah = a.y1 - a.y0;
  return ix / aw >= 0.3 && iy / ah >= 0.4;
}
const norm = (s: string) => s.replace(/\s+/g, '');

/** Minimal subset of pdf.js OPS used here (values are stable in pdf.js). */
export interface OpsLike { [k: string]: number }

/** Collects painted text runs (with paint order) and filled areas from a pdf.js operator list. */
export function collectPaintedText(opList: { fnArray: number[]; argsArray: any[] }, OPS: OpsLike): { runs: Run[]; fills: Fill[] } {
  const runs: Run[] = [];
  const fills: Fill[] = [];
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const stack: { ctm: M; alpha: number }[] = [];
  let fillAlpha = 1;
  let tm: M = [1, 0, 0, 1, 0, 0], tlm: M = tm;
  let fontSize = 1, leading = 0, charSp = 0, wordSp = 0, hscale = 1, rise = 0, renderMode = 0;
  const fillOps = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke].filter(x => x != null));

  const show = (glyphs: any[], order: number) => {
    if (!Array.isArray(glyphs)) return;
    const m = mul(ctm, tm);
    let w = 0;
    let str = '';
    for (const g of glyphs) {
      if (typeof g === 'number') { w -= (g / 1000) * fontSize * hscale; continue; }
      if (!g || typeof g !== 'object') continue;
      const gw = ((g.width || 0) / 1000) * fontSize;
      const extra = charSp + (g.isSpace ? wordSp : 0);
      w += (gw + extra) * hscale;
      str += g.unicode ?? '';
    }
    const fs = fontSize;
    const box = boxOf([apply(m, 0, rise - 0.22 * fs), apply(m, w, rise - 0.22 * fs), apply(m, w, rise + 0.78 * fs), apply(m, 0, rise + 0.78 * fs)]);
    runs.push({ order, str, x: m[4], y: m[5], box, hidden: false });
    tm = mul(tm, [1, 0, 0, 1, w, 0]);
  };

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i], a = opList.argsArray[i] ?? [];
    const order = i;
    switch (fn) {
      case OPS.save: stack.push({ ctm, alpha: fillAlpha }); break;
      case OPS.restore: { const s = stack.pop(); if (s) { ctm = s.ctm; fillAlpha = s.alpha; } break; }
      case OPS.transform: ctm = mul(ctm, a); break;
      case OPS.paintFormXObjectBegin: stack.push({ ctm, alpha: fillAlpha }); if (a[0]) ctm = mul(ctm, a[0]); break;
      case OPS.paintFormXObjectEnd: { const s = stack.pop(); if (s) { ctm = s.ctm; fillAlpha = s.alpha; } break; }
      case OPS.beginGroup: {
        stack.push({ ctm, alpha: fillAlpha });
        const g = a[0];
        if (g?.matrix) ctm = mul(ctm, g.matrix);
        if (typeof g?.opacity === 'number') fillAlpha *= g.opacity;
        break;
      }
      case OPS.endGroup: { const s = stack.pop(); if (s) { ctm = s.ctm; fillAlpha = s.alpha; } break; }
      case OPS.setGState: {
        for (const [k, v] of (a[0] ?? []) as [string, any][]) if (k === 'ca' && typeof v === 'number') fillAlpha = v;
        break;
      }
      case OPS.setFillTransparent: fillAlpha = 0; break;
      case OPS.beginText: tm = tlm = [1, 0, 0, 1, 0, 0]; break;
      case OPS.setFont: fontSize = Math.abs(a[1]) || 1; break;
      case OPS.setTextMatrix: { const t = a[0]; tm = tlm = [t[0], t[1], t[2], t[3], t[4], t[5]]; break; }
      case OPS.moveText: tlm = mul(tlm, [1, 0, 0, 1, a[0], a[1]]); tm = tlm; break;
      case OPS.setLeading: leading = a[0]; break;
      case OPS.setLeadingMoveText: leading = -a[1]; tlm = mul(tlm, [1, 0, 0, 1, a[0], a[1]]); tm = tlm; break;
      case OPS.nextLine: tlm = mul(tlm, [1, 0, 0, 1, 0, -leading]); tm = tlm; break;
      case OPS.setCharSpacing: charSp = a[0]; break;
      case OPS.setWordSpacing: wordSp = a[0]; break;
      case OPS.setHScale: hscale = a[0] / 100; break;
      case OPS.setTextRise: rise = a[0]; break;
      case OPS.setTextRenderingMode: renderMode = a[0]; break;
      case OPS.nextLineShowText:
      case OPS.nextLineSetSpacingShowText:
        if (fn === OPS.nextLineSetSpacingShowText) { wordSp = a[0]; charSp = a[1]; }
        tlm = mul(tlm, [1, 0, 0, 1, 0, -leading]); tm = tlm;
        show(fn === OPS.nextLineSetSpacingShowText ? a[2] : a[0], order);
        break;
      case OPS.showText:
      case OPS.showSpacedText:
        show(a[0], order);
        break;
      case OPS.constructPath: {
        if (!fillOps.has(a[0]) || fillAlpha < 0.85) break;
        const bb = a[2];
        if (!bb || bb.length < 4 || !Number.isFinite(bb[0] + bb[1] + bb[2] + bb[3])) break;
        fills.push({ order, ...boxOf([apply(ctm, bb[0], bb[1]), apply(ctm, bb[2], bb[1]), apply(ctm, bb[2], bb[3]), apply(ctm, bb[0], bb[3])]) });
        break;
      }
      case OPS.rectangle: {
        // Older pdf.js emitted rectangles separately; harmless if never used.
        break;
      }
      default: break;
    }
  }
  void renderMode;

  // A run is hidden when a filled area painted after it covers (almost) all of its box, and that
  // area is not enormously larger than the text line (a full-page background painted later is not a cover).
  for (const r of runs) {
    if (!r.str.trim()) continue;
    const w = r.box.x1 - r.box.x0, h = r.box.y1 - r.box.y0;
    if (w <= 0 || h <= 0) continue;
    for (const f of fills) {
      if (f.order <= r.order) continue;
      const ix = Math.min(r.box.x1, f.x1) - Math.max(r.box.x0, f.x0);
      const iy = Math.min(r.box.y1, f.y1) - Math.max(r.box.y0, f.y0);
      if (ix <= 0 || iy <= 0) continue;
      if (ix / w < 0.8 || iy / h < 0.6) continue;
      const fh = f.y1 - f.y0;
      if (fh > h * 4 && (f.x1 - f.x0) > w * 1.5) continue;
      r.hidden = true;
      break;
    }
  }
  return { runs, fills };
}

/**
 * Marks which getTextContent() items are hidden under later painted covers.
 * Items are matched to painted runs by position (and text), in paint order.
 */
export function hiddenTextItems(items: readonly PdfTextItemLike[], runs: readonly Run[]): boolean[] {
  const hidden = items.map(() => false);
  if (!runs.some(r => r.hidden)) return hidden;
  const used = new Set<number>();
  let cursor = 0;
  items.forEach((it, idx) => {
    if (typeof it.str !== 'string' || !it.str.trim() || !it.transform) return;
    const x = it.transform[4], y = it.transform[5];
    const want = norm(it.str);
    let best = -1;
    // Prefer the next unused run in paint order; otherwise search all unused runs at that position.
    for (let pass = 0; pass < 2 && best < 0; pass++) {
      const from = pass === 0 ? cursor : 0;
      for (let k = from; k < runs.length; k++) {
        if (used.has(k)) continue;
        const r = runs[k];
        const sameText = norm(r.str) === want || norm(r.str).startsWith(want) || want.startsWith(norm(r.str));
        const samePos = Math.abs(r.x - x) < 1.0 && Math.abs(r.y - y) < 1.0;
        if (samePos && (sameText || !norm(r.str))) { best = k; break; }
        if (pass === 0 && k > cursor + 12) break;
      }
    }
    if (best < 0) {
      // Same position but the run was already consumed by a piece of the same item (split items).
      for (let k = 0; k < runs.length; k++) {
        const r = runs[k];
        if (Math.abs(r.x - x) < 1.0 && Math.abs(r.y - y) < 1.0 && r.hidden) { hidden[idx] = true; break; }
      }
      return;
    }
    used.add(best);
    cursor = best + 1;
    hidden[idx] = runs[best].hidden;
  });
  return hidden;
}

/** Joins text items like the PDF editor does (new line after items with hasEOL). */
export function joinTextItems(items: readonly PdfTextItemLike[], skip?: readonly boolean[], clean: (s: string) => string = s => s): string {
  let out = '';
  items.forEach((it, i) => {
    if (typeof it.str !== 'string') return;
    if (!skip?.[i]) out += clean(it.str);
    if (it.hasEOL) out += '\n';
  });
  return out;
}

/**
 * Visible text of a pdf.js page: getTextContent() without pieces that are covered by later painted
 * rectangles (the hidden source text of an overlay translation). Falls back to all text on error.
 */
export async function visiblePageText(page: any, OPS: OpsLike, clean: (s: string) => string = s => s): Promise<string> {
  const tc = await page.getTextContent();
  const items = tc.items as PdfTextItemLike[];
  try {
    const ops = await page.getOperatorList();
    const { runs } = collectPaintedText(ops, OPS);
    if (!runs.some(r => r.hidden)) return joinTextItems(items, undefined, clean);
    const visible = joinTextItems(items, hiddenTextItems(items, runs), clean);
    // Never lose a whole page because visibility analysis removed everything.
    if (visible.trim()) return visible;
    return joinTextItems(items, undefined, clean);
  } catch {
    return joinTextItems(items, undefined, clean);
  }
}

/**
 * v7.2.13: read aloud extracts only the page currently on screen.
 * Reuses the text extracted when the bar opened, unless the page or its content changed.
 */
export function currentPageSpeechReader(
  current: () => number,
  load: (index: number) => Promise<string>,
  signature: (index: number) => readonly unknown[],
): () => Promise<string> {
  let cached: { index: number; sig: readonly unknown[]; text: Promise<string> } | undefined;
  return async () => {
    const index = current();
    const sig = signature(index);
    if (cached && cached.index === index && cached.sig.length === sig.length) {
      const previous = cached.sig;
      if (sig.every((value, i) => value === previous[i])) return cached.text;
    }
    const entry = { index, sig, text: load(index) };
    cached = entry;
    try {
      const result = await entry.text;
      if (!result.trim() && cached === entry) cached = undefined;
      return result;
    } catch (e) {
      if (cached === entry) cached = undefined;
      throw e;
    }
  };
}
