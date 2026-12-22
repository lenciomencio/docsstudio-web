import type { SheetModel } from './xlsxio';
import { addr } from './formula';

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Clusters PDF text items by Y (rows) and X (columns) into a clean Excel SheetModel
 * with auto-fitted column widths.
 */
export function clusterPdfItemsToGrid(items: PdfTextItem[], sheetName = 'Tabela 1'): SheetModel {
  const clean = items.filter(it => it.str && it.str.trim());
  if (!clean.length) return { name: sheetName, cells: {} };

  // Sort top-to-bottom (y ascending in display coordinates), then left-to-right
  const sorted = [...clean].sort((a, b) => a.y - b.y || a.x - b.x);

  // 1. Group into rows by Y tolerance (~0.6 * font height, min 5pt)
  const rows: PdfTextItem[][] = [];
  for (const it of sorted) {
    const tol = Math.max(5, (it.h || 10) * 0.65);
    const last = rows[rows.length - 1];
    if (last && Math.abs(last[0].y - it.y) <= tol) {
      last.push(it);
    } else {
      rows.push([it]);
    }
  }
  for (const r of rows) r.sort((a, b) => a.x - b.x);

  // 2. Discover column X anchors by clustering X positions across all rows
  const xs = sorted.map(it => it.x).sort((a, b) => a - b);
  const colAnchors: number[] = [];
  for (const x of xs) {
    if (!colAnchors.length || x - colAnchors[colAnchors.length - 1] > 28) {
      colAnchors.push(x);
    }
  }

  // 3. Populate cells, merging adjacent words that fall in the same column
  const cells: Record<string, string> = {};
  const colMaxLen: Record<number, number> = {};
  rows.forEach((row, rIdx) => {
    for (const it of row) {
      // Find nearest column anchor
      let bestC = 0;
      let bestDist = Infinity;
      for (let c = 0; c < colAnchors.length; c++) {
        const d = Math.abs(it.x - colAnchors[c]);
        if (d < bestDist) { bestDist = d; bestC = c; }
      }
      const key = addr(bestC, rIdx);
      const val = it.str.trim();
      cells[key] = cells[key] ? (cells[key] + ' ' + val) : val;
      colMaxLen[bestC] = Math.max(colMaxLen[bestC] || 8, cells[key].length);
    }
  });

  const colWidths: Record<number, number> = {};
  for (const [cStr, len] of Object.entries(colMaxLen)) {
    colWidths[Number(cStr)] = Math.max(84, Math.min(300, len * 8.5 + 24));
  }
  return { name: sheetName, cells, colWidths };
}

/** Converts extracted PDF page items into clean Word HTML paragraphs and headings. */
export function pdfPagesToHtml(pages: PdfTextItem[][]): string {
  const htmlParts: string[] = [];
  for (const items of pages) {
    const clean = items.filter(it => it.str && it.str.trim());
    if (!clean.length) continue;
    const sorted = [...clean].sort((a, b) => a.y - b.y || a.x - b.x);
    const lines: { text: string; h: number; y: number }[] = [];
    for (const it of sorted) {
      const tol = Math.max(5, (it.h || 10) * 0.65);
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - it.y) <= tol) {
        last.text += ' ' + it.str.trim();
        last.h = Math.max(last.h, it.h || 10);
      } else {
        lines.push({ text: it.str.trim(), h: it.h || 10, y: it.y });
      }
    }
    const avgH = lines.reduce((s, l) => s + l.h, 0) / Math.max(1, lines.length);
    for (const line of lines) {
      const esc = line.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      if (line.h >= avgH * 1.28 && line.text.length < 110) {
        htmlParts.push('<h2>' + esc + '</h2>');
      } else {
        htmlParts.push('<p>' + esc + '</p>');
      }
    }
  }
  return htmlParts.join('') || '<p><br></p>';
}
