// Cases (Predmeti / Vorgänge): one place for letters, bills, contracts, deadlines and notes,
// plus the guided document workflow that files a letter in one pass. 100% offline.
import { applyBgb193Rollover, addMonthsISO, getSelectedBundesland, type BundeslandCode } from './holidays';
import { detectInstitution } from './behoerden';
import { analyzeBescheid } from './behoerdenPro';
import { loadInboxMap, saveInboxMap, upsertInboxFromDoc, type InboxRecord } from './smartInbox';
import type { BillEntry } from './billsTracker';
import type { ContractRec } from './contracts';
import { textQuality } from '../core/ocr';
import { classifyGermanDoc, extractFacts, mainAmount, type GermanDocType, type LocalFacts } from '../ai/localAi';
import { KV, ls, loadJson, saveJson, uid, isoLocal, isIso, addDaysISO } from './kit71';

export const CASES_KEY = 'ds_cases_v1';
export const NAME_PATTERN_KEY = 'ds_name_pattern_v1';
export const DEFAULT_NAME_PATTERN = '{YYYY}_{MM}_{DD}_{Issuer}_{Type}';

export const CASE_TYPES = ['finanzamt', 'krankenkasse', 'auslaenderbehoerde', 'mietwohnung', 'arbeitgeber', 'versicherung', 'energie', 'custom'] as const;
export type CaseType = typeof CASE_TYPES[number];
export const CASE_ICONS: Record<CaseType, string> = { finanzamt: '🏛️', krankenkasse: '🏥', auslaenderbehoerde: '🛂', mietwohnung: '🏠', arbeitgeber: '💼', versicherung: '🛡️', energie: '⚡', custom: '📁' };
export type CaseStatus = 'open' | 'waiting' | 'resolved';

export interface CaseDoc { id: string; name: string; role: 'in' | 'out'; dateISO: string }
export interface CaseDeadline { id: string; iso: string; label: string; done: boolean; docId?: string }
export interface CaseNote { id: string; iso: string; text: string }
export interface CaseRec {
  id: string; title: string; type: CaseType; status: CaseStatus; nextStep: string; ref: string;
  createdAt: number; updatedAt: number; archived: boolean;
  docs: CaseDoc[]; billIds: string[]; contractIds: string[]; deadlines: CaseDeadline[]; notes: CaseNote[];
}

export function loadCases(st: KV | undefined = ls()): CaseRec[] {
  return loadJson<Partial<CaseRec>[]>(CASES_KEY, [], st).filter(c => c && typeof c.id === 'string').map(c => ({
    id: c.id!, title: c.title || '—', type: (CASE_TYPES as readonly string[]).includes(c.type as string) ? c.type! : 'custom',
    status: c.status ?? 'open', nextStep: c.nextStep ?? '', ref: c.ref ?? '', createdAt: c.createdAt ?? 0, updatedAt: c.updatedAt ?? 0, archived: !!c.archived,
    docs: c.docs ?? [], billIds: c.billIds ?? [], contractIds: c.contractIds ?? [], deadlines: c.deadlines ?? [], notes: c.notes ?? [],
  }));
}
export const saveCases = (all: CaseRec[], st: KV | undefined = ls()) => saveJson(CASES_KEY, all, st);

export function createCase(input: { title: string; type?: CaseType; ref?: string; nextStep?: string }, st: KV | undefined = ls()): CaseRec {
  const now = Date.now();
  const c: CaseRec = { id: uid('case'), title: input.title.trim() || '—', type: input.type ?? 'custom', status: 'open', nextStep: input.nextStep ?? '', ref: input.ref ?? '', createdAt: now, updatedAt: now, archived: false, docs: [], billIds: [], contractIds: [], deadlines: [], notes: [] };
  saveCases([c, ...loadCases(st)], st);
  return c;
}
export function updateCase(id: string, patch: Partial<Omit<CaseRec, 'id' | 'createdAt'>> | ((c: CaseRec) => void), st: KV | undefined = ls()): CaseRec | null {
  const all = loadCases(st);
  const c = all.find(x => x.id === id);
  if (!c) return null;
  if (typeof patch === 'function') patch(c); else Object.assign(c, patch);
  c.updatedAt = Date.now();
  saveCases(all, st);
  return c;
}
/** Removes only the case; linked documents, bills and contracts stay where they are. */
export function deleteCase(id: string, st: KV | undefined = ls()): void {
  const gone = loadCases(st).find(c => c.id === id);
  saveCases(loadCases(st).filter(c => c.id !== id), st);
  if (!gone) return;
  const map = loadInboxMap(st);
  for (const d of gone.docs) if (map[d.id]?.caseName === gone.title) map[d.id].caseName = undefined;
  saveInboxMap(map, st);
}

export function linkDoc(caseId: string, doc: { id: string; name: string; role?: 'in' | 'out'; dateISO?: string }, st: KV | undefined = ls()): CaseRec | null {
  const c = updateCase(caseId, x => {
    const cur = x.docs.find(d => d.id === doc.id);
    const next: CaseDoc = { id: doc.id, name: doc.name, role: doc.role ?? cur?.role ?? 'in', dateISO: isIso(doc.dateISO) ? doc.dateISO : cur?.dateISO ?? isoLocal() };
    if (cur) Object.assign(cur, next); else x.docs.push(next);
    if (next.role === 'out' && x.status === 'open') x.status = 'waiting';
  }, st);
  if (c) {
    const map = loadInboxMap(st);
    if (map[doc.id]) { map[doc.id].caseName = c.title; saveInboxMap(map, st); }
  }
  return c;
}
export const unlinkDoc = (caseId: string, docId: string, st: KV | undefined = ls()) => {
  const map = loadInboxMap(st);
  if (map[docId]) { map[docId].caseName = undefined; saveInboxMap(map, st); }
  return updateCase(caseId, c => { c.docs = c.docs.filter(d => d.id !== docId); }, st);
};
const addTo = (a: string[], id: string) => { if (!a.includes(id)) a.push(id); };
export const linkBill = (caseId: string, billId: string, st: KV | undefined = ls()) => updateCase(caseId, c => addTo(c.billIds, billId), st);
export const linkContract = (caseId: string, id: string, st: KV | undefined = ls()) => updateCase(caseId, c => addTo(c.contractIds, id), st);
export const addNote = (caseId: string, text: string, iso = isoLocal(), st: KV | undefined = ls()) =>
  updateCase(caseId, c => { c.notes.push({ id: uid('n'), iso, text: text.trim() }); }, st);
export const addDeadline = (caseId: string, d: { iso: string; label: string; docId?: string }, st: KV | undefined = ls()) =>
  updateCase(caseId, c => { if (!c.deadlines.some(x => x.iso === d.iso && x.docId === d.docId && x.label === d.label)) c.deadlines.push({ id: uid('d'), done: false, ...d }); }, st);

// ---------- timeline ----------
export type TimelineKind = 'letter' | 'reply' | 'deadline' | 'bill' | 'payment' | 'contract' | 'note';
export interface TimelineEntry { iso: string; kind: TimelineKind; text: string; refId?: string; done?: boolean }
export function buildCaseTimeline(c: CaseRec, extra: { bills?: BillEntry[]; contracts?: ContractRec[] } = {}): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (const d of c.docs) out.push({ iso: d.dateISO, kind: d.role === 'out' ? 'reply' : 'letter', text: d.name, refId: d.id });
  for (const d of c.deadlines) out.push({ iso: d.iso, kind: 'deadline', text: d.label, refId: d.id, done: d.done });
  for (const n of c.notes) out.push({ iso: n.iso, kind: 'note', text: n.text, refId: n.id });
  for (const b of extra.bills ?? []) if (c.billIds.includes(b.id)) out.push({ iso: b.dateISO, kind: b.paid ? 'payment' : 'bill', text: b.vendor + ' · ' + b.amountEur.toFixed(2) + ' €', refId: b.id });
  for (const k of extra.contracts ?? []) if (c.contractIds.includes(k.id)) out.push({ iso: k.startISO, kind: 'contract', text: k.provider + (k.number ? ' · ' + k.number : ''), refId: k.id });
  return out.sort((a, b) => a.iso.localeCompare(b.iso));
}

// ---------- issuer, dates, naming ----------
const ISSUERS: [RegExp, string, CaseType][] = [
  [/finanzamt(?:\s+[A-ZÄÖÜ][a-zäöüß]+)?/i, 'Finanzamt', 'finanzamt'],
  [/ausländerbehörde|ausländeramt/i, 'Auslaenderbehoerde', 'auslaenderbehoerde'],
  [/\bAOK\b/, 'AOK', 'krankenkasse'], [/techniker krankenkasse|\bTK\b/, 'TK', 'krankenkasse'], [/\bbarmer\b/i, 'BARMER', 'krankenkasse'], [/\bDAK\b/, 'DAK', 'krankenkasse'], [/\bIKK\b/, 'IKK', 'krankenkasse'], [/krankenkasse/i, 'Krankenkasse', 'krankenkasse'],
  [/familienkasse/i, 'Familienkasse', 'custom'], [/jobcenter/i, 'Jobcenter', 'custom'], [/agentur für arbeit/i, 'Agentur_fuer_Arbeit', 'custom'],
  [/rentenversicherung/i, 'Rentenversicherung', 'custom'], [/beitragsservice|rundfunkbeitrag/i, 'Rundfunkbeitrag', 'custom'], [/hauptzollamt/i, 'Zoll', 'custom'], [/amtsgericht/i, 'Amtsgericht', 'custom'],
  [/bürgeramt|bürgerbüro|einwohnermeldeamt/i, 'Buergeramt', 'custom'], [/wohngeld(?:stelle|behörde)/i, 'Wohngeldstelle', 'mietwohnung'],
  [/\bmontana\b/i, 'MONTANA', 'energie'], [/naturstrom/i, 'naturstrom', 'energie'], [/\bEnBW\b/i, 'EnBW', 'energie'], [/vattenfall/i, 'Vattenfall', 'energie'], [/\bE\.ON\b/i, 'EON', 'energie'], [/stadtwerke(?:\s+[A-ZÄÖÜ][a-zäöüß]+)?/i, 'Stadtwerke', 'energie'],
  [/\ballianz\b/i, 'Allianz', 'versicherung'], [/barkibu/i, 'Barkibu', 'versicherung'], [/\bhuk[- ]?coburg\b/i, 'HUK', 'versicherung'], [/\bergo\b/i, 'ERGO', 'versicherung'],
  [/telekom/i, 'Telekom', 'custom'], [/vodafone/i, 'Vodafone', 'custom'], [/\bO2\b|telefónica/i, 'O2', 'custom'], [/\b1&1\b/, '1und1', 'custom'],
  [/hausverwaltung|vermieter(?:in)?\b|mietvertrag|wohnungsbau/i, 'Vermieter', 'mietwohnung'], [/arbeitgeber|personalabteilung|lohnabrechnung|entgeltabrechnung/i, 'Arbeitgeber', 'arbeitgeber'],
];
/** Letterheads come first: the earliest known sender in the head of the letter wins over names mentioned later. */
export function detectIssuer(text: string, title = ''): { name: string; type: CaseType } {
  for (const part of [text.slice(0, 600), title, text]) {
    let best: { at: number; name: string; type: CaseType } | null = null;
    for (const [re, name, type] of ISSUERS) {
      const m = re.exec(part);
      if (m && (!best || m.index < best.at)) best = { at: m.index, name, type };
    }
    if (best) return { name: best.name, type: best.type };
    if (part !== title) {
      const firm = /([A-ZÄÖÜ][\w&äöüßÄÖÜ-]*(?:\s+[A-ZÄÖÜ][\w&äöüßÄÖÜ-]*){0,2})\s+(?:GmbH|AG|SE|KG|eG|e\.\s?V\.)/.exec(part);
      if (firm) return { name: firm[1].replace(/\s+/g, '_'), type: 'custom' };
    }
  }
  const inst = detectInstitution(text);
  return inst ? { name: inst.name, type: 'custom' } : { name: '', type: 'custom' };
}

const MONTH_DE = ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
const mk = (y: string, m: string | number, d: string) => { const s = y + '-' + String(m).padStart(2, '0') + '-' + d.padStart(2, '0'); return isIso(s) ? s : null; };
/** The date the letter was written: a "Datum:" line, "Bescheid vom", or "City, 03.12.2026" / "den 3. Dezember 2026". */
export function detectLetterDate(text: string): string | null {
  const D = '(\\d{1,2})\\.\\s?(\\d{1,2})\\.\\s?(20\\d{2})';
  const N = '(\\d{1,2})\\.\\s?(' + MONTH_DE.join('|') + ')\\s+(20\\d{2})';
  for (const lead of ['(?:\\bdatum|rechnungsdatum|briefdatum)\\s*:?\\s*', '[\\p{L}-]*bescheid\\s+vom\\s+', '\\p{L},\\s*(?:den\\s+)?', '\\bden\\s+']) {
    let m = new RegExp(lead + D, 'iu').exec(text);
    if (m) { const r = mk(m[3], m[2], m[1]); if (r) return r; }
    m = new RegExp(lead + N, 'iu').exec(text);
    if (m) { const r = mk(m[3], MONTH_DE.indexOf(m[2].toLowerCase()) + 1, m[1]); if (r) return r; }
  }
  return null;
}

export const getNamePattern = (st: KV | undefined = ls()) => st?.getItem(NAME_PATTERN_KEY) || DEFAULT_NAME_PATTERN;
export const setNamePattern = (p: string, st: KV | undefined = ls()) => { const v = p.trim(); if (v && v !== DEFAULT_NAME_PATTERN) st?.setItem(NAME_PATTERN_KEY, v); else st?.removeItem(NAME_PATTERN_KEY); };
/** YYYY_MM_DD_Issuer_Type.pdf, or the user's own pattern with {YYYY} {MM} {DD} {Issuer} {Type} {Ref} {Amount}. */
export function smartDocName(o: { dateISO: string; issuer: string; type: string; ref?: string; amount?: number }, pattern = DEFAULT_NAME_PATTERN, ext = 'pdf'): string {
  const [Y, M, D] = o.dateISO.split('-');
  const vals: Record<string, string> = { YYYY: Y, MM: M, DD: D, Issuer: o.issuer, Type: o.type, Ref: o.ref ?? '', Amount: o.amount ? o.amount.toFixed(2) + 'EUR' : '' };
  const s = pattern.replace(/\{(\w+)\}/g, (_, k) => (vals[k] ?? '').trim())
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, '_').replace(/_{2,}/g, '_').replace(/^[_.\s-]+|[_.\s-]+$/g, '').slice(0, 120);
  return (s || Y + '_' + M + '_' + D) + '.' + ext;
}

export function suggestCase(cases: CaseRec[], o: { ref?: string; issuer: string; type: CaseType }): CaseRec | null {
  const open = cases.filter(c => !c.archived);
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9äöüß]/g, '');
  if (o.ref) { const r = open.find(c => c.ref && norm(c.ref) === norm(o.ref!)); if (r) return r; }
  if (o.issuer) { const i = open.find(c => norm(c.title).includes(norm(o.issuer))); if (i) return i; }
  return o.type !== 'custom' ? open.find(c => c.type === o.type && c.status !== 'resolved') ?? null : null;
}

// ---------- guided workflow ----------
export interface WorkflowDeadline { iso: string; rawISO: string; rolled: boolean; label: string; quote: string; confirmed: boolean }
export interface WorkflowPlan {
  docId: string; docName: string; needsOcr: boolean; issuer: string; caseType: CaseType; docType: GermanDocType; letterDateISO: string | null; ref: string;
  amount?: number; facts: LocalFacts; deadlines: WorkflowDeadline[]; fileName: string; suggestedCaseId: string | null; suggestedCaseTitle: string;
}
/** Steps 1 to 5 of the guided flow: reads and proposes. Nothing is saved until applyDocumentWorkflow. */
export function runDocumentWorkflow(input: { docId: string; docName: string; text: string }, o: { st?: KV; now?: Date; land?: BundeslandCode } = {}): WorkflowPlan {
  const st = o.st ?? ls();
  const now = o.now ?? new Date();
  const land = o.land ?? getSelectedBundesland(st);
  const text = input.text || '';
  const needsOcr = textQuality(text) !== 'ok';
  const src = needsOcr ? input.docName : text;
  const { name: issuer, type: caseType } = detectIssuer(src, input.docName);
  const docType = classifyGermanDoc(src, input.docName).type;
  const facts = extractFacts(src);
  const letterDateISO = detectLetterDate(src);
  const today = isoLocal(now);
  const deadlines: WorkflowDeadline[] = [];
  const add = (rawISO: string, label: string, q: string, iso?: string) => {
    const r = applyBgb193Rollover(rawISO, land);
    const eff = iso ?? r.effectiveISO;
    if (eff < today || deadlines.some(d => d.iso === eff)) return;
    deadlines.push({ iso: eff, rawISO, rolled: eff !== rawISO, label, quote: q, confirmed: false });
  };
  if (docType === 'Bescheid' || docType === 'Mahnung') {
    const b = analyzeBescheid(text, { land, now });
    if (b.remedy?.effectiveISO) add(b.remedy.rawISO!, b.remedy.kind, b.remedy.quote, b.remedy.effectiveISO);
    for (const d of b.deadlines) add(d.rawISO, d.label, d.quote, d.iso);
  }
  for (const d of facts.deadlines) if (d.priority === 'high') add(d.dateISO, d.label, d.context);
  deadlines.sort((a, b) => a.iso.localeCompare(b.iso));
  if (deadlines[0]) deadlines[0].confirmed = true;
  const ref = facts.refs[0]?.value ?? '';
  const amount = mainAmount(facts);
  const sug = suggestCase(loadCases(st), { ref, issuer, type: caseType });
  return {
    docId: input.docId, docName: input.docName, needsOcr, issuer, caseType, docType, letterDateISO, ref, amount, facts, deadlines,
    fileName: smartDocName({ dateISO: letterDateISO ?? today, issuer, type: docType, ref, amount }, getNamePattern(st)),
    suggestedCaseId: sug?.id ?? null, suggestedCaseTitle: sug?.title ?? (issuer.replace(/_/g, ' ') || input.docName),
  };
}

export interface WorkflowChoice { fileName: string; caseId?: string | null; newCaseTitle?: string; deadlines: { iso: string; label: string }[]; archive: boolean }
/**
 * Steps 5 to 7: files the document. Case, inbox and deadline records are written together;
 * if one write fails, all of them are put back as they were.
 */
export function applyDocumentWorkflow(plan: WorkflowPlan, ch: WorkflowChoice, text: string, st: KV | undefined = ls()): { caseRec: CaseRec | null; inbox: InboxRecord; name: string } {
  const keys = [CASES_KEY, 'ds_inbox_meta_v1'];
  const before = keys.map(k => st?.getItem(k) ?? null);
  try {
    const name = ch.fileName.replace(/\.pdf$/i, '').trim() || plan.docName;
    upsertInboxFromDoc(plan.docId, name, text, st);
    let c: CaseRec | null = null;
    if (ch.newCaseTitle?.trim()) c = createCase({ title: ch.newCaseTitle, type: plan.caseType, ref: plan.ref }, st);
    else if (ch.caseId) c = loadCases(st).find(x => x.id === ch.caseId) ?? null;
    if (c) {
      linkDoc(c.id, { id: plan.docId, name, role: 'in', dateISO: plan.letterDateISO ?? isoLocal() }, st);
      for (const d of ch.deadlines) addDeadline(c.id, { iso: d.iso, label: d.label, docId: plan.docId }, st);
      c = updateCase(c.id, x => { if (!x.ref && plan.ref) x.ref = plan.ref; if (x.status === 'resolved') x.status = 'open'; }, st);
    }
    const map = loadInboxMap(st);
    const rec = map[plan.docId];
    if (!rec) throw new Error('inbox');
    const first = [...ch.deadlines].sort((a, b) => a.iso.localeCompare(b.iso))[0];
    rec.deadlineISO = first?.iso; rec.deadlineLabel = first?.label;
    // a letter with an open deadline stays visible as "action needed" even when it is filed
    rec.status = first ? 'akcija' : ch.archive ? 'arhivirano' : rec.status;
    if (c) rec.caseName = c.title;
    saveJson('ds_inbox_meta_v1', map, st);
    return { caseRec: c, inbox: rec, name };
  } catch (e) {
    keys.forEach((k, i) => { try { if (before[i] === null) st?.removeItem(k); else st?.setItem(k, before[i]!); } catch { /* keep going */ } });
    throw e;
  }
}

// ---------- several documents of one case ----------
export interface CaseDocText { id: string; name: string; pages: { page: number; text: string }[] }
export interface Source { doc: string; page: number }
export interface CaseIntel {
  timeline: { iso: string; label: string; quote: string; src: Source }[];
  conflicts: { kind: 'amount' | 'deadline' | 'iban' | 'ref'; label: string; values: { value: string; src: Source }[] }[];
}
/** Two letters of the same day from the same office get the same smart name; number them so sources stay unambiguous. */
function distinctNames(docs: CaseDocText[]): CaseDocText[] {
  const n = new Map<string, number>();
  return docs.map(d => { const k = (n.get(d.name) ?? 0) + 1; n.set(d.name, k); return k > 1 ? { ...d, name: d.name + ' (' + k + ')' } : d; });
}
/** Offline comparison of all letters in a case: joint timeline and values that do not agree. */
export function analyzeCaseDocuments(input: CaseDocText[]): CaseIntel {
  const docs = distinctNames(input);
  const timeline: CaseIntel['timeline'] = [];
  const groups = new Map<string, CaseIntel['conflicts'][number]>();
  const put = (kind: CaseIntel['conflicts'][number]['kind'], label: string, value: string, src: Source) => {
    const k = kind + '|' + label.toLowerCase();
    const g = groups.get(k) ?? { kind, label, values: [] };
    if (!g.values.some(v => v.value === value && v.src.doc === src.doc)) g.values.push({ value, src });
    groups.set(k, g);
  };
  for (const d of docs) for (const p of d.pages) {
    const src = { doc: d.name, page: p.page };
    const f = extractFacts(p.text);
    const written = detectLetterDate(p.text);
    if (written && p.page === 1) timeline.push({ iso: written, label: 'letter', quote: d.name, src });
    for (const x of f.deadlines) {
      if (x.dateISO === written && x.priority !== 'high') continue;
      timeline.push({ iso: x.dateISO, label: x.label, quote: x.context, src });
      if (x.priority === 'high') put('deadline', x.label, x.dateISO, src);
    }
    for (const a of f.amounts) if (a.label) put('amount', a.label, a.value.toFixed(2) + ' €', src);
    for (const i of f.ibans) put('iban', 'IBAN', i, src);
    for (const r of f.refs) put('ref', r.label, r.value, src);
  }
  const conflicts = [...groups.values()].filter(g => new Set(g.values.map(v => v.value)).size > 1 && new Set(g.values.map(v => v.src.doc)).size > 1);
  const seen = new Set<string>();
  return { timeline: timeline.filter(t => { const k = t.iso + t.label + t.src.doc; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => a.iso.localeCompare(b.iso)), conflicts };
}
/** Prompt for the optional AI comparison; every page is labelled so the answer can cite document and page. */
export function buildCasePrompt(docs: CaseDocText[], langName: string, maxChars = 16_000): { question: string; context: string } {
  const per = Math.max(600, Math.floor(maxChars / Math.max(1, docs.length)));
  const context = distinctNames(docs).map(d => d.pages.map(p => '[' + d.name + ' | p. ' + p.page + ']\n' + p.text).join('\n').slice(0, per)).join('\n\n');
  return { context, question: 'Compare these letters from one case. Answer in ' + langName + '. 1) one joint timeline, 2) dates or amounts that contradict each other, 3) open points and the next step. Cite the source of every statement as (document name, p. N). Use only the supplied text and say so when something is missing.' };
}

// ---------- 7.0 -> 7.1 ----------
export const SCHEMA_KEY = 'ds_schema_version';
/** Turns the 7.0 case labels of the Smart Inbox into real cases. Only adds; safe to run again. */
export function migrate70to71(st: KV | undefined = ls()): { created: number } {
  if (!st || st.getItem(SCHEMA_KEY) === '71') return { created: 0 };
  const map = loadInboxMap(st);
  const cases = loadCases(st);
  let created = 0;
  for (const r of Object.values(map)) {
    const title = r?.caseName?.trim();
    if (!title) continue;
    let c = cases.find(x => x.title === title);
    if (!c) {
      const now = Date.now();
      c = { id: uid('case'), title, type: detectIssuer(title + ' ' + (r.sender ?? '')).type, status: 'open', nextStep: '', ref: '', createdAt: now, updatedAt: now, archived: false, docs: [], billIds: [], contractIds: [], deadlines: [], notes: [] };
      cases.push(c); created++;
    }
    if (!c.docs.some(d => d.id === r.docId)) c.docs.push({ id: r.docId, name: r.title, role: 'in', dateISO: isoLocal(new Date(r.updatedAt || Date.now())) });
    if (isIso(r.deadlineISO) && !c.deadlines.some(d => d.docId === r.docId)) c.deadlines.push({ id: uid('d'), iso: r.deadlineISO, label: r.deadlineLabel || r.title, done: r.status === 'zavrseno' || r.status === 'arhivirano', docId: r.docId });
  }
  if (created) saveCases(cases, st);
  st.setItem(SCHEMA_KEY, '71');
  return { created };
}
export { addDaysISO, addMonthsISO };
