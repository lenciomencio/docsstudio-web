// Contract manager and cancellation letters. 100% offline.
import { addMonthsISO, getGermanHolidays, getSelectedBundesland, type BundeslandCode } from './holidays';
import type { FormsProfile } from '../core/forms';
import type { Block } from '../core/docmodel';
import { KV, ls, loadJson, saveJson, uid, isoLocal, addDaysISO, daysUntil, escHtml } from './kit71';

export const CONTRACTS_KEY = 'ds_contracts_v1';
export const CONTRACT_TYPES = ['Mietvertrag', 'Strom/Gas', 'Internet', 'Mobilfunk', 'Versicherung', 'Arbeitsvertrag', 'Abo'] as const;
export type ContractType = typeof CONTRACT_TYPES[number];
export type NoticeUnit = 'days' | 'weeks' | 'months';
export interface ContractRec {
  id: string; type: ContractType; provider: string; number: string; startISO: string;
  /** Minimum term in months; 0 = open-ended */
  termMonths: number; noticeValue: number; noticeUnit: NoticeUnit;
  /** Extends by renewMonths when not cancelled in time; renewMonths 0 = continues open-ended after the minimum term */
  autoRenew: boolean; renewMonths: number;
  monthlyEur?: number; caseId?: string; docId?: string; cancelledISO?: string; createdAt: number;
}
export const CONTRACT_DEFAULTS: Record<ContractType, Pick<ContractRec, 'termMonths' | 'noticeValue' | 'noticeUnit' | 'autoRenew' | 'renewMonths'>> = {
  'Mietvertrag': { termMonths: 0, noticeValue: 3, noticeUnit: 'months', autoRenew: false, renewMonths: 0 },
  'Strom/Gas': { termMonths: 12, noticeValue: 1, noticeUnit: 'months', autoRenew: true, renewMonths: 0 },
  'Internet': { termMonths: 24, noticeValue: 1, noticeUnit: 'months', autoRenew: true, renewMonths: 0 },
  'Mobilfunk': { termMonths: 24, noticeValue: 1, noticeUnit: 'months', autoRenew: true, renewMonths: 0 },
  'Versicherung': { termMonths: 12, noticeValue: 3, noticeUnit: 'months', autoRenew: true, renewMonths: 12 },
  'Arbeitsvertrag': { termMonths: 0, noticeValue: 4, noticeUnit: 'weeks', autoRenew: false, renewMonths: 0 },
  'Abo': { termMonths: 12, noticeValue: 1, noticeUnit: 'months', autoRenew: true, renewMonths: 0 },
};
export const loadContracts = (st: KV | undefined = ls()) => loadJson<ContractRec[]>(CONTRACTS_KEY, [], st);
export function saveContract(c: Omit<ContractRec, 'id' | 'createdAt'> & { id?: string; createdAt?: number }, st: KV | undefined = ls()): ContractRec {
  const rec: ContractRec = { ...c, id: c.id ?? uid('k'), createdAt: c.createdAt ?? Date.now() };
  const all = loadContracts(st);
  const i = all.findIndex(x => x.id === rec.id);
  if (i >= 0) all[i] = rec; else all.unshift(rec);
  saveJson(CONTRACTS_KEY, all, st);
  return rec;
}
export const deleteContract = (id: string, st: KV | undefined = ls()) => saveJson(CONTRACTS_KEY, loadContracts(st).filter(c => c.id !== id), st);

/** Last day on which notice can still arrive for a term that ends on endISO. */
function noticeDay(endISO: string, v: number, u: NoticeUnit): string {
  if (u === 'months') return addDaysISO(addMonthsISO(addDaysISO(endISO, 1), -v), -1);
  return addDaysISO(endISO, -(u === 'weeks' ? v * 7 : v));
}
/** Third working day of a month (Saturdays count), as used for rental notices in § 573c BGB. */
export function thirdWerktag(ym: string, land: BundeslandCode): string {
  const hol = getGermanHolidays(Number(ym.slice(0, 4)), land);
  let d = ym + '-01', n = 0;
  for (;;) {
    if (new Date(d + 'T00:00:00Z').getUTCDay() !== 0 && !hol.has(d) && ++n === 3) return d;
    d = addDaysISO(d, 1);
  }
}
const prevWorkday = (iso: string, land: BundeslandCode): string => {
  let d = iso;
  for (let i = 0; i < 14; i++) {
    const w = new Date(d + 'T00:00:00Z').getUTCDay();
    if (w !== 0 && w !== 6 && !getGermanHolidays(Number(d.slice(0, 4)), land).has(d)) return d;
    d = addDaysISO(d, -1);
  }
  return d;
};

export interface CancelInfo {
  kind: 'deadline' | 'anytime' | 'ends' | 'cancelled';
  /** Notice must have ARRIVED by this day. It never moves to a later day: § 193 BGB does not extend notice periods. */
  deadlineISO?: string;
  /** Last working day on or before the deadline */
  sendByISO?: string;
  endISO: string;
  daysLeft?: number;
}
export function nextCancellation(c: ContractRec, now = new Date(), land: BundeslandCode = getSelectedBundesland()): CancelInfo {
  const today = isoLocal(now);
  const ahead = (iso: string) => (c.noticeUnit === 'months' ? addMonthsISO(iso, c.noticeValue) : addDaysISO(iso, c.noticeUnit === 'weeks' ? c.noticeValue * 7 : c.noticeValue));
  if (c.cancelledISO) return { kind: 'cancelled', endISO: c.cancelledISO };
  const withDl = (deadlineISO: string, endISO: string): CancelInfo => ({ kind: 'deadline', deadlineISO, sendByISO: prevWorkday(deadlineISO, land), endISO, daysLeft: daysUntil(deadlineISO, now) });
  if (c.type === 'Mietvertrag' && !c.termMonths && c.noticeUnit === 'months') {
    let ym = (today > c.startISO ? today : c.startISO).slice(0, 7);
    if (thirdWerktag(ym, land) < today) ym = addMonthsISO(ym + '-01', 1).slice(0, 7);
    return withDl(thirdWerktag(ym, land), addDaysISO(addMonthsISO(ym + '-01', c.noticeValue), -1));
  }
  if (!c.termMonths) return { kind: 'anytime', endISO: ahead(today > c.startISO ? today : c.startISO) };
  let months = c.termMonths;
  let end = addDaysISO(addMonthsISO(c.startISO, months), -1);
  if (!c.autoRenew) return { kind: 'ends', endISO: end, daysLeft: daysUntil(end, now) };
  if (!c.renewMonths) {
    const dl = noticeDay(end, c.noticeValue, c.noticeUnit);
    return dl >= today ? withDl(dl, end) : { kind: 'anytime', endISO: ahead(today) };
  }
  for (let i = 0; i < 600 && noticeDay(end, c.noticeValue, c.noticeUnit) < today; i++) { months += c.renewMonths; end = addDaysISO(addMonthsISO(c.startISO, months), -1); }
  return withDl(noticeDay(end, c.noticeValue, c.noticeUnit), end);
}

// ---------- letter ----------
/** Rental and employment contracts can only be ended on paper with a handwritten signature (§ 568, § 623 BGB). */
export const needsPaperSignature = (t: ContractType) => t === 'Mietvertrag' || t === 'Arbeitsvertrag';
export interface KuendigungLetter { subject: string; lines: string[]; text: string; html: string; blocks: Block[]; fileName: string }
export function buildKuendigung(c: ContractRec, p: FormsProfile, info: CancelInfo = nextCancellation(c), now = new Date()): KuendigungLetter {
  const de = (iso: string) => iso.split('-').reverse().join('.');
  const what: Record<ContractType, string> = { 'Mietvertrag': 'des Mietvertrags', 'Strom/Gas': 'des Energieliefervertrags', 'Internet': 'des Internetvertrags', 'Mobilfunk': 'des Mobilfunkvertrags', 'Versicherung': 'des Versicherungsvertrags', 'Arbeitsvertrag': 'des Arbeitsvertrags', 'Abo': 'des Abonnements' };
  const sender = [p.fullName || '[Vor- und Nachname]', p.street || '[Straße, Hausnummer]', p.city || '[PLZ, Ort]'];
  const nr = c.number ? (c.type === 'Versicherung' ? 'Versicherungsnummer: ' : 'Vertragsnummer: ') + c.number : '';
  const subject = 'Kündigung ' + what[c.type] + (c.number ? ' Nr. ' + c.number : '');
  const body = [
    'Sehr geehrte Damen und Herren,',
    'hiermit kündige ich den oben genannten Vertrag ordentlich und fristgerecht zum ' + de(info.endISO) + ', hilfsweise zum nächstmöglichen Zeitpunkt.',
    'Bitte senden Sie mir eine schriftliche Kündigungsbestätigung unter Angabe des Datums, zu dem der Vertrag endet.',
    ...(c.type === 'Mietvertrag' ? ['Bitte teilen Sie mir einen Termin für die Wohnungsübergabe mit.'] : c.type === 'Arbeitsvertrag' ? ['Ich bitte um ein qualifiziertes Arbeitszeugnis und um die Abrechnung offener Urlaubstage.'] : ['Eine erteilte Einzugsermächtigung widerrufe ich zum Vertragsende. Ausstehende Forderungen bis dahin bleiben davon unberührt.']),
    'Mit freundlichen Grüßen',
  ];
  const sign = ['', '', '______________________________', p.fullName || '[Unterschrift, Name]'];
  const head = [...sender, '', c.provider, '[Anschrift des Vertragspartners]', '', (p.city ? p.city.replace(/^\d{4,5}\s*/, '') + ', ' : '') + de(isoLocal(now)), ''];
  const lines = [...head, subject, nr, '', ...body.flatMap(b => [b, '']), ...sign];
  const para = (t: string, b = false, align?: 'right'): Block => ({ kind: 'p', runs: [{ text: t, b }], align });
  const blocks = [...head.map(l => para(l)), para(subject, true), ...(nr ? [para(nr)] : []), para(''), ...body.map(b => para(b)), ...sign.map(l => para(l))];
  const html = blocks.map(b => '<p>' + (b.runs[0].text ? (b.runs[0].b ? '<strong>' + escHtml(b.runs[0].text) + '</strong>' : escHtml(b.runs[0].text)) : '<br>') + '</p>').join('');
  return { subject, lines, text: lines.join('\n'), html, blocks, fileName: 'Kuendigung_' + c.provider.replace(/[^\p{L}\p{N}]+/gu, '_') + '_' + isoLocal(now) };
}
