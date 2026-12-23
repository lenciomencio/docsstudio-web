// Remembers per document which pages were translated, so the next visit can continue with the following pages.
// Only page numbers are kept (localStorage), never any text.
import { translatedName } from './pdfTranslate';

export const TRANSLATE_PROGRESS_KEY = 'ds_translate_progress_v1';
export const NEXT_PAGES = 10;
const MAX_DOCS = 200;
type Store = Pick<Storage, 'getItem' | 'setItem'>;
const local = (): Store | undefined => (typeof localStorage !== 'undefined' ? localStorage : undefined);

interface LangProgress { last: number; done: number[] }
interface DocProgress { lang: string; updated: number; langs: Record<string, LangProgress> }

/** Name + page count. The translated copy shares the key of its original, because its pages are the same ones. */
export const progressKey = (name: string, total: number) => translatedName(name).trim().toLowerCase() + '|' + total;

function load(st: Store | undefined): Record<string, DocProgress> {
  try { const v = JSON.parse(st?.getItem(TRANSLATE_PROGRESS_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

export function recordTranslated(name: string, total: number, lang: string, pages: number[], st: Store | undefined = local()): void {
  if (!st || !pages.length || total <= 0) return;
  const all = load(st), key = progressKey(name, total);
  const doc = all[key] ?? { lang, updated: 0, langs: {} };
  const prev = doc.langs[lang]?.done ?? [];
  doc.langs[lang] = { last: Math.max(...pages), done: [...new Set([...prev, ...pages])].sort((a, b) => a - b) };
  doc.lang = lang;
  doc.updated = Date.now();
  all[key] = doc;
  const keep = Object.entries(all).sort((a, b) => b[1].updated - a[1].updated).slice(0, MAX_DOCS);
  try { st.setItem(TRANSLATE_PROGRESS_KEY, JSON.stringify(Object.fromEntries(keep))); } catch { /* storage full: only the convenience is lost */ }
}

export interface TranslateProgress { last: number; lang: string; doneCount: number; next: { from: number; to: number } | null }

/** Null when nothing of this document was translated yet (into that language). */
export function translateProgress(name: string, total: number, lang?: string, st: Store | undefined = local()): TranslateProgress | null {
  if (total <= 0) return null;
  const doc = load(st)[progressKey(name, total)];
  const l = lang ?? doc?.lang;
  const p = l ? doc?.langs?.[l] : undefined;
  if (!p?.done?.length) return null;
  const done = new Set(p.done);
  const gapFrom = (n: number) => { while (n <= total && done.has(n)) n++; return n <= total ? n : 0; };
  const from = gapFrom(p.last + 1) || gapFrom(1); // after the end, go back to pages that were skipped
  let to = from;
  while (from && to < total && to - from + 1 < NEXT_PAGES && !done.has(to + 1)) to++;
  return { last: p.last, lang: l!, doneCount: done.size, next: from ? { from, to } : null };
}
