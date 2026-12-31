// DocsStudio formula engine: arithmetic, comparisons, cell refs, ranges, cross-sheet refs, common functions.
export type ErrorValue = { error: string };
export type CellValue = number | string | boolean | null | ErrorValue;
/** Original Excel type of an imported cell that the user has not edited. */
export interface OrigCell { raw: string; t: string; v?: string | number | boolean; z?: string; w?: string; f?: string }
export interface SheetInput { name: string; cells: Record<string, string>; orig?: Record<string, OrigCell> }

export const isError = (v: unknown): v is ErrorValue => typeof v === 'object' && v !== null && 'error' in (v as object);
const err = (e: string): ErrorValue => ({ error: e });

export function colToIndex(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
export function indexToCol(i: number): string {
  let s = '';
  i += 1;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}
export function parseAddr(a: string): { c: number; r: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(a.trim());
  if (!m) return null;
  return { c: colToIndex(m[1]), r: parseInt(m[2], 10) - 1 };
}
export const addr = (c: number, r: number) => indexToCol(c) + (r + 1);

/** Parse literal typed input (non-formula) into a value. Accepts decimal comma. */
export function parseLiteral(raw: string): CellValue {
  const t = raw.trim();
  if (t === '') return null;
  // leading zeros and integers beyond IEEE precision stay text (IDs, postal codes)
  if (/^0\d+$/.test(t)) return raw;
  if (/^\d{16,}$/.test(t)) return raw;
  if (/^[-+]?\d+([.,]\d+)?([eE][-+]?\d+)?$/.test(t)) return parseFloat(t.replace(',', '.'));
  if (/^[-+]?\d*[.,]\d+$/.test(t)) return parseFloat(t.replace(',', '.'));
  if (/^[-+]?\d+([.,]\d+)?%$/.test(t)) return parseFloat(t.slice(0, -1).replace(',', '.')) / 100;
  const up = t.toUpperCase();
  if (up === 'TRUE' || up === 'TAČNO') return true;
  if (up === 'FALSE' || up === 'NETAČNO') return false;
  return raw;
}

// ---------- tokenizer ----------
type Tok = { t: 'num'; v: number } | { t: 'str'; v: string } | { t: 'ref'; sheet?: string; a: string } | { t: 'range'; sheet?: string; a: string; b: string }
  | { t: 'fn'; v: string } | { t: 'op'; v: string } | { t: 'lp' } | { t: 'rp' } | { t: 'sep' } | { t: 'bool'; v: boolean };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const refRe = /^(?:('(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(\$?[A-Za-z]{1,3}\$?\d+)(?::(\$?[A-Za-z]{1,3}\$?\d+))?/u;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^\d+(\.\d+)?([eE][-+]?\d+)?/.exec(rest)) || (m = /^\.\d+/.exec(rest))) { out.push({ t: 'num', v: parseFloat(m[0]) }); i += m[0].length; continue; }
    if (ch === '"') {
      let j = i + 1, s = '';
      while (j < src.length) { if (src[j] === '"') { if (src[j + 1] === '"') { s += '"'; j += 2; continue; } break; } s += src[j++]; }
      if (j >= src.length) throw new Error('#ERROR!');
      out.push({ t: 'str', v: s }); i = j + 1; continue;
    }
    if ((m = refRe.exec(rest))) {
      // function name check: letters followed by '(' is a function, not a ref
      const fnm = /^([A-Za-z][A-Za-z0-9.]*)\s*\(/.exec(rest);
      if (!(fnm && fnm[1].length >= m[0].length)) {
        let sheet = m[1];
        if (sheet && sheet.startsWith("'")) sheet = sheet.slice(1, -1).replace(/''/g, "'");
        if (m[3]) out.push({ t: 'range', sheet, a: m[2], b: m[3] }); else out.push({ t: 'ref', sheet, a: m[2] });
        i += m[0].length; continue;
      }
    }
    if ((m = /^([A-Za-z][A-Za-z0-9.]*)\s*\(/.exec(rest))) { out.push({ t: 'fn', v: m[1].toUpperCase() }); out.push({ t: 'lp' }); i += m[0].length; continue; }
    if ((m = /^(TRUE|FALSE)\b/i.exec(rest))) { out.push({ t: 'bool', v: m[1].toUpperCase() === 'TRUE' }); i += m[0].length; continue; }
    if ((m = /^(<=|>=|<>|[-+*/^&=<>%])/.exec(rest))) { out.push({ t: 'op', v: m[1] }); i += m[1].length; continue; }
    if (ch === '(') { out.push({ t: 'lp' }); i++; continue; }
    if (ch === ')') { out.push({ t: 'rp' }); i++; continue; }
    if (ch === ',' || ch === ';') { out.push({ t: 'sep' }); i++; continue; }
    throw new Error('#NAME?');
  }
  return out;
}

// ---------- parser (AST) ----------
type Node = { k: 'num'; v: number } | { k: 'str'; v: string } | { k: 'bool'; v: boolean } | { k: 'ref'; sheet?: string; a: string }
  | { k: 'range'; sheet?: string; a: string; b: string } | { k: 'un'; op: string; e: Node } | { k: 'pct'; e: Node }
  | { k: 'bin'; op: string; l: Node; r: Node } | { k: 'fn'; name: string; args: Node[] };

function parse(tokens: Tok[]): Node {
  let p = 0;
  const peek = () => tokens[p];
  const isOp = (...ops: string[]) => { const t = peek(); return !!t && t.t === 'op' && ops.includes(t.v); };
  function cmp(): Node { let l = concat(); while (isOp('=', '<>', '<', '>', '<=', '>=')) { const op = (tokens[p++] as any).v; l = { k: 'bin', op, l, r: concat() }; } return l; }
  function concat(): Node { let l = add(); while (isOp('&')) { p++; l = { k: 'bin', op: '&', l, r: add() }; } return l; }
  function add(): Node { let l = mul(); while (isOp('+', '-')) { const op = (tokens[p++] as any).v; l = { k: 'bin', op, l, r: mul() }; } return l; }
  function mul(): Node { let l = pow(); while (isOp('*', '/')) { const op = (tokens[p++] as any).v; l = { k: 'bin', op, l, r: pow() }; } return l; }
  function pow(): Node { let l = unary(); while (isOp('^')) { p++; l = { k: 'bin', op: '^', l, r: unary() }; } return l; }
  function unary(): Node { if (isOp('-', '+')) { const op = (tokens[p++] as any).v; return { k: 'un', op, e: unary() }; } return postfix(); }
  function postfix(): Node { let e = primary(); while (isOp('%')) { p++; e = { k: 'pct', e }; } return e; }
  function primary(): Node {
    const t = tokens[p++];
    if (!t) throw new Error('#ERROR!');
    switch (t.t) {
      case 'num': return { k: 'num', v: t.v };
      case 'str': return { k: 'str', v: t.v };
      case 'bool': return { k: 'bool', v: t.v };
      case 'ref': return { k: 'ref', sheet: t.sheet, a: t.a };
      case 'range': return { k: 'range', sheet: t.sheet, a: t.a, b: t.b };
      case 'lp': { const e = cmp(); if (peek()?.t !== 'rp') throw new Error('#ERROR!'); p++; return e; }
      case 'fn': {
        if (peek()?.t !== 'lp') throw new Error('#ERROR!');
        p++;
        const args: Node[] = [];
        if (peek()?.t === 'rp') { p++; return { k: 'fn', name: t.v, args }; }
        for (;;) {
          args.push(cmp());
          const n = tokens[p++];
          if (!n) throw new Error('#ERROR!');
          if (n.t === 'rp') break;
          if (n.t !== 'sep') throw new Error('#ERROR!');
        }
        return { k: 'fn', name: t.v, args };
      }
      default: throw new Error('#ERROR!');
    }
  }
  const n = cmp();
  if (p < tokens.length) throw new Error('#ERROR!');
  return n;
}

// ---------- evaluation ----------
type Val = CellValue | CellValue[]; // arrays come from ranges
const flatten = (vs: Val[]): CellValue[] => vs.flatMap(v => (Array.isArray(v) ? v : [v]));

function toNum(v: CellValue): number | ErrorValue {
  if (isError(v)) return v;
  if (v === null || v === '') return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = parseLiteral(v);
  return typeof n === 'number' ? n : err('#VALUE!');
}
const toStr = (v: CellValue): string => (v === null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'number' ? formatNumber(v) : isError(v) ? v.error : v);
function toBool(v: CellValue): boolean | ErrorValue {
  if (isError(v)) return v;
  if (typeof v === 'string') { const u = v.toUpperCase(); if (u === 'TRUE') return true; if (u === 'FALSE') return false; return err('#VALUE!'); }
  return !!v;
}
const nums = (vals: Val[]): number[] | ErrorValue => {
  const out: number[] = [];
  for (const v of vals) {
    if (Array.isArray(v)) { for (const x of v) { if (isError(x)) return x; if (typeof x === 'number') out.push(x); } }
    else { const n = toNum(v); if (isError(n)) return n; out.push(n); }
  }
  return out;
};

export function formatNumber(n: number): string {
  if (!isFinite(n)) return '#NUM!';
  if (Number.isInteger(n)) return String(n);
  return String(parseFloat(n.toPrecision(12)));
}

export class Engine {
  private sheets = new Map<string, Record<string, string>>();
  private orig = new Map<string, Record<string, OrigCell>>();
  private cache = new Map<string, CellValue>();
  private visiting = new Set<string>();
  constructor(sheets: SheetInput[]) { this.setSheets(sheets); }
  setSheets(sheets: SheetInput[]) {
    this.sheets.clear(); this.orig.clear();
    for (const s of sheets) { this.sheets.set(s.name, s.cells); if (s.orig) this.orig.set(s.name, s.orig); }
    this.cache.clear();
  }
  invalidate() { this.cache.clear(); }
  private findSheet(name: string): string | undefined {
    if (this.sheets.has(name)) return name;
    const low = name.toLowerCase();
    for (const k of this.sheets.keys()) if (k.toLowerCase() === low) return k;
    return undefined;
  }
  get(sheet: string, a: string): CellValue {
    const p = parseAddr(a);
    if (!p) return err('#REF!');
    const key = sheet + '!' + addr(p.c, p.r);
    if (this.cache.has(key)) return this.cache.get(key)!;
    if (this.visiting.has(key)) return err('#CIRC!');
    const raw = this.sheets.get(sheet)?.[addr(p.c, p.r)] ?? '';
    const kept = this.orig.get(sheet)?.[addr(p.c, p.r)];
    let v: CellValue;
    if (kept && kept.raw === raw && !kept.f) {
      // imported text/date/id that the user has not edited: do not reinterpret "=..." as a formula
      v = kept.t === 's' || kept.t === 'str' || kept.t === 'd' || raw.startsWith('=') ? raw : parseLiteral(raw);
    } else if (raw.startsWith('=') && raw.length > 1) {
      this.visiting.add(key);
      try { v = this.evalFormula(sheet, raw.slice(1)); }
      finally { this.visiting.delete(key); }
    } else v = parseLiteral(raw);
    this.cache.set(key, v);
    return v;
  }
  evalFormula(sheet: string, f: string): CellValue {
    let ast: Node;
    try { ast = parse(tokenize(f)); } catch (e) { return err((e as Error).message.startsWith('#') ? (e as Error).message : '#ERROR!'); }
    const v = this.ev(sheet, ast);
    if (Array.isArray(v)) return v.length ? v[0] : null;
    if (typeof v === 'number' && !isFinite(v)) return err('#NUM!');
    return v;
  }
  private range(sheet: string, a: string, b: string): CellValue[] | ErrorValue {
    const p = parseAddr(a), q = parseAddr(b);
    if (!p || !q) return err('#REF!');
    const out: CellValue[] = [];
    for (let r = Math.min(p.r, q.r); r <= Math.max(p.r, q.r); r++)
      for (let c = Math.min(p.c, q.c); c <= Math.max(p.c, q.c); c++) out.push(this.get(sheet, addr(c, r)));
    return out;
  }
  private ev(sheet: string, n: Node): Val {
    switch (n.k) {
      case 'num': return n.v;
      case 'str': return n.v;
      case 'bool': return n.v;
      case 'ref': { const s = n.sheet ? this.findSheet(n.sheet) : sheet; if (!s) return err('#REF!'); const v = this.get(s, n.a); return v === null ? null : v; }
      case 'range': { const s = n.sheet ? this.findSheet(n.sheet) : sheet; if (!s) return err('#REF!'); const r = this.range(s, n.a, n.b); return r; }
      case 'un': { const v = this.scalar(sheet, n.e); const x = toNum(v); if (isError(x)) return x; return n.op === '-' ? -x : x; }
      case 'pct': { const x = toNum(this.scalar(sheet, n.e)); return isError(x) ? x : x / 100; }
      case 'bin': {
        const l = this.scalar(sheet, n.l), r = this.scalar(sheet, n.r);
        if (isError(l)) return l;
        if (isError(r)) return r;
        if (n.op === '&') return toStr(l) + toStr(r);
        if (['=', '<>', '<', '>', '<=', '>='].includes(n.op)) {
          let a: any = l ?? 0, b: any = r ?? 0;
          if (typeof a === 'string' && typeof b === 'string') { a = a.toLowerCase(); b = b.toLowerCase(); }
          else if (typeof a !== typeof b) { const na = toNum(a), nb = toNum(b); if (!isError(na) && !isError(nb)) { a = na; b = nb; } else { a = toStr(a); b = toStr(b); } }
          switch (n.op) { case '=': return a === b; case '<>': return a !== b; case '<': return a < b; case '>': return a > b; case '<=': return a <= b; default: return a >= b; }
        }
        const x = toNum(l), y = toNum(r);
        if (isError(x)) return x;
        if (isError(y)) return y;
        switch (n.op) {
          case '+': return x + y;
          case '-': return x - y;
          case '*': return x * y;
          case '/': return y === 0 ? err('#DIV/0!') : x / y;
          case '^': return Math.pow(x, y);
        }
        return err('#ERROR!');
      }
      case 'fn': return this.call(sheet, n.name, n.args);
    }
  }
  private scalar(sheet: string, n: Node): CellValue {
    const v = this.ev(sheet, n);
    if (Array.isArray(v)) return v.length === 1 ? v[0] : err('#VALUE!');
    return v;
  }
  private call(sheet: string, name: string, args: Node[]): Val {
    const all = () => args.map(a => this.ev(sheet, a));
    const firstErr = (vals: Val[]) => flatten(vals).find(isError);
    switch (name) {
      case 'SUM': { const n = nums(all()); return isError(n) ? n : n.reduce((a, b) => a + b, 0); }
      case 'PRODUCT': { const n = nums(all()); return isError(n) ? n : n.reduce((a, b) => a * b, 1); }
      case 'AVERAGE': case 'PROSJEK': { const n = nums(all()); if (isError(n)) return n; return n.length ? n.reduce((a, b) => a + b, 0) / n.length : err('#DIV/0!'); }
      case 'MIN': { const n = nums(all()); return isError(n) ? n : n.length ? Math.min(...n) : 0; }
      case 'MAX': { const n = nums(all()); return isError(n) ? n : n.length ? Math.max(...n) : 0; }
      case 'COUNT': return flatten(all()).filter(v => typeof v === 'number').length;
      case 'COUNTA': return flatten(all()).filter(v => v !== null && v !== '').length;
      case 'IF': {
        if (args.length < 2) return err('#N/A');
        const c = toBool(this.scalar(sheet, args[0]));
        if (isError(c)) return c;
        if (c) return this.scalar(sheet, args[1]);
        return args.length > 2 ? this.scalar(sheet, args[2]) : false;
      }
      case 'AND': { const vs = flatten(all()); const e = vs.find(isError); if (e) return e; return vs.every(v => toBool(v) === true); }
      case 'OR': { const vs = flatten(all()); const e = vs.find(isError); if (e) return e; return vs.some(v => toBool(v) === true); }
      case 'NOT': { const b = toBool(this.scalar(sheet, args[0])); return isError(b) ? b : !b; }
      case 'ROUND': case 'ROUNDUP': case 'ROUNDDOWN': {
        const x = toNum(this.scalar(sheet, args[0])); const d = args[1] ? toNum(this.scalar(sheet, args[1])) : 0;
        if (isError(x)) return x; if (isError(d)) return d;
        const f = Math.pow(10, d);
        const m = name === 'ROUND' ? Math.round : name === 'ROUNDUP' ? (v: number) => Math.sign(v) * Math.ceil(Math.abs(v)) : (v: number) => Math.sign(v) * Math.floor(Math.abs(v));
        return m(x * f + (name === 'ROUND' ? Math.sign(x) * 1e-9 : 0)) / f;
      }
      case 'ABS': { const x = toNum(this.scalar(sheet, args[0])); return isError(x) ? x : Math.abs(x); }
      case 'SQRT': { const x = toNum(this.scalar(sheet, args[0])); return isError(x) ? x : x < 0 ? err('#NUM!') : Math.sqrt(x); }
      case 'POWER': { const x = toNum(this.scalar(sheet, args[0])), y = toNum(this.scalar(sheet, args[1])); if (isError(x)) return x; if (isError(y)) return y; return Math.pow(x, y); }
      case 'MOD': { const x = toNum(this.scalar(sheet, args[0])), y = toNum(this.scalar(sheet, args[1])); if (isError(x)) return x; if (isError(y)) return y; return y === 0 ? err('#DIV/0!') : x - y * Math.floor(x / y); }
      case 'CONCAT': case 'CONCATENATE': { const vs = all(); const e = firstErr(vs); if (e) return e; return flatten(vs).map(toStr).join(''); }
      case 'LEN': { const v = this.scalar(sheet, args[0]); return isError(v) ? v : toStr(v).length; }
      case 'UPPER': { const v = this.scalar(sheet, args[0]); return isError(v) ? v : toStr(v).toUpperCase(); }
      case 'LOWER': { const v = this.scalar(sheet, args[0]); return isError(v) ? v : toStr(v).toLowerCase(); }
      case 'PI': return Math.PI;
      default: return err('#NAME?');
    }
  }
}

export function displayValue(v: CellValue): string {
  if (v === null) return '';
  if (isError(v)) return v.error;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return formatNumber(v);
  return v;
}
