// Expiry monitor for IDs, permits, licences, insurances, contracts and certificates. 100% offline.
import type { WalletCard } from './docWallet';
import type { ContractRec } from './contracts';
import { nextCancellation } from './contracts';
import { KV, ls, loadJson, saveJson, uid, isIso, daysUntil, type IcsEvent } from './kit71';

export const EXPIRY_KEY = 'ds_expirations_v1';
export const EXPIRY_THRESHOLDS_KEY = 'ds_expiry_thresholds_v1';
export const ALL_THRESHOLDS = [90, 60, 30, 7] as const;
export const EXPIRY_KINDS = ['passport', 'idcard', 'license', 'permit', 'insurance', 'contract', 'certificate', 'other'] as const;
export type ExpiryKind = typeof EXPIRY_KINDS[number];
export interface ExpiryRec { id: string; title: string; kind: ExpiryKind; expiryISO: string; docId?: string; caseId?: string; createdAt: number }
export type ExpiryUrgency = 'expired' | 'd7' | 'd30' | 'd60' | 'd90' | 'ok';
export const URGENCY_COLOR: Record<ExpiryUrgency, string> = { expired: '#991b1b', d7: '#dc2626', d30: '#ea580c', d60: '#d97706', d90: '#ca8a04', ok: '#16a34a' };
export interface ExpiryView { id: string; title: string; kind: ExpiryKind; expiryISO: string; daysLeft: number; urgency: ExpiryUrgency; due: boolean; source: 'own' | 'wallet' | 'contract'; docId?: string }

export const loadExpirations = (st: KV | undefined = ls()) => loadJson<ExpiryRec[]>(EXPIRY_KEY, [], st);
export function addExpiration(e: Omit<ExpiryRec, 'id' | 'createdAt'>, st: KV | undefined = ls()): ExpiryRec {
  if (!isIso(e.expiryISO)) throw new Error('date');
  const rec: ExpiryRec = { ...e, id: uid('x'), createdAt: Date.now() };
  saveJson(EXPIRY_KEY, [...loadExpirations(st), rec], st);
  return rec;
}
export const deleteExpiration = (id: string, st: KV | undefined = ls()) => saveJson(EXPIRY_KEY, loadExpirations(st).filter(x => x.id !== id), st);
export const getThresholds = (st: KV | undefined = ls()): number[] => loadJson<number[]>(EXPIRY_THRESHOLDS_KEY, [...ALL_THRESHOLDS], st).filter(n => (ALL_THRESHOLDS as readonly number[]).includes(n));
export const setThresholds = (t: number[], st: KV | undefined = ls()) => saveJson(EXPIRY_THRESHOLDS_KEY, t, st);

export function urgencyOf(days: number): ExpiryUrgency {
  return days < 0 ? 'expired' : days <= 7 ? 'd7' : days <= 30 ? 'd30' : days <= 60 ? 'd60' : days <= 90 ? 'd90' : 'ok';
}
const WALLET_KIND: Record<string, ExpiryKind> = { 'Pasoš': 'passport', 'Lična karta': 'idcard', 'Aufenthaltstitel': 'permit', 'Vozačka dozvola': 'license', 'Gesundheitskarte': 'insurance', 'Diplome i certifikati': 'certificate', 'Ugovori o radu': 'contract' };
/** Own entries, cards from the document wallet and fixed-term contracts in one list, most urgent first. */
export function collectExpirations(own: ExpiryRec[], wallet: WalletCard[] = [], contracts: ContractRec[] = [], now = new Date(), thresholds: number[] = [...ALL_THRESHOLDS]): ExpiryView[] {
  const max = thresholds.length ? Math.max(...thresholds) : -1;
  const view = (id: string, title: string, kind: ExpiryKind, iso: string, source: ExpiryView['source'], docId?: string): ExpiryView => {
    const daysLeft = daysUntil(iso, now);
    return { id, title, kind, expiryISO: iso, daysLeft, urgency: urgencyOf(daysLeft), due: daysLeft <= max, source, docId };
  };
  const out = own.filter(e => isIso(e.expiryISO)).map(e => view(e.id, e.title, e.kind, e.expiryISO, 'own', e.docId));
  for (const w of wallet) if (isIso(w.expiryDate)) out.push(view(w.id, w.title, WALLET_KIND[w.docType] ?? 'other', w.expiryDate, 'wallet', w.linkedDocId));
  for (const c of contracts) { const n = nextCancellation(c, now); if (n.kind === 'ends' || n.kind === 'cancelled') out.push(view(c.id, c.provider, 'contract', n.endISO, 'contract', c.docId)); }
  return out.sort((a, b) => a.daysLeft - b.daysLeft);
}
export const expiryIcs = (items: ExpiryView[], thresholds: number[], label: (e: ExpiryView) => string): IcsEvent[] =>
  items.filter(e => e.daysLeft >= 0).map(e => ({ title: label(e), iso: e.expiryISO, alarmDays: [...thresholds].sort((a, b) => b - a) }));
