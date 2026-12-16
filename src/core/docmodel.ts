// Intermediate rich-text document model used for .docx and PDF export.
import { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType, ImageRun, Table, TableRow, TableCell, WidthType, LevelFormat } from 'docx';
import { PDFDocument, PDFFont, rgb, degrees, PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { hasRTL, firstStrongDir, embedRtlFont, drawRtlText, rtlWidth, RtlFont } from './rtltext';

export interface Run { text: string; b?: boolean; i?: boolean; u?: boolean }
export type Align = 'left' | 'center' | 'right' | 'justify';
export interface ImageData { data: Uint8Array; type: 'png' | 'jpg'; w: number; h: number }
export interface Block {
  rtl?: boolean;
  kind: 'p' | 'h1' | 'h2' | 'h3' | 'li' | 'img' | 'table';
  list?: 'ul' | 'ol';
  level?: number;
  listId?: number;
  align?: Align;
  runs: Run[];
  img?: ImageData;
  rows?: Run[][][];
}

const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED } as const;

function textRuns(runs: Run[], extra: { size?: number; rtl?: boolean } = {}): TextRun[] {
  const out: TextRun[] = [];
  for (const r of runs) {
    const lines = r.text.split('\n');
    lines.forEach((line, idx) => {
      out.push(new TextRun({ text: line, bold: r.b, italics: r.i, underline: r.u ? {} : undefined, break: idx > 0 ? 1 : undefined, size: extra.size, rightToLeft: extra.rtl || undefined }));
    });
  }
  return out;
}

export async function blocksToDocx(blocks: Block[], title = 'Dokument'): Promise<Uint8Array> {
  const children: (Paragraph | Table)[] = [];
  const rtlOf = (b: Block) => b.rtl ?? firstStrongDir(b.kind === 'table' ? (b.rows ?? []).flat().flat().map(r => r.text).join(' ') : b.runs.map(r => r.text).join('')) === 'rtl';
  const olIds = new Set<number>();
  for (const b of blocks) {
    const alignment = b.align ? ALIGN[b.align] : undefined;
    if (b.kind === 'img' && b.img) {
      const maxW = 600; const scale = Math.min(1, maxW / b.img.w);
      children.push(new Paragraph({ alignment, children: [new ImageRun({ type: b.img.type, data: b.img.data, transformation: { width: Math.round(b.img.w * scale), height: Math.round(b.img.h * scale) } })] }));
    } else if (b.kind === 'table' && b.rows?.length) {
      const cols = Math.max(...b.rows.map(r => r.length));
      children.push(new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: b.rows.map(r => new TableRow({ children: Array.from({ length: cols }, (_, i) => new TableCell({ children: [new Paragraph({ bidirectional: firstStrongDir((r[i] ?? []).map(x => x.text).join('')) === 'rtl' || undefined, children: textRuns(r[i] ?? [], { rtl: firstStrongDir((r[i] ?? []).map(x => x.text).join('')) === 'rtl' }) })] })) })),
      }));
    } else if (b.kind === 'li') {
      const level = Math.min(b.level ?? 0, 8);
      if (b.list === 'ol') { olIds.add(b.listId ?? 0); children.push(new Paragraph({ alignment, bidirectional: rtlOf(b) || undefined, children: textRuns(b.runs, { rtl: rtlOf(b) }), numbering: { reference: 'ds-num', level, instance: b.listId ?? 0 } })); }
      else children.push(new Paragraph({ alignment, bidirectional: rtlOf(b) || undefined, children: textRuns(b.runs, { rtl: rtlOf(b) }), bullet: { level } }));
    } else {
      const heading = b.kind === 'h1' ? HeadingLevel.HEADING_1 : b.kind === 'h2' ? HeadingLevel.HEADING_2 : b.kind === 'h3' ? HeadingLevel.HEADING_3 : undefined;
      children.push(new Paragraph({ alignment, heading, bidirectional: rtlOf(b) || undefined, children: textRuns(b.runs, { rtl: rtlOf(b) }) }));
    }
  }
  const doc = new Document({
    title,
    creator: 'DocsStudio',
    numbering: { config: [{ reference: 'ds-num', levels: Array.from({ length: 9 }, (_, l) => ({ level: l, format: LevelFormat.DECIMAL, text: '%' + (l + 1) + '.', alignment: AlignmentType.START, style: { paragraph: { indent: { left: 720 * (l + 1), hanging: 360 } } } })) }] },
    styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
    sections: [{ children }],
  });
  const buf = await Packer.toArrayBuffer(doc);
  return new Uint8Array(buf);
}

// ---------------- PDF export (simple flow layout) ----------------
export interface PdfFonts { regular: Uint8Array; bold: Uint8Array; arabic?: Uint8Array }
const A4: [number, number] = [595.28, 841.89];
const M = 56;

interface Word { text: string; font: PDFFont; size: number; i?: boolean; u?: boolean; w: number; space: number; br?: boolean; rtlFont?: RtlFont }

export async function blocksToPdf(blocks: Block[], fonts: PdfFonts): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const reg = await pdf.embedFont(fonts.regular, { subset: true });
  const bold = await pdf.embedFont(fonts.bold, { subset: true });
  const arabic = fonts.arabic ? await embedRtlFont(pdf, fonts.arabic) : undefined;
  let page: PDFPage = pdf.addPage(A4);
  let y = A4[1] - M;
  const maxW = A4[0] - 2 * M;
  const newPage = () => { page = pdf.addPage(A4); y = A4[1] - M; };
  const ensure = (h: number) => { if (y - h < M) newPage(); };

  const toWords = (runs: Run[], size: number, forceBold = false): Word[] => {
    const words: Word[] = [];
    for (const r of runs) {
      const font = r.b || forceBold ? bold : reg;
      const lines = r.text.split('\n');
      lines.forEach((line, li) => {
        if (li > 0) words.push({ text: '', font, size, w: 0, space: 0, br: true });
        const parts = line.split(/(\s+)/);
        for (const part of parts) {
          if (part === '') continue;
          if (/^\s+$/.test(part)) { if (words.length) words[words.length - 1].space += font.widthOfTextAtSize(' ', size); continue; }
          const rf = arabic && hasRTL(part) ? arabic : undefined;
          words.push({ text: part, font, size, i: r.i, u: r.u, w: rf ? rtlWidth(rf, part, size) : safeWidth(font, part, size), space: 0, rtlFont: rf });
        }
      });
    }
    return words;
  };

  const layoutLines = (words: Word[], width: number): Word[][] => {
    const lines: Word[][] = [];
    let cur: Word[] = []; let curW = 0;
    for (const w of words) {
      if (w.br) { lines.push(cur); cur = []; curW = 0; continue; }
      // break very long words
      if (w.w > width) {
        let s = w.text;
        while (s.length) {
          let n = s.length;
          while (n > 1 && safeWidth(w.font, s.slice(0, n), w.size) > width) n--;
          const piece = { ...w, text: s.slice(0, n), w: safeWidth(w.font, s.slice(0, n), w.size), space: n === s.length ? w.space : 0 };
          if (cur.length) { lines.push(cur); cur = []; curW = 0; }
          cur.push(piece); curW = piece.w + piece.space; s = s.slice(n);
        }
        continue;
      }
      const prevSpace = cur.length ? cur[cur.length - 1].space : 0;
      if (cur.length && curW + w.w > width) { lines.push(cur); cur = []; curW = 0; }
      else if (cur.length) curW += 0; // space already counted
      cur.push(w); curW += w.w + w.space;
      void prevSpace;
    }
    if (cur.length || !lines.length) lines.push(cur);
    return lines;
  };

  const drawLines = (lines: Word[][], x0: number, width: number, size: number, align: Align, lh: number) => {
    lines.forEach((line, li) => {
      ensure(lh);
      const base = y - size;
      const rtlLine = line.some(w => w.rtlFont) || (align !== 'left' && line.some(w => hasRTL(w.text)));
      const baseDir = rtlLine ? firstStrongDir(line.map(w => w.text).join(' ')) : undefined;
      const rtlPara = baseDir === 'rtl';
      const contentW = line.reduce((a, w, i) => a + w.w + (i < line.length - 1 ? w.space : 0), 0);
      // visual order of words: for an RTL paragraph the first logical word is on the right
      const order = line.map((_, i) => i);
      if (rtlPara) order.reverse();
      const visualLevel = (w: Word) => (hasRTL(w.text) ? 1 : 0);
      let x = x0;
      let extra = 0;
      if (align === 'center') x = x0 + (width - contentW) / 2;
      else if (align === 'right' || ((align === 'left' || align === 'justify') && rtlPara)) x = x0 + width - contentW;
      else if (align === 'justify' && !rtlPara && li < lines.length - 1 && line.length > 1) extra = (width - contentW) / (line.length - 1);
      void visualLevel;
      for (let k = 0; k < order.length; k++) {
        const i = order[k];
        const w = line[i];
        if (w.text) {
          try {
            if (w.rtlFont) drawRtlText(page, w.text, { x, y: base, size: w.size, font: w.rtlFont, color: rgb(0.1, 0.1, 0.12), xSkewDeg: w.i ? 12 : undefined });
            else page.drawText(w.text, { x, y: base, size: w.size, font: w.font, color: rgb(0.1, 0.1, 0.12), xSkew: w.i ? degrees(12) : undefined });
          } catch { /* unsupported glyphs */ }
          if (w.u) page.drawLine({ start: { x, y: base - 1.5 }, end: { x: x + w.w, y: base - 1.5 }, thickness: 0.6, color: rgb(0.1, 0.1, 0.12) });
        }
        x += w.w + (k < order.length - 1 ? (rtlPara ? line[order[k + 1]].space : w.space) + extra : 0);
      }
      y -= lh;
    });
  };

  const counters = new Map<string, number>();
  for (const b of blocks) {
    const align = b.align ?? 'left';
    if (b.kind === 'img' && b.img) {
      let w = Math.min(maxW, b.img.w * 0.75), h = (b.img.h / b.img.w) * w;
      if (h > A4[1] - 2 * M) { h = A4[1] - 2 * M; w = (b.img.w / b.img.h) * h; }
      ensure(h + 8);
      const img = b.img.type === 'png' ? await pdf.embedPng(b.img.data) : await pdf.embedJpg(b.img.data);
      const x = align === 'center' ? M + (maxW - w) / 2 : align === 'right' ? M + maxW - w : M;
      page.drawImage(img, { x, y: y - h, width: w, height: h });
      y -= h + 8;
      continue;
    }
    if (b.kind === 'table' && b.rows?.length) {
      const cols = Math.max(...b.rows.map(r => r.length));
      const cw = maxW / cols, size = 10, lh = 13, pad = 4;
      for (const row of b.rows) {
        const cellLines = Array.from({ length: cols }, (_, i) => layoutLines(toWords(row[i] ?? [], size), cw - 2 * pad));
        const rh = Math.max(...cellLines.map(l => l.length)) * lh + 2 * pad;
        ensure(rh);
        const top = y;
        cellLines.forEach((lines, i) => {
          page.drawRectangle({ x: M + i * cw, y: top - rh, width: cw, height: rh, borderColor: rgb(0.6, 0.6, 0.65), borderWidth: 0.6 });
          y = top - pad;
          drawLines(lines, M + i * cw + pad, cw - 2 * pad, size, 'left', lh);
        });
        y = top - rh;
      }
      y -= 8;
      continue;
    }
    const size = b.kind === 'h1' ? 22 : b.kind === 'h2' ? 17 : b.kind === 'h3' ? 14 : 11;
    const isHeading = b.kind.startsWith('h');
    const lh = size * 1.38;
    let x0 = M, width = maxW;
    let words = toWords(b.runs, size, isHeading);
    if (b.kind === 'li') {
      const level = b.level ?? 0;
      x0 = M + 18 * (level + 1); width = maxW - 18 * (level + 1);
      let marker = '•';
      if (b.list === 'ol') { const key = (b.listId ?? 0) + ':' + level; const n = (counters.get(key) ?? 0) + 1; counters.set(key, n); marker = n + '.'; }
      ensure(lh);
      try { page.drawText(marker, { x: x0 - 14, y: y - size, size, font: reg, color: rgb(0.1, 0.1, 0.12) }); } catch { /* */ }
    }
    if (isHeading) { y -= size * 0.4; ensure(lh * 2); }
    if (!words.length) { y -= lh; continue; }
    drawLines(layoutLines(words, width), x0, width, size, align, lh);
    y -= isHeading ? size * 0.3 : 5;
  }
  return await pdf.save();
}

function safeWidth(font: PDFFont, s: string, size: number): number {
  try { return font.widthOfTextAtSize(s, size); } catch { return s.length * size * 0.5; }
}

export function plainText(blocks: Block[]): string {
  return blocks.map(b => b.kind === 'table' ? (b.rows ?? []).map(r => r.map(c => c.map(x => x.text).join('')).join('\t')).join('\n') : b.runs.map(r => r.text).join('')).join('\n');
}
