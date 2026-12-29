// Removes painted text from PDF page content streams. Overlay translation deletes the source
// glyphs here and draws the translation in their place. Nothing is painted over the old text.
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFPage, PDFRawStream, PDFRef, PDFStream,
  decodePDFRawStream,
} from 'pdf-lib';

export interface StripBox { x: number; y: number; w: number; h: number }

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];
const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

type Tok = { k: 'n' | 's' | 'name' | 'op' | 'arr' | 'dict' | 'bi' | 'other'; raw: string; n?: number; s?: Uint8Array; items?: Tok[] };

const isWs = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelim = (c: number) => isWs(c) || c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;

function tokenize(src: Uint8Array): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const len = src.length;
  const slice = (a: number, b: number) => new TextDecoder('latin1').decode(src.subarray(a, b));
  while (i < len) {
    const c = src[i];
    if (isWs(c)) { i++; continue; }
    if (c === 0x25) { while (i < len && src[i] !== 10 && src[i] !== 13) i++; continue; } // comment
    if (c === 0x28) { // literal string
      const start = i; i++;
      const bytes: number[] = [];
      let depth = 1;
      while (i < len && depth) {
        const ch = src[i++];
        if (ch === 0x5c) { // escape
          if (i >= len) break;
          const e = src[i++];
          if (e === 0x6e) bytes.push(0x0a);
          else if (e === 0x72) bytes.push(0x0d);
          else if (e === 0x74) bytes.push(0x09);
          else if (e === 0x62) bytes.push(0x08);
          else if (e === 0x66) bytes.push(0x0c);
          else if (e === 0x28 || e === 0x29 || e === 0x5c) bytes.push(e);
          else if (e === 0x0d) { if (src[i] === 0x0a) i++; }
          else if (e === 0x0a) { /* line continuation */ }
          else if (e >= 0x30 && e <= 0x37) {
            let oct = e - 0x30;
            for (let k = 0; k < 2 && i < len && src[i] >= 0x30 && src[i] <= 0x37; k++) oct = oct * 8 + (src[i++] - 0x30);
            bytes.push(oct & 255);
          } else bytes.push(e);
        } else if (ch === 0x28) { depth++; bytes.push(ch); }
        else if (ch === 0x29) { depth--; if (depth) bytes.push(ch); }
        else bytes.push(ch);
      }
      out.push({ k: 's', raw: slice(start, i), s: Uint8Array.from(bytes) });
      continue;
    }
    if (c === 0x3c && src[i + 1] === 0x3c) { out.push({ k: 'other', raw: '<<' }); i += 2; continue; }
    if (c === 0x3e && src[i + 1] === 0x3e) { out.push({ k: 'other', raw: '>>' }); i += 2; continue; }
    if (c === 0x3c) { // hex string
      const start = i; i++;
      let hex = '';
      while (i < len && src[i] !== 0x3e) { const h = src[i++]; if (!isWs(h)) hex += String.fromCharCode(h); }
      if (src[i] === 0x3e) i++;
      if (hex.length % 2) hex += '0';
      const bytes = new Uint8Array(hex.length / 2);
      for (let k = 0; k < bytes.length; k++) bytes[k] = parseInt(hex.slice(k * 2, k * 2 + 2), 16) || 0;
      out.push({ k: 's', raw: slice(start, i), s: bytes });
      continue;
    }
    if (c === 0x5b) { out.push({ k: 'other', raw: '[' }); i++; continue; }
    if (c === 0x5d) { out.push({ k: 'other', raw: ']' }); i++; continue; }
    if (c === 0x2f) {
      const start = i; i++;
      while (i < len && !isDelim(src[i])) i++;
      out.push({ k: 'name', raw: slice(start, i) });
      continue;
    }
    if (c === 0x2b || c === 0x2d || c === 0x2e || (c >= 0x30 && c <= 0x39)) {
      const start = i; i++;
      while (i < len && ((src[i] >= 0x30 && src[i] <= 0x39) || src[i] === 0x2e || src[i] === 0x2b || src[i] === 0x2d)) i++;
      const raw = slice(start, i);
      out.push({ k: 'n', raw, n: Number(raw) });
      continue;
    }
    const start = i; i++;
    while (i < len && !isDelim(src[i])) i++;
    const raw = slice(start, i);
    if (raw === 'BI') { // inline image: copy through ID ... EI as one blob
      let j = i;
      while (j < len - 1 && !(src[j] === 0x49 && src[j + 1] === 0x44 && (j + 2 >= len || isWs(src[j + 2])))) j++;
      if (j < len - 1) j += 2;
      if (j < len && isWs(src[j])) j++;
      while (j < len - 1 && !(src[j] === 0x45 && src[j + 1] === 0x49 && (j === 0 || isWs(src[j - 1])) && (j + 2 >= len || isWs(src[j + 2]) || isDelim(src[j + 2])))) j++;
      if (j < len - 1) j += 2;
      out.push({ k: 'bi', raw: slice(start, j) });
      i = j;
      continue;
    }
    const isKeyword = raw === 'true' || raw === 'false' || raw === 'null';
    out.push({ k: raw === '[' || raw === ']' || isKeyword ? 'other' : 'op', raw });
  }
  return out;
}

function decodeStream(obj: PDFStream | PDFRawStream | undefined): Uint8Array {
  if (!obj) return new Uint8Array();
  if (obj instanceof PDFRawStream) return decodePDFRawStream(obj).decode();
  const any = obj as any;
  if (typeof any.getUnencodedContents === 'function') return any.getUnencodedContents();
  if (typeof any.getContents === 'function') return any.getContents();
  return new Uint8Array();
}

function lookup(doc: PDFDocument, obj: any): any {
  if (obj instanceof PDFRef) return doc.context.lookup(obj);
  return obj;
}

function pageResources(page: PDFPage): PDFDict | undefined {
  let node: any = page.node;
  for (let i = 0; i < 32 && node; i++) {
    const r = node.Resources?.() ?? node.lookupMaybe?.(PDFName.of('Resources'), PDFDict);
    if (r) return r;
    node = node.Parent?.();
  }
  return page.node.Resources();
}

function num(obj: any): number | undefined {
  if (obj instanceof PDFNumber) return obj.asNumber();
  if (typeof obj === 'number') return obj;
  return undefined;
}

interface FontInfo {
  bytes: 1 | 2;
  wmode: number;
  widths: Map<number, number>;
  dw: number;
  missing: number;
  fontMatrix: number; // glyph units to text, usually 0.001
}

function loadFont(doc: PDFDocument, resources: PDFDict | undefined, name: string): FontInfo {
  const fallback: FontInfo = { bytes: 1, widths: new Map(), dw: 500, missing: 500, wmode: 0, fontMatrix: 0.001 };
  if (!resources) return fallback;
  const fonts = resources.lookupMaybe(PDFName.of('Font'), PDFDict);
  if (!fonts) return fallback;
  let font: any = fonts.get(PDFName.of(name.startsWith('/') ? name.slice(1) : name));
  font = lookup(doc, font);
  if (!(font instanceof PDFDict) && !(font instanceof PDFStream) && !(font instanceof PDFRawStream)) return fallback;
  const dict = font instanceof PDFDict ? font : (font as PDFRawStream).dict;
  const subtype = dict.lookup(PDFName.of('Subtype'))?.toString();
  if (subtype === '/Type0') {
    const descArr = lookup(doc, dict.lookup(PDFName.of('DescendantFonts')));
    const desc = descArr instanceof PDFArray ? lookup(doc, descArr.get(0)) : undefined;
    const cid = desc instanceof PDFDict ? desc : desc instanceof PDFRawStream ? desc.dict : undefined;
    const info: FontInfo = { bytes: 2, widths: new Map(), dw: 1000, missing: 0, wmode: 0, fontMatrix: 0.001 };
    const enc = dict.lookup(PDFName.of('Encoding'))?.toString() ?? '';
    if (/V$/.test(enc)) info.wmode = 1;
    if (cid) {
      const dw = num(lookup(doc, cid.lookup(PDFName.of('DW'))));
      if (dw != null) info.dw = dw;
      const w = lookup(doc, cid.lookup(PDFName.of('W')));
      if (w instanceof PDFArray) readCidWidths(doc, w, info.widths);
    }
    return info;
  }
  const info: FontInfo = { bytes: 1, widths: new Map(), dw: 500, missing: 500, wmode: 0, fontMatrix: 0.001 };
  if (subtype === '/Type3') {
    const fm = lookup(doc, dict.lookup(PDFName.of('FontMatrix')));
    if (fm instanceof PDFArray) info.fontMatrix = num(lookup(doc, fm.get(0))) ?? 0.001;
  }
  const first = num(lookup(doc, dict.lookup(PDFName.of('FirstChar')))) ?? 0;
  const widths = lookup(doc, dict.lookup(PDFName.of('Widths')));
  if (widths instanceof PDFArray) {
    for (let i = 0; i < widths.size(); i++) {
      const w = num(lookup(doc, widths.get(i)));
      if (w != null) info.widths.set(first + i, w);
    }
  }
  const fd = lookup(doc, dict.lookup(PDFName.of('FontDescriptor')));
  if (fd instanceof PDFDict) {
    const mw = num(lookup(doc, fd.lookup(PDFName.of('MissingWidth'))));
    if (mw != null) info.missing = mw;
  }
  return info;
}

function readCidWidths(doc: PDFDocument, w: PDFArray, out: Map<number, number>) {
  for (let i = 0; i < w.size();) {
    const a = num(lookup(doc, w.get(i++)));
    if (a == null || i >= w.size()) break;
    const next = lookup(doc, w.get(i));
    if (next instanceof PDFArray) {
      i++;
      for (let k = 0; k < next.size(); k++) {
        const ww = num(lookup(doc, next.get(k)));
        if (ww != null) out.set(a + k, ww);
      }
    } else {
      const b = num(next); i++;
      const ww = i < w.size() ? num(lookup(doc, w.get(i++))) : undefined;
      if (b != null && ww != null) for (let c = a; c <= b; c++) out.set(c, ww);
    }
  }
}

function codesOf(bytes: Uint8Array, font: FontInfo): number[] {
  if (font.bytes === 1) return [...bytes];
  const out: number[] = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) out.push((bytes[i] << 8) | bytes[i + 1]);
  if (bytes.length % 2) out.push(bytes[bytes.length - 1]);
  return out;
}

function glyphWidth(font: FontInfo, code: number): number {
  return font.widths.get(code) ?? (font.bytes === 2 ? font.dw : font.missing);
}

interface GState {
  ctm: Mat;
  fontName: string;
  fontSize: number;
  tc: number; tw: number; tz: number; tl: number; ts: number; tr: number;
  tm: Mat; tlm: Mat;
  font: FontInfo;
}

const cloneState = (g: GState): GState => ({ ...g, ctm: [...g.ctm] as Mat, tm: [...g.tm] as Mat, tlm: [...g.tlm] as Mat });

function hits(box: StripBox, boxes: StripBox[]): boolean {
  const x1 = box.x + box.w, y1 = box.y + box.h;
  for (const b of boxes) {
    if (box.x < b.x + b.w && x1 > b.x && box.y < b.y + b.h && y1 > b.y) return true;
  }
  return false;
}

function showAdvance(g: GState, bytes: Uint8Array): { tx: number; ty: number; box: StripBox } {
  const codes = codesOf(bytes, g.font);
  const th = g.tz / 100;
  let tx = 0, ty = 0;
  const fm = g.font.fontMatrix / 0.001; // 1 for normal fonts
  for (const code of codes) {
    const w0 = glyphWidth(g.font, code) * fm;
    if (g.font.wmode === 1) {
      ty -= (w0 / 1000) * g.fontSize + g.tc + (code === 32 && g.font.bytes === 1 ? g.tw : 0);
    } else {
      tx += ((w0 / 1000) * g.fontSize + g.tc + (code === 32 && g.font.bytes === 1 ? g.tw : 0)) * th;
    }
  }
  const m = mul(g.ctm, g.tm);
  const origin = apply(m, 0, g.ts);
  const end = apply(m, g.font.wmode === 1 ? 0 : tx, g.font.wmode === 1 ? g.ts + ty : g.ts);
  const absFs = Math.abs(g.fontSize);
  const scale = Math.hypot(m[2], m[3]) || Math.hypot(m[0], m[1]) || 1;
  const size = scale * absFs || absFs;
  const x = Math.min(origin[0], end[0]) - size * 0.05;
  const y = Math.min(origin[1], end[1]) - size * 0.3;
  const w = Math.abs(end[0] - origin[0]) + size * 0.2;
  const h = Math.abs(end[1] - origin[1]) + size * 1.15;
  return { tx, ty, box: { x, y, w: Math.max(w, size * 0.3), h: Math.max(h, size) } };
}

function applyAdvance(g: GState, tx: number, ty: number) {
  g.tm = mul(g.tm, [1, 0, 0, 1, tx, ty]);
}

function tjNumberAdvance(g: GState, n: number): { tx: number; ty: number } {
  const th = g.tz / 100;
  if (g.font.wmode === 1) return { tx: 0, ty: -(n / 1000) * g.fontSize };
  return { tx: -(n / 1000) * g.fontSize * th, ty: 0 };
}

function moveText(g: GState, tx: number, ty: number) {
  g.tlm = mul(g.tlm, [1, 0, 0, 1, tx, ty]);
  g.tm = [...g.tlm] as Mat;
}

function originKept(g: GState, keep: StripBox[]): boolean {
  if (!keep.length) return false;
  const [x, y] = apply(mul(g.ctm, g.tm), 0, g.ts);
  return keep.some(b => x >= b.x - 0.4 && x <= b.x + b.w + 0.4 && y >= b.y - 0.4 && y <= b.y + b.h + 0.4);
}

function rewrite(toks: Tok[], boxes: StripBox[], resources: PDFDict | undefined, doc: PDFDocument, fonts: Map<string, FontInfo>, keep: StripBox[] = []): string {
  const gs: GState = {
    ctm: [...IDENT] as Mat, fontName: '', fontSize: 0, tc: 0, tw: 0, tz: 100, tl: 0, ts: 0, tr: 0,
    tm: [...IDENT] as Mat, tlm: [...IDENT] as Mat,
    font: { bytes: 1, widths: new Map(), dw: 500, missing: 500, wmode: 0, fontMatrix: 0.001 },
  };
  const stack: GState[] = [];
  const out: string[] = [];
  const emit = (s: string) => { if (s) out.push(s); };
  const fontOf = (name: string) => {
    const key = name.startsWith('/') ? name.slice(1) : name;
    if (!fonts.has(key)) fonts.set(key, loadFont(doc, resources, key));
    return fonts.get(key)!;
  };

  const paint = (bytes: Uint8Array): boolean => {
    const adv = showAdvance(gs, bytes);
    const remove = gs.tr !== 3 && gs.tr !== 7 && boxes.length > 0 && hits(adv.box, boxes) && !originKept(gs, keep);
    applyAdvance(gs, adv.tx, adv.ty);
    if (remove) {
      const th = gs.tz / 100 || 1;
      const n = gs.font.wmode === 1
        ? -(adv.ty / (gs.fontSize || 1)) * 1000
        : -(adv.tx / ((gs.fontSize || 1) * th)) * 1000;
      emit('[' + n.toFixed(3) + '] TJ');
      return true;
    }
    return false;
  };

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== 'op') { if (t.k === 'bi') emit(t.raw); continue; }
    const op = t.raw;
    const prev = (k: number) => toks[i - k];
    if (op === 'q') { stack.push(cloneState(gs)); emit('q'); continue; }
    if (op === 'Q') { const p = stack.pop(); if (p) Object.assign(gs, p); emit('Q'); continue; }
    if (op === 'cm') {
      const a = prev(6)?.n, b = prev(5)?.n, c = prev(4)?.n, d = prev(3)?.n, e = prev(2)?.n, f = prev(1)?.n;
      if ([a, b, c, d, e, f].every(v => typeof v === 'number')) gs.ctm = mul(gs.ctm, [a!, b!, c!, d!, e!, f!]);
      emit([prev(6)?.raw, prev(5)?.raw, prev(4)?.raw, prev(3)?.raw, prev(2)?.raw, prev(1)?.raw, 'cm'].join(' '));
      continue;
    }
    if (op === 'BT') { gs.tm = [...IDENT] as Mat; gs.tlm = [...IDENT] as Mat; emit('BT'); continue; }
    if (op === 'ET') { emit('ET'); continue; }
    if (op === 'Tf') {
      gs.fontName = prev(2)?.raw ?? '';
      gs.fontSize = prev(1)?.n ?? 0;
      gs.font = fontOf(gs.fontName);
      emit((prev(2)?.raw ?? '') + ' ' + (prev(1)?.raw ?? '0') + ' Tf');
      continue;
    }
    if (op === 'Tc') { gs.tc = prev(1)?.n ?? 0; emit((prev(1)?.raw ?? '0') + ' Tc'); continue; }
    if (op === 'Tw') { gs.tw = prev(1)?.n ?? 0; emit((prev(1)?.raw ?? '0') + ' Tw'); continue; }
    if (op === 'Tz') { gs.tz = prev(1)?.n ?? 100; emit((prev(1)?.raw ?? '100') + ' Tz'); continue; }
    if (op === 'TL') { gs.tl = prev(1)?.n ?? 0; emit((prev(1)?.raw ?? '0') + ' TL'); continue; }
    if (op === 'Ts') { gs.ts = prev(1)?.n ?? 0; emit((prev(1)?.raw ?? '0') + ' Ts'); continue; }
    if (op === 'Tr') { gs.tr = prev(1)?.n ?? 0; emit((prev(1)?.raw ?? '0') + ' Tr'); continue; }
    if (op === 'Tm') {
      const a = prev(6)?.n ?? 1, b = prev(5)?.n ?? 0, c = prev(4)?.n ?? 0, d = prev(3)?.n ?? 1, e = prev(2)?.n ?? 0, f = prev(1)?.n ?? 0;
      gs.tm = [a, b, c, d, e, f]; gs.tlm = [a, b, c, d, e, f];
      emit([prev(6)?.raw, prev(5)?.raw, prev(4)?.raw, prev(3)?.raw, prev(2)?.raw, prev(1)?.raw, 'Tm'].join(' '));
      continue;
    }
    if (op === 'Td' || op === 'TD') {
      const tx = prev(2)?.n ?? 0, ty = prev(1)?.n ?? 0;
      if (op === 'TD') gs.tl = -ty;
      moveText(gs, tx, ty);
      emit((prev(2)?.raw ?? '0') + ' ' + (prev(1)?.raw ?? '0') + ' ' + op);
      continue;
    }
    if (op === 'T*') { moveText(gs, 0, -gs.tl); emit('T*'); continue; }
    if (op === 'Tj') {
      const s = prev(1);
      if (s?.k === 's' && s.s) {
        if (!paint(s.s)) emit(s.raw + ' Tj');
      } else emit((s?.raw ?? '') + ' Tj');
      continue;
    }
    if (op === "'" || op === '"') {
      if (op === '"') {
        gs.tw = prev(3)?.n ?? gs.tw;
        gs.tc = prev(2)?.n ?? gs.tc;
        emit((prev(3)?.raw ?? '0') + ' Tw');
        emit((prev(2)?.raw ?? '0') + ' Tc');
      }
      moveText(gs, 0, -gs.tl);
      emit('T*');
      const s = prev(1);
      if (s?.k === 's' && s.s) { if (!paint(s.s)) emit(s.raw + ' Tj'); }
      continue;
    }
    if (op === 'TJ') {
      // find matching '[' before this operator
      let j = i - 1;
      while (j >= 0 && toks[j].raw !== '[') j--;
      if (j < 0) { emit('TJ'); continue; }
      // slice up to TJ still contains the array's own ']'; keeping it would write ']] TJ'
      let end = i;
      while (end > j + 1 && toks[end - 1].raw !== ']') end--;
      const items = toks.slice(j + 1, Math.max(j + 1, end - 1));
      let anyRemoved = false, anyKept = false;
      const rebuilt: string[] = [];
      for (const it of items) {
        if (it.k === 'n') {
          const adv = tjNumberAdvance(gs, it.n ?? 0);
          applyAdvance(gs, adv.tx, adv.ty);
          rebuilt.push(it.raw);
        } else if (it.k === 's' && it.s) {
          const adv = showAdvance(gs, it.s);
          const remove = gs.tr !== 3 && gs.tr !== 7 && boxes.length > 0 && hits(adv.box, boxes) && !originKept(gs, keep);
          applyAdvance(gs, adv.tx, adv.ty);
          if (remove) {
            anyRemoved = true;
            const th = gs.tz / 100 || 1;
            const n = gs.font.wmode === 1
              ? -(adv.ty / (gs.fontSize || 1)) * 1000
              : -(adv.tx / ((gs.fontSize || 1) * th)) * 1000;
            rebuilt.push(n.toFixed(3));
          } else { anyKept = true; rebuilt.push(it.raw); }
        }
      }
      if (anyRemoved && !anyKept) emit('[' + rebuilt.filter(x => /^-?\d/.test(x)).join(' ') + '] TJ');
      else if (anyRemoved) emit('[' + rebuilt.join(' ') + '] TJ');
      else emit('[' + items.map(x => x.raw).join(' ') + '] TJ');
      continue;
    }
    // generic operator: copy operands immediately before it
    let k = i - 1;
    const args: string[] = [];
    while (k >= 0 && toks[k].k !== 'op' && toks[k].k !== 'bi') {
      if (toks[k].raw === ']' ) { // array operand
        let d = 1, p = k - 1;
        while (p >= 0 && d) { if (toks[p].raw === ']') d++; else if (toks[p].raw === '[') d--; p--; }
        args.unshift(toks.slice(p + 1, k + 1).map(x => x.raw).join(' '));
        k = p;
        continue;
      }
      if (toks[k].raw === '>>') {
        let d = 1, p = k - 1;
        while (p >= 0 && d) { if (toks[p].raw === '>>') d++; else if (toks[p].raw === '<<') d--; p--; }
        args.unshift(toks.slice(p + 1, k + 1).map(x => x.raw).join(' '));
        k = p;
        continue;
      }
      if (toks[k].raw === '[' || toks[k].raw === '<<') break;
      args.unshift(toks[k].raw);
      k--;
    }
    emit([...args, op].join(' '));
  }
  return out.join('\n');
}

function concatContents(doc: PDFDocument, page: PDFPage): Uint8Array {
  const contents = page.node.Contents();
  if (!contents) return new Uint8Array();
  const parts: Uint8Array[] = [];
  const walk = (obj: any) => {
    obj = lookup(doc, obj);
    if (!obj) return;
    if (obj instanceof PDFArray) { for (let i = 0; i < obj.size(); i++) walk(obj.get(i)); return; }
    if (obj instanceof PDFStream || obj instanceof PDFRawStream) parts.push(decodeStream(obj));
  };
  walk(contents);
  const total = parts.reduce((n, p) => n + p.length + 1, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; out[o++] = 10; }
  return out;
}

type Fill = { rgb: [number, number, number]; space: 'gray' | 'rgb' | 'cmyk' | 'other' };

const BLACK: Fill = { rgb: [0, 0, 0], space: 'gray' };

function cmykRgb(c: number, m: number, y: number, k: number): [number, number, number] {
  return [(1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k)];
}

function spaceOf(doc: PDFDocument, resources: PDFDict | undefined, name: string): Fill['space'] {
  const key = name.startsWith('/') ? name.slice(1) : name;
  if (key === 'DeviceGray' || key === 'G') return 'gray';
  if (key === 'DeviceRGB' || key === 'RGB') return 'rgb';
  if (key === 'DeviceCMYK' || key === 'CMYK') return 'cmyk';
  const spaces = resources?.lookupMaybe(PDFName.of('ColorSpace'), PDFDict);
  const cs = spaces ? lookup(doc, spaces.get(PDFName.of(key))) : undefined;
  const label = cs?.toString?.() ?? '';
  if (/DeviceGray/.test(label)) return 'gray';
  if (/DeviceRGB/.test(label)) return 'rgb';
  if (/DeviceCMYK/.test(label)) return 'cmyk';
  if (cs instanceof PDFArray && cs.size()) {
    const kind = lookup(doc, cs.get(0))?.toString?.() ?? '';
    if (/ICCBased/.test(kind) && cs.size() > 1) {
      const icc = lookup(doc, cs.get(1));
      const n = icc instanceof PDFRawStream || icc instanceof PDFStream ? num(lookup(doc, icc.dict.lookup(PDFName.of('N')))) : undefined;
      if (n === 1) return 'gray';
      if (n === 3) return 'rgb';
      if (n === 4) return 'cmyk';
    }
    if (/CalGray/.test(kind)) return 'gray';
    if (/CalRGB|Lab/.test(kind)) return 'rgb';
  }
  return 'other';
}

function fillFromOperands(space: Fill['space'], nums: number[]): Fill | null {
  if (space === 'gray' && nums.length >= 1) return { rgb: [nums[0], nums[0], nums[0]], space };
  if (space === 'rgb' && nums.length >= 3) return { rgb: [nums[0], nums[1], nums[2]], space };
  if (space === 'cmyk' && nums.length >= 4) return { rgb: cmykRgb(nums[0], nums[1], nums[2], nums[3]), space };
  if (nums.length === 1) return { rgb: [nums[0], nums[0], nums[0]], space: 'gray' };
  if (nums.length === 3) return { rgb: [nums[0], nums[1], nums[2]], space: 'rgb' };
  if (nums.length >= 4) return { rgb: cmykRgb(nums[0], nums[1], nums[2], nums[3]), space: 'cmyk' };
  return null;
}

/**
 * Fill colour and origin of each painted text show, read from the content stream.
 * q/Q restore the colour, and Td/TD move the origin, so a later label is not given
 * the colour of a gradient that was painted inside a saved graphics state.
 */
export function textFillColors(doc: PDFDocument, pageIndex: number): { x: number; y: number; color: [number, number, number] }[] {
  const page = doc.getPage(pageIndex);
  const raw = concatContents(doc, page);
  if (!raw.length) return [];
  const toks = tokenize(raw);
  const resources = pageResources(page);
  const fonts = new Map<string, FontInfo>();
  const gs: GState = {
    ctm: [...IDENT] as Mat, fontName: '', fontSize: 0, tc: 0, tw: 0, tz: 100, tl: 0, ts: 0, tr: 0,
    tm: [...IDENT] as Mat, tlm: [...IDENT] as Mat,
    font: { bytes: 1, widths: new Map(), dw: 500, missing: 500, wmode: 0, fontMatrix: 0.001 },
  };
  let fill: Fill = { ...BLACK, rgb: [...BLACK.rgb] as [number, number, number] };
  const stack: { gs: GState; fill: Fill }[] = [];
  const paints: { x: number; y: number; color: [number, number, number] }[] = [];
  const fontOf = (name: string) => {
    const key = name.startsWith('/') ? name.slice(1) : name;
    if (!fonts.has(key)) fonts.set(key, loadFont(doc, resources, key));
    return fonts.get(key)!;
  };
  const note = () => {
    if (gs.tr === 3 || gs.tr === 7) return;
    const [x, y] = apply(mul(gs.ctm, gs.tm), 0, gs.ts);
    paints.push({ x, y, color: [...fill.rgb] as [number, number, number] });
  };
  const show = (bytes: Uint8Array) => {
    note();
    const adv = showAdvance(gs, bytes);
    applyAdvance(gs, adv.tx, adv.ty);
  };

  let args: Tok[] = [];
  for (const t of toks) {
    if (t.k !== 'op') { args.push(t); continue; }
    const op = t.raw;
    const nums = () => args.filter(a => a.k === 'n').map(a => a.n ?? 0);
    if (op === 'q') stack.push({ gs: cloneState(gs), fill: { rgb: [...fill.rgb] as [number, number, number], space: fill.space } });
    else if (op === 'Q') {
      const prev = stack.pop();
      if (prev) { Object.assign(gs, prev.gs); fill = prev.fill; }
    } else if (op === 'cm') {
      const n = nums();
      if (n.length >= 6) gs.ctm = mul(gs.ctm, [n[n.length - 6], n[n.length - 5], n[n.length - 4], n[n.length - 3], n[n.length - 2], n[n.length - 1]]);
    } else if (op === 'g' && nums().length) { const v = nums().at(-1)!; fill = { rgb: [v, v, v], space: 'gray' }; }
    else if (op === 'rg' && nums().length >= 3) { const n = nums(); fill = { rgb: [n.at(-3)!, n.at(-2)!, n.at(-1)!], space: 'rgb' }; }
    else if (op === 'k' && nums().length >= 4) { const n = nums(); fill = { rgb: cmykRgb(n.at(-4)!, n.at(-3)!, n.at(-2)!, n.at(-1)!), space: 'cmyk' }; }
    else if (op === 'cs') {
      const name = [...args].reverse().find(a => a.k === 'name')?.raw ?? '';
      const space = spaceOf(doc, resources, name);
      fill = { rgb: space === 'cmyk' ? [0, 0, 0] : [0, 0, 0], space };
    } else if (op === 'sc' || op === 'scn') {
      const next = fillFromOperands(fill.space, nums());
      if (next) fill = next;
    } else if (op === 'BT') { gs.tm = [...IDENT] as Mat; gs.tlm = [...IDENT] as Mat; }
    else if (op === 'Tf') {
      const name = args.find(a => a.k === 'name')?.raw ?? '';
      gs.fontName = name;
      gs.fontSize = nums().at(-1) ?? 0;
      gs.font = fontOf(name);
    } else if (op === 'Tc') gs.tc = nums().at(-1) ?? 0;
    else if (op === 'Tw') gs.tw = nums().at(-1) ?? 0;
    else if (op === 'Tz') gs.tz = nums().at(-1) ?? 100;
    else if (op === 'TL') gs.tl = nums().at(-1) ?? 0;
    else if (op === 'Ts') gs.ts = nums().at(-1) ?? 0;
    else if (op === 'Tr') gs.tr = nums().at(-1) ?? 0;
    else if (op === 'Tm') {
      const n = nums();
      if (n.length >= 6) { gs.tm = [n.at(-6)!, n.at(-5)!, n.at(-4)!, n.at(-3)!, n.at(-2)!, n.at(-1)!]; gs.tlm = [...gs.tm] as Mat; }
    } else if (op === 'Td' || op === 'TD') {
      const n = nums();
      const tx = n.at(-2) ?? 0, ty = n.at(-1) ?? 0;
      if (op === 'TD') gs.tl = -ty;
      moveText(gs, tx, ty);
    } else if (op === 'T*') moveText(gs, 0, -gs.tl);
    else if (op === 'Tj') {
      const s = [...args].reverse().find(a => a.k === 's');
      if (s?.s) show(s.s);
    } else if (op === "'" || op === '"') {
      if (op === '"') { const n = nums(); gs.tw = n.at(-2) ?? gs.tw; gs.tc = n.at(-1) ?? gs.tc; }
      moveText(gs, 0, -gs.tl);
      const s = [...args].reverse().find(a => a.k === 's');
      if (s?.s) show(s.s);
    } else if (op === 'TJ') {
      const start = args.findIndex(a => a.raw === '[');
      const items = start >= 0 ? args.slice(start + 1).filter(a => a.raw !== ']') : args;
      let noted = false;
      for (const it of items) {
        if (it.k === 'n') {
          const adv = tjNumberAdvance(gs, it.n ?? 0);
          applyAdvance(gs, adv.tx, adv.ty);
        } else if (it.k === 's' && it.s) {
          if (!noted) { note(); noted = true; }
          const adv = showAdvance(gs, it.s);
          applyAdvance(gs, adv.tx, adv.ty);
        }
      }
    }
    args = [];
  }
  return paints;
}

/** Strip painted text whose glyphs intersect any of the boxes (PDF user space). Rewrites page content streams only; text inside Form XObjects invoked via Do is not stripped yet. */
export function stripTextInBoxes(doc: PDFDocument, pageIndex: number, boxes: StripBox[], keep: StripBox[] = []): void {
  if (!boxes.length) return;
  const page = doc.getPage(pageIndex);
  const raw = concatContents(doc, page);
  if (!raw.length) return;
  const toks = tokenize(raw);
  const rewritten = rewrite(toks, boxes, pageResources(page), doc, new Map(), keep);
  const stream = doc.context.flateStream(rewritten);
  page.node.set(PDFName.of('Contents'), doc.context.register(stream));
}
