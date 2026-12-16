// Arabic / RTL text support for PDF output.
// pdf-lib + fontkit shape Arabic letters but lay the whole line out right-to-left, which reverses
// embedded Latin words and numbers. We shape with direction 'ltr' (logical order), then reorder
// glyph clusters with the Unicode bidi algorithm (bidi-js) and draw the glyphs ourselves.
import bidiFactory from 'bidi-js';
import { PDFDocument, PDFFont, PDFPage, PDFHexString, rgb, degrees, pushGraphicsState, popGraphicsState, beginText, endText, setFontAndSize, setFillingColor, rotateAndSkewTextRadiansAndTranslate } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

const bidi = bidiFactory();

export const hasRTL = (s: string) => /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(s);
export const hasArabic = (s: string) => /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(s);

/** 'rtl' if the first strong character is RTL, 'ltr' if it is LTR, otherwise undefined. */
export function firstStrongDir(s: string): 'rtl' | 'ltr' | undefined {
  for (const ch of s) {
    if (/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(ch)) return 'rtl';
    if (/\p{L}/u.test(ch)) return 'ltr';
  }
  return undefined;
}

export interface RtlFont { pdf: PDFFont; fk: any }

export async function embedRtlFont(pdf: PDFDocument, bytes: Uint8Array): Promise<RtlFont> {
  pdf.registerFontkit(fontkit);
  const f = await pdf.embedFont(bytes, { subset: false });
  return { pdf: f, fk: (fontkit as any).create(bytes) };
}

interface Cluster { glyphs: { id: number; xAdvance: number; xOffset: number; yOffset: number }[]; level: number }

/** Lay out a line and return glyph clusters in visual (left-to-right) order. Units: font units. */
export function visualClusters(fk: any, text: string, baseDir?: 'rtl' | 'ltr'): Cluster[] {
  const chars = Array.from(text);
  const { glyphs, positions } = fk.layout(chars.join(''), undefined, undefined, undefined, 'ltr');
  const levels: Uint8Array = bidi.getEmbeddingLevels(chars.join(''), baseDir).levels;
  // Map glyphs to clusters keyed by character index.
  const clusters: Cluster[] = [];
  let ci = 0;
  for (let gi = 0; gi < glyphs.length; gi++) {
    const g = glyphs[gi];
    const p = positions[gi];
    const item = { id: g.id, xAdvance: p.xAdvance, xOffset: p.xOffset, yOffset: p.yOffset };
    const cps: number[] = g.codePoints ?? [];
    if (cps.length === 0 && clusters.length) { clusters[clusters.length - 1].glyphs.push(item); continue; }
    const level = levels[Math.min(ci, Math.max(0, chars.length - 1))] ?? 0;
    clusters.push({ glyphs: [item], level });
    ci += Math.max(1, cps.length);
  }
  // UAX#9 rule L2: from the highest level down to the lowest odd level, reverse contiguous runs >= level.
  let max = 0, minOdd = Infinity;
  for (const c of clusters) { max = Math.max(max, c.level); if (c.level % 2 === 1) minOdd = Math.min(minOdd, c.level); }
  for (let lvl = max; lvl >= minOdd && minOdd !== Infinity; lvl--) {
    let i = 0;
    while (i < clusters.length) {
      if (clusters[i].level >= lvl) {
        let j = i;
        while (j + 1 < clusters.length && clusters[j + 1].level >= lvl) j++;
        const rev = clusters.slice(i, j + 1).reverse();
        clusters.splice(i, rev.length, ...rev);
        i = j + 1;
      } else i++;
    }
  }
  return clusters;
}

export function rtlWidth(font: RtlFont, text: string, size: number): number {
  const upm = font.fk.unitsPerEm || 1000;
  let w = 0;
  for (const c of visualClusters(font.fk, text)) for (const g of c.glyphs) w += g.xAdvance;
  return (w / upm) * size;
}

const registered = new WeakMap<any, Map<PDFFont, any>>();
const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');

/** Draw text (possibly Arabic) with correct shaping and bidi ordering. x,y = baseline start (left edge). */
export function drawRtlText(page: PDFPage, text: string, o: { x: number; y: number; size: number; font: RtlFont; color?: ReturnType<typeof rgb>; rotate?: number; xSkewDeg?: number; baseDir?: 'rtl' | 'ltr' }) {
  const upm = o.font.fk.unitsPerEm || 1000;
  const k = o.size / upm;
  const rot = ((o.rotate ?? 0) * Math.PI) / 180;
  const node: any = page.node;
  let key = registered.get(node)?.get(o.font.pdf);
  if (!key) { key = node.newFontDictionary(o.font.pdf.name, o.font.pdf.ref); if (!registered.has(node)) registered.set(node, new Map()); registered.get(node)!.set(o.font.pdf, key); }
  const ops: any[] = [
    pushGraphicsState(), beginText(), setFillingColor(o.color ?? rgb(0, 0, 0)), setFontAndSize(key, o.size),
    rotateAndSkewTextRadiansAndTranslate(rot, ((o.xSkewDeg ?? 0) * Math.PI) / 180, 0, o.x, o.y),
  ];
  const cos = Math.cos(rot), sin = Math.sin(rot);
  // absolute text matrix: glyph position within the line, rotated around the line origin (o.x, o.y)
  const tm = (x: number, y: number) => rotateAndSkewTextRadiansAndTranslate(rot, ((o.xSkewDeg ?? 0) * Math.PI) / 180, 0, o.x + x * cos - y * sin, o.y + x * sin + y * cos);
  let pen = 0;
  for (const c of visualClusters(o.font.fk, text, o.baseDir)) {
    let clusterAdvance = 0;
    for (const g of c.glyphs) {
      ops.push(tm(pen + (clusterAdvance + g.xOffset) * k, g.yOffset * k));
      ops.push(showHex(hex4(g.id)));
      clusterAdvance += g.xAdvance;
    }
    pen += clusterAdvance * k;
  }
  ops.push(endText(), popGraphicsState());
  page.pushOperators(...ops);
}

import { showText } from 'pdf-lib';
function showHex(h: string) { return showText(PDFHexString.of(h)); }
void degrees;
