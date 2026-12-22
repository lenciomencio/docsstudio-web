// Personal dashboard: gathers what needs attention from all modules. Reads only.
import type { InboxRecord } from './smartInbox';
import { isSnoozed } from './smartInbox';
import type { BillEntry } from './billsTracker';
import { detectSubscriptions } from './billsTracker';
import type { ShiftEntry } from './arbeitszeit';
import { applyBgb193Rollover, type BundeslandCode, getSelectedBundesland } from './holidays';
import type { CaseRec } from './cases';
import { nextCancellation, type ContractRec } from './contracts';
import type { ExpiryView } from './expirations';
import type { TerminRec } from './behoerdenPro';
import { KV, ls, loadJson, saveJson, daysUntil, isoLocal } from './kit71';

export const DASH_KEY = 'ds_dashboard_v1';
export const DASH_CARDS = ['deadlines', 'cases', 'bills', 'renewals', 'hours', 'expiring'] as const;
export type DashCard = typeof DASH_CARDS[number];
export interface DashPrefs { home: boolean; hidden: DashCard[] }
export function getDashPrefs(st: KV | undefined = ls()): DashPrefs {
  const p = loadJson<Partial<DashPrefs>>(DASH_KEY, {}, st);
  return { home: p.home !== false, hidden: (p.hidden ?? []).filter(x => (DASH_CARDS as readonly string[]).includes(x)) };
}
export function toggleDashCard(card: DashCard, st: KV | undefined = ls()): DashPrefs {
  const p = getDashPrefs(st);
  p.hidden = p.hidden.includes(card) ? p.hidden.filter(x => x !== card) : [...p.hidden, card];
  saveJson(DASH_KEY, p, st);
  return p;
}
export function setDashHome(on: boolean, st: KV | undefined = ls()): void { saveJson(DASH_KEY, { ...getDashPrefs(st), home: on }, st); }

export interface DashItem { id: string; text: string; iso?: string; days?: number; docId?: string; caseId?: string }
export interface DashData {
  deadlines: DashItem[]; cases: DashItem[]; bills: DashItem[]; billsTotal: number; renewals: DashItem[]; hours: number; shifts: number; expiring: DashItem[];
}
export function buildDashboard(d: { inbox?: Record<string, InboxRecord>; cases?: CaseRec[]; bills?: BillEntry[]; shifts?: ShiftEntry[]; contracts?: ContractRec[]; expiring?: ExpiryView[]; termine?: TerminRec[]; hoursOf?: (s: ShiftEntry) => number }, now = new Date(), land: BundeslandCode = getSelectedBundesland(), horizon = 14): DashData {
  const today = isoLocal(now);
  const dl = new Map<string, DashItem>();
  const put = (id: string, text: string, iso: string, x: Partial<DashItem> = {}) => { const days = daysUntil(iso, now); if (days <= horizon) dl.set(id, { id, text, iso, days, ...x }); };
  const openCases = (d.cases ?? []).filter(c => !c.archived && c.status !== 'resolved');
  const caseDl = new Set<string>();
  for (const c of openCases) for (const x of c.deadlines) if (!x.done) { put(x.id, c.title + ': ' + x.label, x.iso, { caseId: c.id, docId: x.docId }); if (x.docId) caseDl.add(x.docId); }
  for (const r of Object.values(d.inbox ?? {})) {
    if (!r.deadlineISO || r.status === 'zavrseno' || r.status === 'arhivirano' || r.status === 'placeno' || isSnoozed(r, today) || caseDl.has(r.docId)) continue;
    put('i' + r.docId, r.title, applyBgb193Rollover(r.deadlineISO, land).effectiveISO, { docId: r.docId });
  }
  for (const t of d.termine ?? []) if (t.dateISO >= today) put('t' + t.id, '🗓️ ' + (t.title || t.place) + (t.time ? ' ' + t.time : ''), t.dateISO);
  const unpaid = (d.bills ?? []).filter(b => !b.paid);
  const renewals: DashItem[] = [];
  for (const c of d.contracts ?? []) { const n = nextCancellation(c, now, land); if (n.kind === 'deadline' && n.daysLeft! <= 60) renewals.push({ id: c.id, text: c.provider, iso: n.deadlineISO, days: n.daysLeft }); }
  const known = new Set((d.contracts ?? []).map(c => c.provider.toLowerCase()));
  for (const s of detectSubscriptions(d.bills ?? [])) if (!known.has(s.vendor.toLowerCase())) renewals.push({ id: 's' + s.vendor, text: s.vendor + ' · ' + s.estMonthlyEur.toFixed(2) + ' €' });
  const month = (d.shifts ?? []).filter(s => s.dateISO.startsWith(today.slice(0, 7)));
  const by = (a: DashItem, b: DashItem) => (a.iso ?? '9').localeCompare(b.iso ?? '9');
  return {
    deadlines: [...dl.values()].sort(by),
    cases: openCases.map(c => ({ id: c.id, caseId: c.id, text: c.title + (c.nextStep ? ' → ' + c.nextStep : '') })),
    bills: unpaid.map(b => ({ id: b.id, text: b.vendor + ' · ' + b.amountEur.toFixed(2) + ' €', iso: b.dueDateISO, days: b.dueDateISO ? daysUntil(b.dueDateISO, now) : undefined, docId: b.docId })).sort(by),
    billsTotal: Math.round(unpaid.reduce((a, b) => a + b.amountEur, 0) * 100) / 100,
    renewals: renewals.sort(by),
    hours: Math.round(month.reduce((a, s) => a + (d.hoursOf?.(s) ?? 0), 0) * 100) / 100, shifts: month.length,
    expiring: (d.expiring ?? []).filter(e => e.due).map(e => ({ id: e.id, text: e.title, iso: e.expiryISO, days: e.daysLeft, docId: e.docId })),
  };
}
