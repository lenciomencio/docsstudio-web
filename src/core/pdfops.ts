// PDF save pipeline: forms, page ops (order/rotate/delete/merge), annotations, signatures.
import { PDFDocument, rgb, degrees, LineCapStyle, BlendMode, PDFFont, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFOptionList, PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { hasRTL, embedRtlFont, drawRtlText, RtlFont } from './rtltext';

/** Sticky-note icon size in display points. */
export const NOTE_SIZE = 22;

export interface PageRef { src: number; index: number; rot: number } // rot = extra rotation (deg, cw) added by user
export type Annot =
  | { id: string; kind: 'text'; x: number; y: number; size: number; text: string; color: string }
  | { id: string; kind: 'ink'; strokes: [number, number][][]; width: number; color: string }
  | { id: string; kind: 'highlight'; x: number; y: number; w: number; h: number; color: string }
  | { id: string; kind: 'image'; x: number; y: number; w: number; h: number; src: string }
  // text markup made from a text selection; rects are [x, y, w, h] in display points
  | { id: string; kind: 'markup'; style: 'highlight' | 'underline' | 'strike'; rects: [number, number, number, number][]; color: string; text?: string; comment?: string }
  | { id: string; kind: 'note'; x: number; y: number; text: string; color: string }
  // line/arrow run from (x, y) to (x + w, y + h); w/h may be negative
  | { id: string; kind: 'shape'; shape: 'rect' | 'ellipse' | 'line' | 'arrow'; x: number; y: number; w: number; h: number; color: string; width: number }
  | { id: string; kind: 'redact'; x: number; y: number; w: number; h: number };
// Annotation coordinates are in "display points": PDF points of the page as displayed (after rotation), origin top-left.
export interface FieldInfo { key: string; src: number; name: string; type: 'text' | 'checkbox' | 'dropdown' | 'radio' | 'list' | 'other'; value: string | boolean; options?: string[]; multiline?: boolean }

export async function listFields(srcs: Uint8Array[]): Promise<FieldInfo[]> {
  const out: FieldInfo[] = [];
  for (let s = 0; s < srcs.length; s++) {
    let doc: PDFDocument;
    try { doc = await PDFDocument.load(srcs[s], { ignoreEncryption: true }); } catch { continue; }
    let fields;
    try { fields = doc.getForm().getFields(); } catch { continue; }
    for (const f of fields) {
      const name = f.getName(), key = s + ':' + name;
      try {
        if (f instanceof PDFTextField) out.push({ key, src: s, name, type: 'text', value: f.getText() ?? '', multiline: f.isMultiline() });
        else if (f instanceof PDFCheckBox) out.push({ key, src: s, name, type: 'checkbox', value: f.isChecked() });
        else if (f instanceof PDFDropdown) out.push({ key, src: s, name, type: 'dropdown', value: f.getSelected()[0] ?? '', options: f.getOptions() });
        else if (f instanceof PDFRadioGroup) out.push({ key, src: s, name, type: 'radio', value: f.getSelected() ?? '', options: f.getOptions() });
        else if (f instanceof PDFOptionList) out.push({ key, src: s, name, type: 'list', value: f.getSelected()[0] ?? '', options: f.getOptions() });
      } catch { /* skip broken field */ }
    }
  }
  return out;
}

export function hexToRgb(h: string) {
  const m = h.replace('#', '');
  const n = parseInt(m.length === 3 ? m.split('').map(c => c + c).join('') : m, 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

export function dataUrlBytes(u: string): { bytes: Uint8Array; mime: string } {
  const [head, b64] = u.split(',');
  const mime = /data:([^;]+)/.exec(head)?.[1] ?? 'image/png';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, mime };
}

/** Rotate annotation coordinates when a displayed page (width dw, height dh) is rotated by +90 (cw) or -90. */
export function rotateAnnots(annots: Annot[], dw: number, dh: number, dir: 90 | -90): Annot[] {
  const pt = (x: number, y: number): [number, number] => (dir === 90 ? [dh - y, x] : [y, dw - x]);
  const box = (x: number, y: number, w: number, h: number) => {
    const [ax, ay] = pt(x, y), [bx, by] = pt(x + w, y + h);
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
  };
  return annots.map(a => {
    if (a.kind === 'ink') return { ...a, strokes: a.strokes.map(s => s.map(([x, y]) => pt(x, y))) };
    if (a.kind === 'text') { const [x, y] = pt(a.x, a.y); return dir === 90 ? { ...a, x: x - a.size, y } : { ...a, x, y: y - a.size }; }
    if (a.kind === 'markup') return { ...a, rects: a.rects.map(([x, y, w, h]) => { const b = box(x, y, w, h); return [b.x, b.y, b.w, b.h] as [number, number, number, number]; }) };
    if (a.kind === 'note') { const [x, y] = pt(a.x, a.y); return { ...a, x, y }; }
    if (a.kind === 'shape' && (a.shape === 'line' || a.shape === 'arrow')) { const [x1, y1] = pt(a.x, a.y), [x2, y2] = pt(a.x + a.w, a.y + a.h); return { ...a, x: x1, y: y1, w: x2 - x1, h: y2 - y1 }; }
    return { ...a, ...box(a.x, a.y, a.w, a.h) };
  });
}

export interface SaveInput { srcs: Uint8Array[]; pages: PageRef[]; annots: Record<string, Annot[]>; pageKeys: string[]; fieldValues: Record<string, string | boolean>; flatten?: boolean; font?: Uint8Array; rtlFont?: Uint8Array }

export async function savePdf(inp: SaveInput): Promise<Uint8Array> {
  const docs: PDFDocument[] = [];
  for (const s of inp.srcs) docs.push(await PDFDocument.load(s, { ignoreEncryption: true }));
  // 1. form values
  for (let s = 0; s < docs.length; s++) {
    const entries = Object.entries(inp.fieldValues).filter(([k]) => k.startsWith(s + ':'));
    if (!entries.length && !inp.flatten) continue;
    const doc = docs[s];
    let form;
    try { form = doc.getForm(); } catch { continue; }
    let font: PDFFont | undefined;
    const wantsRtl = !!inp.rtlFont && entries.some(([, v]) => typeof v === 'string' && hasRTL(v));
    if (wantsRtl) { font = (await embedRtlFont(doc, inp.rtlFont!)).pdf; }
    else if (inp.font) { doc.registerFontkit(fontkit); font = await doc.embedFont(inp.font, { subset: false }); }
    for (const [k, v] of entries) {
      const name = k.slice(k.indexOf(':') + 1);
      try {
        const f = form.getField(name);
        if (f instanceof PDFTextField) { f.setText(String(v)); }
        else if (f instanceof PDFCheckBox) { v ? f.check() : f.uncheck(); }
        else if (f instanceof PDFDropdown) { if (v) f.select(String(v)); }
        else if (f instanceof PDFRadioGroup) { if (v) f.select(String(v)); }
        else if (f instanceof PDFOptionList) { if (v) f.select(String(v)); }
      } catch (e) { console.warn('field', name, e); }
    }
    try { if (font) form.updateFieldAppearances(font); } catch (e) { console.warn(e); }
  }
  const usedSrcs = new Set(inp.pages.map(p => p.src));
  const single = usedSrcs.size === 1;
  let out: PDFDocument;
  let outPages: PDFPage[] = [];
  if (single) {
    out = docs[[...usedSrcs][0]];
    const orig = out.getPages();
    const wanted = inp.pages.map(p => orig[p.index]);
    const identity = wanted.length === orig.length && wanted.every((p, i) => p === orig[i]);
    if (!identity) {
      for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
      const seen = new Set<PDFPage>();
      for (const p of wanted) {
        if (seen.has(p)) { const [copy] = await out.copyPages(out, [orig.indexOf(p)]); out.addPage(copy); }
        else { out.addPage(p); seen.add(p); }
      }
    }
    outPages = out.getPages();
    if (inp.flatten) { try { out.getForm().flatten(); } catch { /* */ } }
  } else {
    out = await PDFDocument.create();
    for (const d of docs) { try { const form = d.getForm(); if (form.getFields().length) form.flatten(); } catch { /* */ } }
    for (const p of inp.pages) { const [cp] = await out.copyPages(docs[p.src], [p.index]); out.addPage(cp); }
    outPages = out.getPages();
  }
  // 2. rotation + annotations
  let annotFont: PDFFont | undefined;
  let rtl: RtlFont | undefined;
  const rtlFor = async () => { if (!rtl && inp.rtlFont) rtl = await embedRtlFont(out, inp.rtlFont); return rtl; };
  for (let i = 0; i < inp.pages.length; i++) {
    const page = outPages[i];
    const ref = inp.pages[i];
    const base = page.getRotation().angle;
    const R = (((base + ref.rot) % 360) + 360) % 360;
    if (ref.rot) page.setRotation(degrees(R));
    const list = inp.annots[inp.pageKeys[i]] ?? [];
    if (!list.length) continue;
    const box = page.getCropBox();
    const W = box.width, H = box.height, ox = box.x, oy = box.y;
    const map = (X: number, Y: number): [number, number] => {
      switch (R) {
        case 90: return [ox + Y, oy + X];
        case 180: return [ox + W - X, oy + Y];
        case 270: return [ox + W - Y, oy + H - X];
        default: return [ox + X, oy + H - Y];
      }
    };
    for (const a of list) {
      if (a.kind === 'highlight') {
        const [x1, y1] = map(a.x, a.y), [x2, y2] = map(a.x + a.w, a.y + a.h);
        page.drawRectangle({ x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1), color: hexToRgb(a.color), opacity: 0.35 });
      } else if (a.kind === 'ink') {
        for (const s of a.strokes) {
          if (s.length === 1) { const [x, y] = map(s[0][0], s[0][1]); page.drawCircle({ x, y, size: a.width / 2, color: hexToRgb(a.color) }); continue; }
          for (let j = 1; j < s.length; j++) {
            const [x1, y1] = map(s[j - 1][0], s[j - 1][1]), [x2, y2] = map(s[j][0], s[j][1]);
            page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: a.width, color: hexToRgb(a.color), lineCap: LineCapStyle.Round });
          }
        }
      } else if (a.kind === 'text') {
        if (!annotFont) {
          if (inp.font) { out.registerFontkit(fontkit); annotFont = await out.embedFont(inp.font, { subset: true }); }
          else { const { StandardFonts } = await import('pdf-lib'); annotFont = await out.embedFont(StandardFonts.Helvetica); }
        }
        const lines = a.text.split('\n');
        for (let li = 0; li < lines.length; li++) {
          const line = lines[li];
          const [x, y] = map(a.x, a.y + a.size * (0.8 + li * 1.2));
          const rf = hasRTL(line) ? await rtlFor() : undefined;
          if (rf) { try { drawRtlText(page, line, { x, y, size: a.size, font: rf, color: hexToRgb(a.color), rotate: R }); } catch (e) { console.warn(e); } }
          else try { page.drawText(line, { x, y, size: a.size, font: annotFont, color: hexToRgb(a.color), rotate: degrees(R) }); } catch (e) { console.warn(e); }
        }
      } else if (a.kind === 'markup') {
        const c = hexToRgb(a.color);
        for (const [x, y, w, h] of a.rects) {
          if (a.style === 'highlight') { const r = rectPdf(map, x, y, w, h); page.drawRectangle({ ...r, color: c, opacity: 0.35, blendMode: BlendMode.Multiply }); }
          else {
            const ly = a.style === 'underline' ? y + h * 0.94 : y + h * 0.55;
            const [x1, y1] = map(x, ly), [x2, y2] = map(x + w, ly);
            page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: Math.max(0.8, h * 0.07), color: c });
          }
        }
        if (a.comment) {
          const { addNoteAnnotation } = await import('./pdftools');
          const [x, y, w] = a.rects[0]; const [px, py] = map(x + w, y);
          addNoteAnnotation(out, page, px, py + 20, a.comment, [1, 0.75, 0.1]);
        }
      } else if (a.kind === 'note') {
        const sz = NOTE_SIZE, r = rectPdf(map, a.x, a.y, sz, sz), c = hexToRgb(a.color);
        page.drawRectangle({ ...r, color: c, borderColor: rgb(0.45, 0.35, 0), borderWidth: 0.6 });
        for (let k = 0; k < 3; k++) { const [x1, y1] = map(a.x + 5, a.y + 7 + k * 5), [x2, y2] = map(a.x + sz - 5, a.y + 7 + k * 5); page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.8, color: rgb(0.35, 0.3, 0.1) }); }
        const { addNoteAnnotation } = await import('./pdftools');
        const col = a.color.replace('#', ''); const n = parseInt(col, 16);
        addNoteAnnotation(out, page, r.x, r.y + r.height, a.text, [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]);
      } else if (a.kind === 'shape') {
        const c = hexToRgb(a.color);
        if (a.shape === 'rect') page.drawRectangle({ ...rectPdf(map, a.x, a.y, a.w, a.h), borderColor: c, borderWidth: a.width });
        else if (a.shape === 'ellipse') { const r = rectPdf(map, a.x, a.y, a.w, a.h); page.drawEllipse({ x: r.x + r.width / 2, y: r.y + r.height / 2, xScale: r.width / 2, yScale: r.height / 2, borderColor: c, borderWidth: a.width }); }
        else {
          const seg = (ax: number, ay: number, bx: number, by: number) => { const [x1, y1] = map(ax, ay), [x2, y2] = map(bx, by); page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: a.width, color: c, lineCap: LineCapStyle.Round }); };
          seg(a.x, a.y, a.x + a.w, a.y + a.h);
          if (a.shape === 'arrow') for (const [hx, hy] of arrowHead(a.x, a.y, a.x + a.w, a.y + a.h, a.width)) seg(a.x + a.w, a.y + a.h, hx, hy);
        }
      } else if (a.kind === 'redact') {
        // only reached if redactions were not applied; the editor applies them (removing the content) before export
        page.drawRectangle({ ...rectPdf(map, a.x, a.y, a.w, a.h), color: rgb(0, 0, 0) });
      } else if (a.kind === 'image') {
        const { bytes, mime } = dataUrlBytes(a.src);
        const img = mime === 'image/jpeg' ? await out.embedJpg(bytes) : await out.embedPng(bytes);
        const [x, y] = map(a.x, a.y + a.h);
        page.drawImage(img, { x, y, width: a.w, height: a.h, rotate: degrees(R) });
      }
    }
  }
  return await out.save();
}

/** Axis-aligned PDF rectangle for a display-space box (rotations are multiples of 90). */
function rectPdf(map: (x: number, y: number) => [number, number], x: number, y: number, w: number, h: number) {
  const [ax, ay] = map(x, y), [bx, by] = map(x + w, y + h);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
}
/** End points of the two arrow-head strokes for an arrow from (x1,y1) to (x2,y2). */
export function arrowHead(x1: number, y1: number, x2: number, y2: number, width: number): [number, number][] {
  const ang = Math.atan2(y2 - y1, x2 - x1), len = Math.max(8, width * 5);
  return [[x2 - len * Math.cos(ang - 0.45), y2 - len * Math.sin(ang - 0.45)], [x2 - len * Math.cos(ang + 0.45), y2 - len * Math.sin(ang + 0.45)]];
}

export async function blankPdf(): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  d.addPage([595.28, 841.89]);
  return d.save();
}
