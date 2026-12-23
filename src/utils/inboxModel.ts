// Numbers, badges and calendar entries of the Smart Inbox. Pure functions over the local records.
import { SETTLED, type DocCategory, type DocGroup, type InboxRecord, type MissingItem } from './smartInbox';
import { daysLeft } from './letterAssist';
import { KV, ls, loadJson, saveJson } from './kit71';

const GROUP_OF: Record<DocCategory, DocGroup> = {
  'Finanzamt': 'porezi', 'Krankenkasse': 'osiguranje', 'Stromrechnung / Račun': 'racuni', 'Mahnung': 'racuni', 'Arbeitsvertrag': 'posao',
  'Mietvertrag / Ugovor': 'ugovori', 'Bankovni izvod': 'bankarstvo', 'Behördenbrief': 'behoerden', 'Lični dokument': 'licno', 'Ostalo': 'ostalo',
};
export const groupOf = (r: Pick<InboxRecord, 'group' | 'category'>): DocGroup => r.group ?? GROUP_OF[r.category] ?? 'ostalo';

// ---------- calendar ----------
export const CALENDAR_KEY = 'ds_calendar_v1';
export interface CalendarEntry { id: string; title: string; dateISO: string; docId?: string; note?: string }

export const loadCalendar = (st: KV | undefined = ls()): CalendarEntry[] => {
  const v = loadJson<CalendarEntry[]>(CALENDAR_KEY, [], st);
  return Array.isArray(v) ? v : [];
};
/** One entry per document and day; saving the same deadline twice changes nothing. */
export function addCalendarEntry(e: Omit<CalendarEntry, 'id'>, st: KV | undefined = ls()): CalendarEntry {
  const all = loadCalendar(st);
  const same = all.find(x => x.dateISO === e.dateISO && (e.docId ? x.docId === e.docId : x.title === e.title));
  if (same) { Object.assign(same, e); saveJson(CALENDAR_KEY, all, st); return same; }
  const rec = { ...e, id: 'cal-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7) };
  saveJson(CALENDAR_KEY, [...all, rec], st);
  return rec;
}
export const removeCalendarEntry = (id: string, st: KV | undefined = ls()): void => saveJson(CALENDAR_KEY, loadCalendar(st).filter(x => x.id !== id), st);

// ---------- deadlines ----------
export interface DueItem { key: string; title: string; iso: string; days: number; docId?: string; entryId?: string; note?: string }
/** Open deadlines of the documents plus calendar entries, most urgent first. Settled documents do not count. */
export function dueItems(recs: InboxRecord[], cal: CalendarEntry[], now = new Date()): DueItem[] {
  const out: DueItem[] = [];
  const byId = new Map(recs.map(r => [r.docId, r]));
  for (const r of recs) if (r.deadlineISO && !SETTLED.includes(r.status)) out.push({ key: 'd' + r.docId, title: r.title, iso: r.deadlineISO, days: daysLeft(r.deadlineISO, now), docId: r.docId, note: r.deadlineLabel });
  for (const c of cal) {
    const doc = c.docId ? byId.get(c.docId) : undefined;
    if (doc && (SETTLED.includes(doc.status) || doc.deadlineISO === c.dateISO)) continue;
    out.push({ key: c.id, title: c.title, iso: c.dateISO, days: daysLeft(c.dateISO, now), docId: c.docId, entryId: c.id, note: c.note });
  }
  return out.sort((a, b) => a.iso.localeCompare(b.iso));
}

export interface InboxKpis { fresh: number; due7: number; overdue: number; doneMonth: number; total: number }
export const isDoneThisMonth = (r: InboxRecord, now = new Date()): boolean => {
  if (!SETTLED.includes(r.status) || (r.status === 'arhivirano' && !r.completedAt)) return false;
  const d = new Date(r.completedAt ?? r.updatedAt);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
};
export function inboxKpis(recs: InboxRecord[], cal: CalendarEntry[], total = recs.length, now = new Date()): InboxKpis {
  const due = dueItems(recs, cal, now);
  return {
    fresh: recs.filter(r => r.status === 'novo').length,
    due7: due.filter(d => d.days >= 0 && d.days <= 7).length,
    overdue: due.filter(d => d.days < 0 && !d.entryId).length,
    doneMonth: recs.filter(r => isDoneThisMonth(r, now)).length,
    total,
  };
}

export interface MissingRow { rec: InboxRecord; item: MissingItem }
export const missingRows = (recs: InboxRecord[]): MissingRow[] =>
  recs.filter(r => !SETTLED.includes(r.status)).flatMap(r => (r.missing ?? []).filter(m => !m.done).map(item => ({ rec: r, item })))
    .sort((a, b) => (a.rec.deadlineISO ?? '9').localeCompare(b.rec.deadlineISO ?? '9'));

/** Weeks of a month, Monday first; days outside the month are null. */
export function monthGrid(year: number, month: number): (string | null)[][] {
  const lead = (new Date(year, month, 1).getDay() + 6) % 7, days = new Date(year, month + 1, 0).getDate();
  const cells: (string | null)[] = [...Array<null>(lead).fill(null), ...Array.from({ length: days }, (_, i) => year + '-' + String(month + 1).padStart(2, '0') + '-' + String(i + 1).padStart(2, '0'))];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}
