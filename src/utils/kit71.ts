// Shared helpers for the DocsStudio 7.1 modules (storage, dates, form controls, file output).
import { h } from '../ui';
import { bridge, bytesToBase64 } from '../android';
import { download } from '../share';
import { saveDoc, newId, type Meta } from '../store';
import { t71 } from '../i18n71';

export type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export const ls = (): KV | undefined => (typeof localStorage !== 'undefined' ? localStorage : undefined);

export function loadJson<T>(key: string, fallback: T, st: KV | undefined = ls()): T {
  try {
    const raw = st?.getItem(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    if (Array.isArray(fallback) !== Array.isArray(v)) return fallback;
    return v ?? fallback;
  } catch { return fallback; }
}
/** Throws when the browser storage is full, so nothing is silently lost. */
export function saveJson(key: string, val: unknown, st: KV | undefined = ls()): void {
  if (!st) return;
  try { st.setItem(key, JSON.stringify(val)); } catch { throw new Error(t71('storageFull')); }
}

export const uid = (p: string) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

const p2 = (n: number) => String(n).padStart(2, '0');
/** Local calendar day (not UTC): right also just after midnight. */
export const isoLocal = (d = new Date()) => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
export const isIso = (s?: string | null): s is string => {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d));
  return x.getUTCMonth() === m - 1 && x.getUTCDate() === d;
};
export function addDaysISO(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export function daysUntil(iso: string, now = new Date()): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
}
export const eur = (n: number) => n.toFixed(2) + ' €';
export const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function parseEur(raw: string): number {
  const s = raw.replace(/\s/g, '');
  const n = /,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  return Math.round(parseFloat(n) * 100) / 100;
}

// ---------- calendar ----------
const icsEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
export interface IcsEvent { title: string; iso: string; description?: string; alarmDays?: number[] }
/** One all-day event per item, each with its own reminders. */
export function buildIcs(events: IcsEvent[]): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//DocsStudio//7.1//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const e of events) {
    out.push('BEGIN:VEVENT', 'UID:' + uid('ds') + '@docsstudio.local', 'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + e.iso.replace(/-/g, ''), 'DTEND;VALUE=DATE:' + addDaysISO(e.iso, 1).replace(/-/g, ''),
      'SUMMARY:' + icsEsc(e.title));
    if (e.description) out.push('DESCRIPTION:' + icsEsc(e.description));
    for (const d of e.alarmDays ?? [3, 1]) out.push('BEGIN:VALARM', 'TRIGGER:-P' + d + 'D', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEsc(e.title), 'END:VALARM');
    out.push('END:VEVENT');
  }
  out.push('END:VCALENDAR', '');
  return out.join('\r\n');
}

export function saveBytes(filename: string, mime: string, bytes: Uint8Array): void {
  if (bridge) bridge.saveFile(filename, mime, bytesToBase64(bytes), 'share');
  else download(new Blob([bytes as BlobPart], { type: mime }), filename);
}
export const saveIcs = (name: string, events: IcsEvent[]) =>
  saveBytes(name.replace(/[\\/:*?"<>|]+/g, '_') + '.ics', 'text/calendar', new TextEncoder().encode(buildIcs(events)));

// ---------- documents ----------
/** Saves a PDF as a NEW document in the library and returns its id (never touches an existing document). */
export async function storeNewPdf(bytes: Uint8Array, name: string): Promise<string> {
  const { PDFDocument } = await import('pdf-lib');
  const d = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const meta: Meta = { id: newId(), name, type: 'pdf', updated: Date.now(), size: bytes.length };
  await saveDoc(meta, { srcs: [bytes], pages: d.getPages().map((_, i) => ({ src: 0, index: i, rot: 0, key: newId() })), annots: {}, flatten: false });
  bridge?.onSaved(meta.id, meta.name, meta.type);
  return meta.id;
}
export async function storeNewWord(html: string, name: string): Promise<string> {
  const meta: Meta = { id: newId(), name, type: 'docx', updated: Date.now() };
  await saveDoc(meta, { html });
  bridge?.onSaved(meta.id, meta.name, meta.type);
  return meta.id;
}

// ---------- form controls ----------
export const field = (label: string, el: HTMLElement) => h('label', { class: 'field' }, h('span', {}, label), el);
export const inp = (testid: string, value = '', props: Record<string, unknown> = {}) =>
  h('input', { class: 'input', type: 'text', 'data-testid': testid, dir: 'auto', value, ...props }) as HTMLInputElement;
export const area = (testid: string, value = '', rows = 3) => {
  const a = h('textarea', { class: 'input', rows: String(rows), 'data-testid': testid, dir: 'auto' }) as HTMLTextAreaElement;
  a.value = value;
  return a;
};
export const sel = (testid: string, opts: { value: string; label: string }[], value = '') => {
  const s = h('select', { class: 'input', 'data-testid': testid }, ...opts.map(o => h('option', { value: o.value }, o.label))) as HTMLSelectElement;
  s.value = value;
  if (s.selectedIndex < 0) s.selectedIndex = 0;
  return s;
};
export const btn = (label: string, testid: string, onclick: () => unknown, cls = '') =>
  h('button', { class: 'btn' + (cls ? ' ' + cls : ''), type: 'button', 'data-testid': testid, onclick }, label);
export const check = (label: string, testid: string, on = false) => {
  const box = h('input', { type: 'checkbox', checked: on, 'data-testid': testid }) as HTMLInputElement;
  return { box, el: h('label', { class: 'row k71-check' }, box, h('span', {}, label)) };
};
export const muted = (s: string) => h('p', { class: 'muted k71-note' }, s);
export const quote = (s: string) => h('blockquote', { class: 'k71-quote', dir: 'auto' }, s);
