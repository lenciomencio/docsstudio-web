// Offline Local AI: rule-based and statistical text analysis that runs entirely on the device.
// No model file, no download, no network call. Input is capped, so memory use stays small and predictable.
import { extractDeadlines, type DetectedDeadline } from '../utils/deadlines';
import { parseEur } from '../utils/kit71';
import { foldText } from '../core/fold';

export const LOCAL_AI_INFO = { downloads: 0, network: false, maxChars: 200_000 } as const;
const cap = (t: string) => (t || '').slice(0, LOCAL_AI_INFO.maxChars).replace(/\r\n?/g, '\n');

export type GermanDocType = 'Bescheid' | 'Rechnung' | 'Vertrag' | 'Mahnung' | 'Kuendigung' | 'Einladung' | 'Lohnabrechnung' | 'Kontoauszug' | 'Brief';

// ---------- sentences ----------
export function splitSentences(text: string): string[] {
  const D = '\u0001', B = '\u0002';
  const s = cap(text)
    .replace(/\b(Nr|Str|bzw|Abs|Art|ca|inkl|zzgl|ggf|Dr|Tel|St|evtl|usw|vgl|Ziff|Kto|geb|gem|Hr|Fr|Prof|max|min)\./g, '$1' + D)
    .replace(/\b([zdu])\.\s?([BhaA])\./g, '$1' + D + ' $2' + D)
    .replace(/(^|[^\d.])(\d{1,2})\.(?=\s*(?:\d|Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember))/g, '$1$2' + D)
    .replace(/(\d)\.(?=\d)/g, '$1' + D)
    .replace(/([.!?])\s+(?=[\p{Lu}\d„"(•])/gu, '$1' + B)
    .replace(/\n\s*\n+/g, B)
    .replace(/:\s*\n/g, ':' + B);
  return s.split(B).map(x => x.split(D).join('.').replace(/\s+/g, ' ').trim()).filter(x => x.length > 2);
}

const STOP = new Set(('der die das den dem des ein eine einer eines einem einen und oder aber ist sind war wird werden wurde haben hat sein seine ihr ihre ihren ihrem ihrer sie wir uns unser unsere ich mir mich es er zu zum zur von vom mit auf für fur im in an am als auch bei nach aus um über uber dass daß nicht nur noch so wie wenn durch bis diese dieser dieses diesem diesen kann können konnen damit bitte sehr geehrte damen herren freundlichen grüßen grussen '
  + 'i je su da se na za od do sa u the a an of to and or is are for on with this that be').split(' '));
const words = (s: string) => foldText(s).match(/[\p{L}\p{N}][\p{L}\p{N}.,-]*[\p{L}\p{N}]|\p{N}/gu) ?? [];
const content = (s: string) => words(s).filter(w => w.length > 2 && !STOP.has(w));
const KEY_RE = /frist|spätestens|bis zum|widerspruch|einspruch|betrag|zahlen|zahlbar|überweisen|kündig|bewillig|abgelehnt|ablehn|festgesetzt|nachzahlung|erstattung|unterlagen|einreichen|termin|vertrag|preis|erhöh|€|EUR|\d{1,2}\.\d{1,2}\.\d{4}/i;

/** Extractive summary: the most informative original sentences, in their original order. */
export function summarizeOffline(text: string, max = 4): string[] {
  const sents = splitSentences(text).filter(s => s.length >= 25 && s.length <= 600 && !/^sehr geehrte|^mit freundlichen/i.test(s));
  if (sents.length <= max) return sents;
  const df = new Map<string, number>();
  const toks = sents.map(s => new Set(content(s)));
  for (const t of toks) for (const w of t) df.set(w, (df.get(w) ?? 0) + 1);
  const scored = sents.map((s, i) => {
    let sc = 0;
    for (const w of toks[i]) sc += Math.min(4, df.get(w)!) - 0.5;
    sc /= Math.sqrt(Math.max(6, toks[i].size));
    if (KEY_RE.test(s)) sc += 1.6;
    if (/\d{1,2}\.\d{1,2}\.\d{4}|\d,\d{2}\s?(€|EUR)/.test(s)) sc += 0.9;
    if (i < 3) sc += 0.4;
    return { i, sc };
  });
  return scored.sort((a, b) => b.sc - a.sc).slice(0, max).sort((a, b) => a.i - b.i).map(x => sents[x.i]);
}

// ---------- facts ----------
export interface LocalFacts {
  amounts: { value: number; label: string; quote: string }[];
  deadlines: DetectedDeadline[];
  ibans: string[];
  refs: { label: string; value: string }[];
  steuerIds: string[];
}
const AMT_LABELS = 'Gesamtbetrag|Rechnungsbetrag|Zahlbetrag|Endbetrag|Gesamtsumme|Nachzahlung|Nachforderung|Erstattung|Guthaben|Abschlag|Abschlagsbetrag|Kaltmiete|Warmmiete|Gesamtmiete|Miete|Monatsbeitrag|Beitrag|Einkommensteuer|Mahngebühr|Mahngebühren|Säumniszuschlag|Kaution|Bruttolohn|Nettolohn|Auszahlungsbetrag|Betrag|Summe';

export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  if (s.startsWith('DE') && s.length !== 22) return false;
  let rem = 0;
  for (const c of s.slice(4) + s.slice(0, 4)) for (const d of (/[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c)) rem = (rem * 10 + Number(d)) % 97;
  return rem === 1;
}

export function extractFacts(text: string): LocalFacts {
  const t = cap(text);
  const amounts: LocalFacts['amounts'] = [];
  const seen = new Set<string>();
  const re = /(?:(?:€|EUR)\s*)?((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?:\s*(?:€|EUR|Euro))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) {
    if (!/€|EUR|Euro/.test(m[0])) continue;
    const before = t.slice(Math.max(0, m.index - 70), m.index);
    const labs = before.match(new RegExp('\\b(?:' + AMT_LABELS + ')\\b', 'gi'));
    const label = labs ? labs[labs.length - 1] : '';
    const value = parseEur(m[1]);
    const key = label.toLowerCase() + value;
    if (!Number.isFinite(value) || seen.has(key)) continue;
    seen.add(key);
    amounts.push({ value, label: label ? label[0].toUpperCase() + label.slice(1) : '', quote: (before.slice(-45) + m[0]).replace(/\s+/g, ' ').trim() });
  }
  const ibans = [...new Set((t.match(/\b[A-Z]{2}\d{2}(?:[ ]?[0-9A-Z]{4}){2,7}(?:[ ]?[0-9A-Z]{1,3})?\b/g) ?? []).map(x => x.replace(/\s/g, '')).filter(ibanValid))];
  const refs: LocalFacts['refs'] = [];
  const rr = /\b(Aktenzeichen|Geschäftszeichen|Steuernummer|Kundennummer|Vertragskonto|Vertragsnummer|Rechnungsnummer|Rechnungs-Nr\.?|BG-Nummer|Kindergeldnummer|Beitragsnummer|Versicherungsnummer|Versicherungsschein-Nr\.?|Kassenzeichen|Az\.?)\s*[:#]?\s*([A-Z0-9](?:[A-Z0-9\-/.]| (?=\d))*[A-Z0-9])/gi;
  while ((m = rr.exec(t)) !== null) {
    if (/\d{3}/.test(m[2]) && !refs.some(r => r.value === m![2])) refs.push({ label: m[1], value: m[2] });
  }
  const steuerIds: string[] = [];
  const sr = /(?:steuer[\s-]*id(?:entifikationsnummer|entnummer)?|identifikationsnummer|idnr\.?)[^\d]{0,20}(\d[\d ]{9,13}\d)/gi;
  while ((m = sr.exec(t)) !== null) { const d = m[1].replace(/\s/g, ''); if (d.length === 11 && !steuerIds.includes(d)) steuerIds.push(d); }
  return { amounts, deadlines: extractDeadlines(t), ibans, refs, steuerIds };
}

/** The amount most likely to matter: a labelled total first, otherwise the largest. */
export function mainAmount(f: LocalFacts): number | undefined {
  const rank = ['gesamtbetrag', 'rechnungsbetrag', 'zahlbetrag', 'endbetrag', 'gesamtsumme', 'nachzahlung', 'nachforderung', 'abschlag', 'abschlagsbetrag'];
  for (const r of rank) { const a = f.amounts.find(x => x.label.toLowerCase() === r); if (a) return a.value; }
  return f.amounts.length ? Math.max(...f.amounts.map(a => a.value)) : undefined;
}

// ---------- classification ----------
const TYPE_RULES: [GermanDocType, RegExp, number][] = [
  ['Mahnung', /\b(?:letzte |erste |zweite |\d\. )?mahnung\b|zahlungserinnerung|mahngebühr|mahnbescheid|zahlungsverzug/gi, 3],
  ['Kontoauszug', /kontoauszug|alter kontostand|neuer kontostand/gi, 4],
  ['Lohnabrechnung', /lohnabrechnung|gehaltsabrechnung|entgeltabrechnung|verdienstabrechnung|auszahlungsbetrag/gi, 4],
  ['Bescheid', /[\p{L}-]*bescheid\b|rechtsbehelfsbelehrung|wird festgesetzt|bewilligt|antrag (?:wird|haben wir) abgelehnt/giu, 2.5],
  ['Kuendigung', /kündigungsbestätigung|hiermit kündige|kündigen wir|bestätigen wir ihre kündigung/gi, 4],
  ['Rechnung', /\brechnung\b|rechnungsnummer|rechnungsdatum|rechnungsbetrag|zahlbar bis|umsatzsteuer|\bmwst\b/gi, 2],
  ['Vertrag', /[\p{L}-]*vertrag\b|vertragspartner|vertragslaufzeit|§\s?\d+\s+[A-ZÄÖÜ]\w+|unterschrift/gu, 1.2],
  ['Einladung', /\beinladung\b|laden wir sie|vorsprache|ihr termin|termin am|bitte erscheinen/gi, 3],
];
export function classifyGermanDoc(text: string, title = ''): { type: GermanDocType; confidence: number } {
  const t = cap(text);
  const head = title + '\n' + t.slice(0, 700);
  const scores = TYPE_RULES.map(([type, re, w]) => ({ type, s: Math.min(4, (t.match(re) ?? []).length) * w + Math.min(2, (head.match(re) ?? []).length) * w * 1.5 }));
  scores.sort((a, b) => b.s - a.s);
  const total = scores.reduce((a, b) => a + b.s, 0);
  if (scores[0].s < 2.4) return { type: 'Brief', confidence: 0.4 };
  return { type: scores[0].type, confidence: Math.round((scores[0].s / total) * 100) / 100 };
}

// ---------- questions ----------
const CYR: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ђ: 'đ', е: 'e', ж: 'ž', з: 'z', и: 'i', ј: 'j', к: 'k', л: 'l', љ: 'lj', м: 'm', н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ћ: 'ć', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'č', џ: 'dž', ш: 'š' };
const lat = (s: string) => Array.from(s.toLowerCase()).map(c => CYR[c] ?? c).join('');
type Need = 'date' | 'amount' | 'iban' | 'ref' | null;
const ASK: [RegExp, Need, string[]][] = [
  [/iban|kont[oa]|racun na|account|compte|cuenta|conto|حساب/, 'iban', ['iban', 'konto', 'überweisen']],
  [/kad|rok|dokle|when|deadline|due|until|wann|frist|bis wann|quand|delai|échéance|cuando|plazo|quando|scadenza|متى|موعد/, 'date', ['frist', 'spätestens', 'bis', 'termin', 'zahlbar', 'fällig']],
  [/koliko|iznos|cijen|platit|how much|amount|pay|cost|wie ?viel|betrag|kosten|combien|montant|cuanto|importe|quanto|importo|كم|مبلغ/, 'amount', ['betrag', 'gesamtbetrag', 'zahlen', 'abschlag', 'preis', 'beitrag']],
  [/broj|predmet|aktenzeichen|reference|number|nummer|numero|رقم/, 'ref', ['aktenzeichen', 'nummer', 'kundennummer', 'steuernummer', 'vertragskonto']],
  [/zalb|žalb|prigovor|appeal|object|widerspruch|einspruch|recours|recurso|ricorso|اعتراض/, null, ['widerspruch', 'einspruch', 'rechtsbehelfsbelehrung', 'monats']],
  [/otkaz|raskid|cancel|terminat|kündig|résili|rescind|disd|إلغاء/, null, ['kündigung', 'kündigungsfrist', 'vertrag']],
  [/dokument|papir|prilo|donijeti|document|bring|unterlagen|nachweis|pièces|الوثائق|وثائق/, null, ['unterlagen', 'nachweise', 'bescheinigung', 'vorlegen', 'einreichen', 'mitbringen']],
  [/sta traz|šta traž|sta moram|šta moram|what do|must i|was muss|verlangt|que dois|que debo|cosa devo|ماذا/, null, ['bitte', 'müssen', 'einreichen', 'senden', 'zahlen']],
  [/ko |tko |who|sender|wer |absender|qui |quien|chi |من/, null, ['amt', 'gmbh', 'behörde', 'absender', 'kasse']],
];
const NEED_RE: Record<Exclude<Need, null>, RegExp> = {
  date: /\d{1,2}\.\s?(?:\d{1,2}\.\s?\d{4}|[A-Z][a-zä]+)|innerhalb|tagen|monat/i,
  amount: /\d,\d{2}\s?(?:€|EUR|Euro)|(?:€|EUR)\s?\d/i,
  iban: /\b[A-Z]{2}\d{2}(?:\s?[0-9A-Z]{4}){3,}/,
  ref: /(?:nummer|zeichen|konto|az\.?|nr\.?)\s*:?\s*[A-Z0-9/-]*\d{3}/i,
};
export interface LocalAnswer { quotes: string[]; score: number }
/** Answers a question with the best matching original passages, or null when the text does not contain an answer. */
export function answerOffline(question: string, text: string, max = 2): LocalAnswer | null {
  const q = lat(question);
  const qFold = foldText(q);
  let need: Need = null;
  const terms = new Map<string, number>();
  for (const w of content(q)) terms.set(w, 2);
  for (const [re, n, syn] of ASK) if (re.test(q) || re.test(qFold)) { need ??= n; for (const s of syn) { const f = foldText(s); terms.set(f, Math.max(terms.get(f) ?? 0, 1)); } }
  if (!terms.size) return null;
  const sents = splitSentences(text);
  const bag = sents.map(s => ({ s, f: foldText(s) }));
  const idf = new Map<string, number>();
  for (const w of terms.keys()) { const n = bag.filter(b => b.f.includes(w)).length; idf.set(w, n ? Math.log(1 + bag.length / n) : 0); }
  const hits = bag.map((b, i) => {
    let sc = 0;
    for (const [w, wt] of terms) if (idf.get(w) && (w.length > 3 ? b.f.includes(w) : new RegExp('(^|[^\\p{L}])' + w + '($|[^\\p{L}])', 'u').test(b.f))) sc += wt * idf.get(w)!;
    if (need) sc = NEED_RE[need].test(b.s) ? sc + 3 : sc * 0.25;
    return { i, sc, s: b.s };
  }).filter(x => x.sc >= 1.2).sort((a, b) => b.sc - a.sc);
  if (!hits.length) return null;
  const top = hits.filter(x => x.sc >= hits[0].sc * 0.6).slice(0, max).sort((a, b) => a.i - b.i);
  return { quotes: top.map(x => x.s.length > 420 ? x.s.slice(0, 417) + '…' : x.s), score: Math.round(hits[0].sc * 100) / 100 };
}

/** Sentences in which the letter asks the reader to do something. */
export function extractRequests(text: string, max = 5): string[] {
  const re = /\bbitte\b(?! (?:beachten|haben))|\b(?:müssen|haben) sie\b|sie (?:müssen|sind verpflichtet|haben .{0,60} zu )|wir bitten sie|reichen sie|senden sie|zahlen sie|überweisen sie|legen sie .{0,60} vor|sind .{0,60} einzureichen|ist .{0,60} zu (?:zahlen|entrichten)/i;
  return splitSentences(text).filter(s => re.test(s) && s.length < 500).slice(0, max);
}

export interface OfflineAnalysis { docType: GermanDocType; confidence: number; summary: string[]; facts: LocalFacts; requests: string[] }
/** Full offline analysis of one document. Synchronous on purpose: there is nothing to download or to wait for. */
export function analyzeDocumentOffline(text: string, title = ''): OfflineAnalysis {
  const c = classifyGermanDoc(text, title);
  return { docType: c.type, confidence: c.confidence, summary: summarizeOffline(text), facts: extractFacts(text), requests: extractRequests(text) };
}
