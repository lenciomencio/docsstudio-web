// Removes the glyphs of the original text from page content (instead of painting over them).
// Only text-showing operators are rewritten; every other byte of the content stays as it is.
// A removed glyph is replaced by an equal TJ adjustment, so the text that remains does not move.
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFStream, decodePDFRawStream } from 'pdf-lib';

/** A text line in the frame rotated with the text (u along the line, v up), in page user space. */
export interface StripBox { angle: number; u0: number; u1: number; v: number; size: number }

type M = [number, number, number, number, number, number];
const I: M = [1, 0, 0, 1, 0, 0];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

type Tok = { t: 'num'; v: number; s: number; e: number } | { t: 'name'; v: string; s: number; e: number } | { t: 'str'; v: number[]; s: number; e: number } | { t: 'arr'; v: Tok[]; s: number; e: number } | { t: 'op'; v: string; s: number; e: number } | { t: 'other'; v: null; s: number; e: number };
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([...'()<>[]{}/%'].map(c => c.charCodeAt(0)));
const ESC: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };

function lexer(d: Uint8Array) {
  let p = 0;
  const word = () => { let w = ''; while (p < d.length && !WS.has(d[p]) && !DELIM.has(d[p])) w += String.fromCharCode(d[p++]); return w; };
  const next = (): Tok | null => {
    while (p < d.length) {
      if (WS.has(d[p])) p++;
      else if (d[p] === 37) while (p < d.length && d[p] !== 10 && d[p] !== 13) p++;
      else break;
    }
    if (p >= d.length) return null;
    const s = p, c = d[p];
    if (c === 40) { // literal string
      const out: number[] = []; let depth = 1; p++;
      while (p < d.length) {
        let b = d[p++];
        if (b === 92) {
          const n = String.fromCharCode(d[p++]);
          if (n >= '0' && n <= '7') { let o = n; while (o.length < 3 && d[p] >= 48 && d[p] <= 55) o += String.fromCharCode(d[p++]); out.push(parseInt(o, 8) & 255); }
          else if (n === '\r') { if (d[p] === 10) p++; }
          else if (n !== '\n') out.push(ESC[n] ?? n.charCodeAt(0));
          continue;
        }
        if (b === 40) depth++;
        if (b === 41 && --depth === 0) break;
        if (b === 13) { if (d[p] === 10) p++; b = 10; }
        out.push(b);
      }
      return { t: 'str', v: out, s, e: p };
    }
    if (c === 60) {
      if (d[p + 1] === 60) { p += 2; return { t: 'other', v: null, s, e: p }; }
      p++; let h = '';
      while (p < d.length && d[p] !== 62) { if (!WS.has(d[p])) h += String.fromCharCode(d[p]); p++; }
      p++; if (h.length % 2) h += '0';
      const out: number[] = []; for (let i = 0; i < h.length; i += 2) out.push(parseInt(h.slice(i, i + 2), 16));
      return { t: 'str', v: out, s, e: p };
    }
    if (c === 62) { p += d[p + 1] === 62 ? 2 : 1; return { t: 'other', v: null, s, e: p }; }
    if (c === 91) { p++; const v: Tok[] = []; for (;;) { const k = next(); if (!k || (k.t === 'op' && k.v === ']')) break; v.push(k); } return { t: 'arr', v, s, e: p }; }
    if (c === 93) { p++; return { t: 'op', v: ']', s, e: p }; }
    if (c === 47) { p++; const w = word().replace(/#([0-9a-fA-F]{2})/g, (_, x) => String.fromCharCode(parseInt(x, 16))); return { t: 'name', v: w, s, e: p }; }
    const w = word();
    if (!w) { p++; return { t: 'other', v: null, s, e: p }; }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return { t: 'num', v: Number(w), s, e: p };
    return { t: 'op', v: w, s, e: p };
  };
  // inline image data is binary: jump past its EI
  const skipInline = () => { while (p < d.length - 2 && !(WS.has(d[p]) && d[p + 1] === 69 && d[p + 2] === 73 && (p + 3 >= d.length || WS.has(d[p + 3])))) p++; p += 3; };
  return { next, skipInline };
}

interface Font { bytes: 1 | 2; width: (code: number) => number; scale: number }
const num = (o: unknown, d = 0) => (o instanceof PDFNumber ? o.asNumber() : d);

function readFont(dict: PDFDict): Font | null {
  const sub = dict.lookup(PDFName.of('Subtype'))?.toString();
  if (sub === '/Type0') {
    if (!/^\/Identity-[HV]$/.test(dict.lookup(PDFName.of('Encoding'))?.toString() ?? '')) return null;
    const kid = dict.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict);
    const dw = num(kid.lookup(PDFName.of('DW')), 1000), map = new Map<number, number>();
    const w = kid.lookup(PDFName.of('W'));
    if (w instanceof PDFArray) for (let i = 0; i + 1 < w.size();) {
      const first = num(w.lookup(i)), second = w.lookup(i + 1);
      if (second instanceof PDFArray) { for (let k = 0; k < second.size(); k++) map.set(first + k, num(second.lookup(k))); i += 2; }
      else { for (let c = first; c <= num(second); c++) map.set(c, num(w.lookup(i + 2))); i += 3; }
    }
    return { bytes: 2, width: c => map.get(c) ?? dw, scale: 0.001 };
  }
  const widths = dict.lookup(PDFName.of('Widths'));
  if (!(widths instanceof PDFArray)) return null; // no metrics: leave such text alone
  const first = num(dict.lookup(PDFName.of('FirstChar')));
  const fd = dict.lookup(PDFName.of('FontDescriptor'));
  const missing = fd instanceof PDFDict ? num(fd.lookup(PDFName.of('MissingWidth'))) : 0;
  const fm = dict.lookup(PDFName.of('FontMatrix'));
  return { bytes: 1, width: c => (c >= first && c - first < widths.size() ? num(widths.lookup(c - first)) : missing), scale: sub === '/Type3' && fm instanceof PDFArray ? num(fm.lookup(0), 0.001) : 0.001 };
}

const bytesOf = (s: PDFStream): Uint8Array => (s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : (s as any).getUnencodedContents());
const hex = (b: number[]) => '<' + b.map(x => x.toString(16).padStart(2, '0')).join('') + '>';

interface State { ctm: M; mode: number; font: Font | null; size: number; tc: number; tw: number; th: number; tl: number; rise: number }

/**
 * Removes the glyphs that start inside one of the boxes. Returns per box the number of removed glyphs;
 * a box with 0 still shows its original text (unsupported font or encoding), so the caller has to cover it.
 */
export function stripPageText(doc: PDFDocument, pageIndex: number, boxes: StripBox[]): number[] {
  const removed = boxes.map(() => 0), dirty = new Set<number>();
  const page = doc.getPage(pageIndex);
  const frames = boxes.map(b => ({ ...b, c: Math.cos((b.angle * Math.PI) / 180), s: Math.sin((b.angle * Math.PI) / 180) }));
  const hit = (x: number, y: number) => frames.findIndex(b => {
    const u = x * b.c + y * b.s, v = -x * b.s + y * b.c;
    return u >= b.u0 - 0.5 && u <= b.u1 - 0.3 && Math.abs(v - b.v) <= Math.max(1.5, b.size * 0.3);
  });
  const fonts = new Map<PDFDict, Font | null>();

  /** Returns the rewritten content, or null when nothing in it changed. */
  function run(data: Uint8Array, res: PDFDict | undefined, ctm: M, depth: number, mode = 0): Uint8Array | null {
    const lx = lexer(data);
    const edits: { s: number; e: number; text: string }[] = [];
    let st: State = { ctm, mode, font: null, size: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0 };
    const stack: State[] = [];
    let tm: M = I, lm: M = I, args: Tok[] = [];
    const n = (i: number) => { const a = args[args.length - i]; return a?.t === 'num' ? a.v : 0; };
    const move = (x: number, y: number) => { lm = mul([1, 0, 0, 1, x, y], lm); tm = lm; };
    const advance = (tx: number) => { tm = mul([1, 0, 0, 1, tx, 0], tm); };

    function show(items: Tok[], from: number, to: number, prefix: string) {
      const out: string[] = [];
      let changed = false, gap = 0, keep: number[] = [];
      const flushKeep = () => { if (keep.length) out.push(hex(keep)); keep = []; };
      const flushGap = () => { if (gap) out.push(String(Math.round(gap * 1000) / 1000)); gap = 0; };
      for (const item of items) {
        if (item.t === 'num') { flushKeep(); gap += item.v; advance((-item.v / 1000) * st.size * st.th); continue; }
        if (item.t !== 'str') continue;
        const f = st.font;
        if (!f || !st.size) {
          const t = mul(mul([1, 0, 0, 1, 0, st.rise], tm), st.ctm), box = hit(t[4], t[5]);
          if (box >= 0) dirty.add(box); // unreadable font: this line has to be covered
          flushGap(); keep.push(...item.v); continue;
        }
        for (let i = 0; i < item.v.length; i += f.bytes) {
          const raw = item.v.slice(i, i + f.bytes);
          const code = raw.reduce((a, b) => a * 256 + b, 0);
          const trm = mul(mul([1, 0, 0, 1, 0, st.rise], tm), st.ctm);
          const w = f.width(code) * f.scale * st.size + st.tc + (f.bytes === 1 && code === 32 ? st.tw : 0);
          const box = hit(trm[4], trm[5]);
          if (box >= 0) {
            // invisible text (OCR over a scan): the words the reader sees are in the picture, so it still needs a cover
            if (st.mode === 3 || st.mode === 7) dirty.add(box);
            removed[box]++; changed = true; flushKeep(); gap -= (w * 1000) / st.size; }
          else { flushGap(); keep.push(...raw); }
          advance(w * st.th);
        }
      }
      flushKeep(); flushGap();
      if (changed) edits.push({ s: from, e: to, text: prefix + '[' + out.join(' ') + '] TJ' });
    }

    for (let tok = lx.next(); tok; tok = lx.next()) {
      if (tok.t !== 'op') { args.push(tok); continue; }
      const start = args[0]?.s ?? tok.s;
      switch (tok.v) {
        case 'q': stack.push({ ...st }); break;
        case 'Q': st = stack.pop() ?? st; break;
        case 'cm': st.ctm = mul([n(6), n(5), n(4), n(3), n(2), n(1)], st.ctm); break;
        case 'BT': tm = lm = I; break;
        case 'Tc': st.tc = n(1); break;
        case 'Tr': st.mode = n(1); break;
        case 'Tw': st.tw = n(1); break;
        case 'Tz': st.th = n(1) / 100; break;
        case 'TL': st.tl = n(1); break;
        case 'Ts': st.rise = n(1); break;
        case 'Tf': {
          st.size = n(1);
          const name = args[args.length - 2];
          const all = res?.lookup(PDFName.of('Font'));
          const d = name?.t === 'name' && all instanceof PDFDict ? all.lookup(PDFName.of(name.v)) : undefined;
          if (d instanceof PDFDict) { if (!fonts.has(d)) { try { fonts.set(d, readFont(d)); } catch { fonts.set(d, null); } } st.font = fonts.get(d)!; } else st.font = null;
          break;
        }
        case 'Td': move(n(2), n(1)); break;
        case 'TD': st.tl = -n(1); move(n(2), n(1)); break;
        case 'Tm': tm = lm = [n(6), n(5), n(4), n(3), n(2), n(1)]; break;
        case 'T*': move(0, -st.tl); break;
        case 'Tj': case 'TJ': {
          const a = args[args.length - 1];
          if (a) show(a.t === 'arr' ? a.v : [a], start, tok.e, '');
          break;
        }
        case "'": move(0, -st.tl); if (args[0]) show([args[args.length - 1]], start, tok.e, 'T* '); break;
        case '"': st.tw = n(3); st.tc = n(2); move(0, -st.tl); if (args[2]) show([args[2]], start, tok.e, st.tw + ' Tw ' + st.tc + ' Tc T* '); break;
        case 'ID': lx.skipInline(); break;
        case 'Do': {
          const a = args[args.length - 1];
          const xo = res?.lookup(PDFName.of('XObject'));
          if (depth < 6 && a?.t === 'name' && xo instanceof PDFDict) form(xo, a.v, res!, st.ctm, depth, st.mode);
          break;
        }
      }
      args = [];
    }
    if (!edits.length) return null;
    const enc = new TextEncoder(), parts: Uint8Array[] = [];
    let at = 0;
    for (const ed of edits) { parts.push(data.subarray(at, ed.s), enc.encode(ed.text)); at = ed.e; }
    parts.push(data.subarray(at));
    return join(parts);
  }

  /** Text inside a form XObject: the page gets its own rewritten copy, other users of the form keep theirs. */
  function form(xo: PDFDict, name: string, res: PDFDict, ctm: M, depth: number, mode: number) {
    const s = xo.lookup(PDFName.of(name));
    if (!(s instanceof PDFStream) || s.dict.lookup(PDFName.of('Subtype'))?.toString() !== '/Form') return;
    const mx = s.dict.lookup(PDFName.of('Matrix'));
    const m = mx instanceof PDFArray ? ([0, 1, 2, 3, 4, 5].map(i => num(mx.lookup(i))) as M) : I;
    // private Resources/XObject, so a nested form that gets rewritten is not changed for other pages
    let own = s.dict.lookup(PDFName.of('Resources'));
    let nestedChanged = false;
    if (own instanceof PDFDict) {
      own = own.clone(doc.context);
      const kids = (own as PDFDict).lookup(PDFName.of('XObject'));
      if (kids instanceof PDFDict) (own as PDFDict).set(PDFName.of('XObject'), kids.clone(doc.context));
    }
    const before = own instanceof PDFDict ? own.lookup(PDFName.of('XObject'))?.toString() : '';
    const data = bytesOf(s);
    const out = run(data, own instanceof PDFDict ? own : res, mul(m, ctm), depth + 1, mode);
    if (own instanceof PDFDict) nestedChanged = own.lookup(PDFName.of('XObject'))?.toString() !== before;
    if (!out && !nestedChanged) return;
    const copy = doc.context.flateStream(out ?? data);
    for (const [k, v] of s.dict.entries()) if (!['/Length', '/Filter', '/DecodeParms'].includes(k.toString())) copy.dict.set(k, v);
    if (own instanceof PDFDict) copy.dict.set(PDFName.of('Resources'), own);
    const ref = doc.context.register(copy);
    xo.set(PDFName.of(name), ref);
  }

  const contents = page.node.Contents();
  if (!contents || !boxes.length) return removed;
  const streams = contents instanceof PDFArray ? contents.asArray().map(r => doc.context.lookup(r, PDFStream)) : [contents as PDFStream];
  const data = join(streams.flatMap(s => [bytesOf(s), new Uint8Array([10])]));
  let resources = page.node.Resources();
  const xobjects = resources?.lookup(PDFName.of('XObject'));
  if (resources && xobjects instanceof PDFDict) {
    resources = resources.clone(doc.context);
    resources.set(PDFName.of('XObject'), xobjects.clone(doc.context));
    page.node.set(PDFName.of('Resources'), resources);
  }
  const out = run(data, resources, I, 0);
  if (out) page.node.set(PDFName.of('Contents'), doc.context.register(doc.context.flateStream(out)));
  return removed.map((r, i) => (dirty.has(i) ? 0 : r));
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
