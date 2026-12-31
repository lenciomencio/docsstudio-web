import * as XLSX from 'xlsx';
import { Engine, SheetInput, OrigCell, parseAddr, addr, isError, displayValue, parseLiteral } from './formula';

export interface SheetModel extends SheetInput { colWidths?: Record<number, number> }
export type { OrigCell };

export function newWorkbook(prefix = 'List'): SheetModel[] { return [{ name: prefix + '1', cells: {} }]; }

export function fromXlsx(data: ArrayBuffer | Uint8Array, isCsv = false): SheetModel[] {
  const wb = isCsv
    ? XLSX.read(new TextDecoder().decode(data instanceof Uint8Array ? data : new Uint8Array(data)), { type: 'string', raw: true })
    : XLSX.read(data, { type: 'array', cellFormula: true, cellNF: true, cellText: true });
  const out: SheetModel[] = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const cells: Record<string, string> = {};
    const orig: Record<string, OrigCell> = {};
    for (const key of Object.keys(ws)) {
      if (key.startsWith('!')) continue;
      const c = ws[key] as XLSX.CellObject;
      const p = parseAddr(key); if (!p) continue;
      let raw = '';
      if (c.f) raw = '=' + c.f;
      else if (c.t === 'n') {
        const shown = c.w != null ? String(c.w) : '';
        const date = !!(c.z && XLSX.SSF.is_date(c.z as string) && shown);
        const padded = /^0\d/.test(shown);
        const unsafe = typeof c.v === 'number' && !Number.isSafeInteger(c.v) && Math.abs(c.v) > Number.MAX_SAFE_INTEGER && !!shown;
        raw = date || padded || unsafe ? shown : String(c.v);
      }
      else if (c.t === 'b') raw = c.v ? 'TRUE' : 'FALSE';
      else if (c.t === 'e') raw = c.w ?? '#ERROR!';
      else if (c.t === 'd') raw = c.w ?? String(c.v);
      else raw = c.v == null ? '' : String(c.v);
      if (raw !== '') {
        const a = addr(p.c, p.r);
        cells[a] = raw;
        orig[a] = { raw, t: c.f ? 'f' : String(c.t || 's'), v: c.v as string | number | boolean | undefined, z: c.z != null ? String(c.z) : undefined, w: c.w != null ? String(c.w) : undefined, f: c.f };
      }
    }
    const colWidths: Record<number, number> = {};
    (ws['!cols'] || []).forEach((col, i) => { if (col && (col.wpx || col.wch)) colWidths[i] = col.wpx ?? Math.round((col.wch ?? 10) * 7 + 10); });
    out.push({ name, cells, colWidths, orig });
  }
  return out.length ? out : [{ name: 'Sheet1', cells: {} }];
}

export function usedRange(cells: Record<string, string>): { maxC: number; maxR: number } {
  let maxC = -1, maxR = -1;
  for (const k of Object.keys(cells)) { const p = parseAddr(k); if (p && cells[k] !== '') { maxC = Math.max(maxC, p.c); maxR = Math.max(maxR, p.r); } }
  return { maxC, maxR };
}

export function toWorkbook(sheets: SheetModel[]): XLSX.WorkBook {
  const engine = new Engine(sheets);
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws: XLSX.WorkSheet = {};
    const { maxC, maxR } = usedRange(s.cells);
    for (const [k, raw] of Object.entries(s.cells)) {
      if (raw === '') continue;
      const kept = s.orig?.[k];
      if (kept && kept.raw === raw) {
        ws[k] = kept.f ? formulaCell(kept, engine.get(s.name, k)) : origToCell(kept, raw);
        continue;
      }
      if (raw.startsWith('=') && raw.length > 1) {
        const v = engine.get(s.name, k);
        const cell: XLSX.CellObject = { t: 'n', f: raw.slice(1) };
        if (isError(v)) { cell.t = 'e'; cell.w = v.error; }
        else if (typeof v === 'number') { cell.t = 'n'; cell.v = v; }
        else if (typeof v === 'boolean') { cell.t = 'b'; cell.v = v; }
        else { cell.t = 's'; cell.v = v ?? ''; }
        ws[k] = cell;
      } else {
        const v = parseLiteral(raw);
        if (typeof v === 'number') ws[k] = { t: 'n', v };
        else if (typeof v === 'boolean') ws[k] = { t: 'b', v };
        else ws[k] = { t: 's', v: raw };
      }
    }
    ws['!ref'] = maxC < 0 ? 'A1' : 'A1:' + addr(maxC, maxR);
    if (s.colWidths) { const cols: XLSX.ColInfo[] = []; for (const [i, w] of Object.entries(s.colWidths)) cols[+i] = { wpx: w }; ws['!cols'] = cols; }
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  }
  return wb;
}

/** Preserved formula: keep the original formula and number format, write the freshly computed value, drop stale w. */
function formulaCell(kept: OrigCell, v: ReturnType<Engine['get']>): XLSX.CellObject {
  const cell: XLSX.CellObject = { t: 'n', f: kept.f };
  if (kept.z) cell.z = kept.z;
  if (isError(v)) { cell.t = 'e'; cell.w = v.error; }
  else if (typeof v === 'number') { cell.t = 'n'; cell.v = v; }
  else if (typeof v === 'boolean') { cell.t = 'b'; cell.v = v; }
  else { cell.t = 's'; cell.v = v ?? ''; }
  return cell;
}

function origToCell(kept: OrigCell, raw: string): XLSX.CellObject {
  if (kept.t === 'n' && typeof kept.v === 'number') {
    const cell: XLSX.CellObject = { t: 'n', v: kept.v };
    if (kept.z) cell.z = kept.z;
    if (kept.w) cell.w = kept.w;
    return cell;
  }
  if (kept.t === 'b') return { t: 'b', v: !!kept.v };
  if (kept.t === 'd') return { t: 'd', v: kept.v as any, z: kept.z, w: kept.w };
  if (kept.t === 'e') return { t: 'e', v: kept.v as any, w: kept.w ?? raw };
  return { t: 's', v: kept.v != null ? String(kept.v) : raw };
}

export function toXlsxBytes(sheets: SheetModel[]): Uint8Array {
  const out = XLSX.write(toWorkbook(sheets), { type: 'array', bookType: 'xlsx', compression: true });
  return new Uint8Array(out as ArrayBuffer);
}

export function toCsv(sheet: SheetModel, all: SheetModel[]): string {
  const engine = new Engine(all);
  const { maxC, maxR } = usedRange(sheet.cells);
  const lines: string[] = [];
  for (let r = 0; r <= maxR; r++) {
    const row: string[] = [];
    for (let c = 0; c <= maxC; c++) {
      const s = displayValue(engine.get(sheet.name, addr(c, r)));
      row.push(/[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s);
    }
    lines.push(row.join(','));
  }
  return lines.join('\r\n');
}

/** Shift cell references in all formulas when inserting/deleting rows or columns. */
export function shiftSheet(sheets: SheetModel[], sheetName: string, axis: 'row' | 'col', at: number, delta: number): void {
  const target = sheets.find(s => s.name === sheetName);
  if (!target) return;
  const moveKey = (k: string): string | null => {
    const p = parseAddr(k)!;
    const idx = axis === 'row' ? p.r : p.c;
    if (delta < 0 && idx >= at && idx < at - delta) return null; // deleted
    if (idx >= at) return axis === 'row' ? addr(p.c, p.r + delta) : addr(p.c + delta, p.r);
    return k;
  };
  const newCells: Record<string, string> = {};
  for (const [k, v] of Object.entries(target.cells)) { const nk = moveKey(k); if (nk) newCells[nk] = v; }
  target.cells = newCells;
  if (target.orig) {
    const next: Record<string, OrigCell> = {};
    for (const [k, v] of Object.entries(target.orig)) { const nk = moveKey(k); if (nk) next[nk] = v; }
    target.orig = next;
  }
  if (axis === 'col' && target.colWidths) {
    const cw: Record<number, number> = {};
    for (const [i, w] of Object.entries(target.colWidths)) { const n = +i; if (delta < 0 && n >= at && n < at - delta) continue; cw[n >= at ? n + delta : n] = w; }
    target.colWidths = cw;
  }
  // rewrite references
  const refRe = /((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?![A-Za-z0-9(])/gu;
  for (const s of sheets) {
    for (const [k, raw] of Object.entries(s.cells)) {
      if (!raw.startsWith('=')) continue;
      // skip string literals
      const parts = raw.split(/("(?:[^"]|"")*")/);
      const rewritten = parts.map((part, i) => i % 2 ? part : part.replace(refRe, (m, sh, d1, col, d2, row) => {
        let refSheet = s.name;
        if (sh) { refSheet = sh.slice(0, -1); if (refSheet.startsWith("'")) refSheet = refSheet.slice(1, -1).replace(/''/g, "'"); }
        if (refSheet.toLowerCase() !== sheetName.toLowerCase()) return m;
        let c = colIdx(col), r = parseInt(row, 10) - 1;
        const idx = axis === 'row' ? r : c;
        if (delta < 0 && idx >= at && idx < at - delta) return (sh || '') + '#REF!';
        if (idx >= at) { if (axis === 'row') r += delta; else c += delta; }
        return (sh || '') + d1 + colName(c) + d2 + (r + 1);
      })).join('');
      s.cells[k] = rewritten;
    }
  }
}
const colIdx = (c: string) => { let n = 0; for (const ch of c.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
const colName = (i: number) => { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
