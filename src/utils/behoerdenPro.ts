// Bescheid Analyzer and appointment assistant (Bürgeramt, Finanzamt, Ausländerbehörde ...). 100% offline.
import { applyBgb193Rollover, addMonthsISO, getSelectedBundesland, type BundeslandCode } from './holidays';
import { detectInstitution, extractMissingDocsChecklist, extractReferenceNumber } from './behoerden';
import { splitSentences, extractFacts, extractRequests } from '../ai/localAi';
import { detectLetterDate } from './cases';
import { KV, ls, loadJson, saveJson, uid, addDaysISO, isoLocal } from './kit71';
import type { Block } from '../core/docmodel';

export type Outcome = 'approved' | 'rejected' | 'partial' | 'unknown';
export interface BescheidDeadline { iso: string; rawISO: string; rolled: boolean; label: string; quote: string; relative: boolean }
export interface BescheidRemedy { kind: 'Widerspruch' | 'Einspruch' | 'Klage'; periodDays?: number; periodMonths?: number; assumed: boolean; rawISO: string | null; effectiveISO: string | null; rolled: boolean; quote: string }
export interface BescheidAnalysis {
  isBescheid: boolean; kind: string; authority: string; ref: string; letterDateISO: string | null;
  outcome: Outcome; outcomeQuotes: string[]; obligations: string[]; deadlines: BescheidDeadline[]; remedy: BescheidRemedy | null;
  missing: { id: string; germanTerm: string }[]; missingQuotes: string[]; amounts: { value: number; label: string }[];
}

const NUM: Record<string, number> = { ein: 1, eine: 1, einen: 1, einer: 1, eines: 1, einem: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, acht: 8, zehn: 10, vierzehn: 14 };
/** "innerhalb von zwei Wochen", "binnen 14 Tagen", "innerhalb eines Monats" */
export function parsePeriod(s: string): { days?: number; months?: number } | null {
  const m = /(?:innerhalb|binnen|frist von)\s+(?:von\s+)?(\d{1,2}|ein(?:e[mnrs]?)?|zwei|drei|vier|fünf|sechs|acht|zehn|vierzehn)\s+(tag|woche|monat)/i.exec(s);
  if (!m) return null;
  const n = NUM[m[1].toLowerCase()] ?? Number(m[1]);
  if (!n) return null;
  const u = m[2].toLowerCase();
  return u === 'monat' ? { months: n } : { days: u === 'woche' ? n * 7 : n };
}
const endOf = (from: string, p: { days?: number; months?: number }) => (p.months ? addMonthsISO(from, p.months) : addDaysISO(from, p.days ?? 0));

export function analyzeBescheid(text: string, o: { land?: BundeslandCode; now?: Date } = {}): BescheidAnalysis {
  const land = o.land ?? getSelectedBundesland();
  const t = text || '';
  const sents = splitSentences(t);
  const kindM = /(?:^|[^\p{L}])([A-ZÄÖÜ][\p{L}-]*bescheid)(?:e[ns]?)?(?![\p{L}])/u.exec(t);
  const isBescheid = /bescheid(?!en\b|ung|ige)|rechtsbehelfsbelehrung/i.test(t);
  const kind = kindM?.[1] ?? 'Bescheid';
  const letterDateISO = detectLetterDate(t);

  const NEG = /abgelehnt|ablehnen|lehnen wir|nicht (?:bewilligt|genehmigt|entsprochen|stattgegeben|anerkannt)|nicht entsprechen|zurückgewiesen|aufgehoben|versagt/i;
  const POS = /(?:bewilligt|bewilligen wir|stattgegeben|genehmigt|anerkannt|wird erteilt|wird gewährt|antrag wird entsprochen|haben wir entsprochen)/i;
  const law = /widerspruch|einspruch|rechtsbehelf|klage/i;
  const negQ: string[] = [], posQ: string[] = [];
  let partial = false;
  for (const s of sents) {
    if (law.test(s)) continue;
    if (/teilweise|im übrigen/i.test(s) && (NEG.test(s) || POS.test(s))) partial = true;
    if (NEG.test(s)) negQ.push(s);
    else if (POS.test(s)) posQ.push(s);
  }
  const outcome: Outcome = partial || (negQ.length && posQ.length) ? 'partial' : negQ.length ? 'rejected' : posQ.length ? 'approved' : 'unknown';

  // legal remedy
  let remedy: BescheidRemedy | null = null;
  const rs = sents.filter(s => law.test(s));
  if (rs.length && (isBescheid || /rechtsbehelfsbelehrung/i.test(t))) {
    const q = rs.find(s => parsePeriod(s)) ?? rs.find(s => /(?:kann|können|möglich|zulässig|erheben|einlegen|eingelegt)/i.test(s)) ?? rs[0];
    const withPeriod = parsePeriod(q);
    const kindR = /einspruch/i.test(q) ? 'Einspruch' : /widerspruch/i.test(q) ? 'Widerspruch' : /klage/i.test(q) ? 'Klage' : /einspruch|finanzamt/i.test(t) ? 'Einspruch' : 'Widerspruch';
    const p = withPeriod ?? (/mahnbescheid|vollstreckungsbescheid|bußgeldbescheid/i.test(t) ? { days: 14 } : { months: 1 });
    const rawISO = letterDateISO ? endOf(letterDateISO, p) : null;
    const eff = rawISO ? applyBgb193Rollover(rawISO, land) : null;
    remedy = { kind: kindR, periodDays: p.days, periodMonths: p.months, assumed: !withPeriod, rawISO, effectiveISO: eff?.effectiveISO ?? null, rolled: !!eff?.rolledOver, quote: q };
  }

  // other deadlines: explicit dates and "within N days"
  const deadlines: BescheidDeadline[] = [];
  const push = (rawISO: string, label: string, quote: string, relative: boolean) => {
    const e = applyBgb193Rollover(rawISO, land);
    if (!deadlines.some(d => d.iso === e.effectiveISO)) deadlines.push({ iso: e.effectiveISO, rawISO, rolled: e.rolledOver, label, quote, relative });
  };
  for (const d of extractFacts(t).deadlines) if (d.priority === 'high' && d.dateISO !== letterDateISO) push(d.dateISO, d.label, d.context, false);
  if (letterDateISO) for (const s of sents) { if (law.test(s)) continue; const p = parsePeriod(s); if (p) push(endOf(letterDateISO, p), 'Frist', s, true); }
  deadlines.sort((a, b) => a.iso.localeCompare(b.iso));

  const missQ = sents.filter(s => /fehl(?:t|en|ende)|nachreichen|noch (?:nicht vor|einzureichen|benötig)|reichen sie|einzureichen|vorzulegen|legen sie|benötigen wir/i.test(s) && !law.test(s));
  return {
    isBescheid, kind, authority: detectInstitution(t)?.name ?? '', ref: extractReferenceNumber(t) ?? extractFacts(t).refs[0]?.value ?? '', letterDateISO,
    outcome, outcomeQuotes: [...negQ, ...posQ].slice(0, 3), obligations: extractRequests(t).filter(s => !law.test(s)), deadlines, remedy,
    missing: extractMissingDocsChecklist(missQ.join('\n')).map(c => ({ id: c.id, germanTerm: c.germanTerm })), missingQuotes: missQ.slice(0, 4),
    amounts: extractFacts(t).amounts.map(a => ({ value: a.value, label: a.label })).slice(0, 6),
  };
}

// ---------- appointments ----------
export const TERMINE_KEY = 'ds_termine_v1';
export const TERMIN_KINDS = ['buergeramt', 'finanzamt', 'auslaenderbehoerde', 'other'] as const;
export type TerminKind = typeof TERMIN_KINDS[number];
/** Official German document names; the app shows a translation next to them. */
export const TERMIN_DOCS = {
  pass: 'Reisepass / Personalausweis', letter: 'Einladung / Anschreiben', melde: 'Meldebescheinigung', wgb: 'Wohnungsgeberbestätigung', photo: 'Biometrisches Passfoto',
  title: 'Aufenthaltstitel', lohn: 'Letzte 3 Lohnabrechnungen', vertrag: 'Arbeitsvertrag', miete: 'Mietvertrag', kk: 'Versicherungsnachweis (Krankenkasse)',
  steuerid: 'Steuer-ID', lstb: 'Lohnsteuerbescheinigung', bescheid: 'Letzter Bescheid', kind: 'Geburtsurkunde / Kindergeldbescheid', fee: 'EC-Karte / Gebühr',
} as const;
export type TerminDocId = keyof typeof TERMIN_DOCS;
const DEFAULT_DOCS: Record<TerminKind, TerminDocId[]> = {
  buergeramt: ['pass', 'wgb', 'photo', 'fee'],
  finanzamt: ['pass', 'steuerid', 'letter', 'lstb', 'melde', 'kind'],
  auslaenderbehoerde: ['pass', 'title', 'photo', 'lohn', 'vertrag', 'miete', 'kk', 'melde', 'fee'],
  other: ['pass', 'letter'],
};
/** Questions in German, because they are asked at a German office. */
export const TERMIN_QUESTIONS: Record<TerminKind, string[]> = {
  buergeramt: ['Welche Unterlagen fehlen noch?', 'Wann ist das Dokument fertig und wie werde ich informiert?', 'Welche Gebühr fällt an?'],
  finanzamt: ['Ab welchem Monat gilt die Änderung?', 'Welche Nachweise fehlen noch?', 'Muss ich zusätzlich etwas über ELSTER einreichen?', 'Bekomme ich eine schriftliche Bestätigung?'],
  auslaenderbehoerde: ['Welche Unterlagen fehlen noch?', 'Bekomme ich eine Fiktionsbescheinigung für die Wartezeit?', 'Wie lange dauert die Bearbeitung?', 'Darf ich in dieser Zeit arbeiten und reisen?'],
  other: ['Welche Unterlagen fehlen noch?', 'Was ist der nächste Schritt und bis wann?'],
};
export interface TerminItem { doc?: TerminDocId; label?: string; done: boolean }
export interface TerminRec { id: string; kind: TerminKind; title: string; dateISO: string; time: string; place: string; number: string; pin: string; checklist: TerminItem[]; questions: string[]; caseId?: string; notes: string; createdAt: number }

export function newTermin(kind: TerminKind, dateISO = isoLocal()): TerminRec {
  return { id: uid('t'), kind, title: '', dateISO, time: '', place: '', number: '', pin: '', checklist: DEFAULT_DOCS[kind].map(doc => ({ doc, done: false })), questions: [...TERMIN_QUESTIONS[kind]], notes: '', createdAt: Date.now() };
}
export const loadTermine = (st: KV | undefined = ls()) => loadJson<TerminRec[]>(TERMINE_KEY, [], st);
export function saveTermin(t: TerminRec, st: KV | undefined = ls()): void {
  const all = loadTermine(st).filter(x => x.id !== t.id);
  saveJson(TERMINE_KEY, [...all, t].sort((a, b) => (a.dateISO + a.time).localeCompare(b.dateISO + b.time)), st);
}
export const deleteTermin = (id: string, st: KV | undefined = ls()) => saveJson(TERMINE_KEY, loadTermine(st).filter(x => x.id !== id), st);

export interface SummaryLabels { heading: string; when: string; place: string; number: string; docs: string; questions: string; caseDocs: string; timeline: string; notes: string; docLabel: (i: TerminItem) => string }
/** Content of the one-page summary to take along. The PIN is left out because the page may be shown or lost. */
export function terminSummaryBlocks(t: TerminRec, L: SummaryLabels, c?: { title: string; ref: string; nextStep: string; docs: { name: string; dateISO: string }[]; timeline: { iso: string; text: string }[] }): Block[] {
  const de = (iso: string) => iso.split('-').reverse().join('.');
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const p = (text: string, b = false): Block => ({ kind: 'p', runs: [{ text, b }] });
  const li = (text: string): Block => ({ kind: 'li', list: 'ul', runs: [{ text: cut(text, 95) }] });
  const out: Block[] = [{ kind: 'h2', runs: [{ text: cut(t.title || L.heading, 60) }] }, p(L.when + ': ' + de(t.dateISO) + (t.time ? ' ' + t.time : ''), true)];
  if (t.place) out.push(p(L.place + ': ' + cut(t.place, 90)));
  if (t.number || c?.ref) out.push(p(L.number + ': ' + [t.number, c?.ref].filter(Boolean).join(' · ')));
  out.push({ kind: 'h3', runs: [{ text: L.docs }] }, ...t.checklist.slice(0, 10).map(i => li((i.done ? '[x] ' : '[  ] ') + L.docLabel(i))));
  if (t.questions.length) out.push({ kind: 'h3', runs: [{ text: L.questions }] }, ...t.questions.slice(0, 5).map(li));
  if (c?.docs.length) out.push({ kind: 'h3', runs: [{ text: L.caseDocs + ': ' + cut(c.title, 50) }] }, ...c.docs.slice(-4).map(d => li(de(d.dateISO) + '  ' + d.name)));
  if (t.notes) out.push({ kind: 'h3', runs: [{ text: L.notes }] }, p(cut(t.notes, 220)));
  return out;
}
