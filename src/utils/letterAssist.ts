// Behörden Assistent: reads a German official letter on this device and explains it in Serbian (ijekavica).
// Pure functions, no network and no DOM. The optional AI pass only refines what is found here.
import { BEHOERDEN_INSTITUTIONS, detectLetterKind, extractMissingDocsChecklist, extractReferenceNumber, type ChecklistItem, type LetterKind } from './behoerden';
import { addMonthsISO } from './holidays';

export type SenderKind = 'behoerde' | 'krankenkasse' | 'energie' | 'miete' | 'bank' | 'versicherung' | 'telekom' | 'arbeitgeber' | 'unbekannt';
export interface LetterSender { id: string; name: string; kind: SenderKind; what: string; steps: string[] }
export interface LetterDeadline {
  iso: string;
  display: string;
  daysLeft: number;
  label: string;
  /** 'text' = date written in the letter, 'relative' = "innerhalb von 14 Tagen", 'objection' = one month after the letter */
  source: 'text' | 'relative' | 'objection';
}
export interface LetterReport {
  readable: boolean;
  sender: LetterSender;
  letterKind: LetterKind;
  ref: string | null;
  amountEur?: number;
  iban?: string;
  letterDate: string | null;
  deadline: LetterDeadline | null;
  what: string;
  todo: string[];
  until: string;
  docs: ChecklistItem[];
}

// ---------- sender ----------
const OTHER_SENDERS: { id: string; name: string; kind: SenderKind; pattern: RegExp; what: string; steps: string[] }[] = [
  { id: 'strom', name: 'Snabdjevač energijom', kind: 'energie', pattern: /\b(?:EnBW|E\.ON|Vattenfall|MONTANA|Naturstrom|Stadtwerke)\b|stromrechnung|gasrechnung|energieversorg|stromlieferung|zählerstand|abschlag/gi, what: 'Pismo snabdjevača strujom ili gasom.', steps: ['Uporedi Zählerstand (stanje brojila) i Abschlag (mjesečnu ratu) sa prethodnim računom.'] },
  { id: 'miete', name: 'Stanodavac / Hausverwaltung', kind: 'miete', pattern: /hausverwaltung|vermieter|mietvertrag|mieterhöhung|nebenkostenabrechnung|betriebskostenabrechnung|kaltmiete|mietverhältnis/gi, what: 'Pismo o stanu: ugovor, stanarina ili režije.', steps: ['Uporedi iznose sa ugovorom o stanu. Obračun režija (Nebenkosten) možeš osporiti ako nešto nije tačno.'] },
  { id: 'bank', name: 'Banka', kind: 'bank', pattern: /\b(?:DKB|Sparkasse|Commerzbank|Volksbank|Postbank|ING-DiBa|Deutsche Bank)\b|kontoauszug|girokonto|kreditkarte|kontoführung/gi, what: 'Pismo banke o računu, kartici ili uslovima.', steps: ['Provjeri transakcije i iznose. Nikad ne šalji PIN ili TAN, ni kad pismo to traži.'] },
  { id: 'versicherung', name: 'Osiguranje', kind: 'versicherung', pattern: /\b(?:Allianz|HUK|ERGO|AXA|Barkibu|Generali|Debeka)\b|versicherungsschein|haftpflicht|beitragsrechnung|versicherungsnehmer/gi, what: 'Pismo osiguravajućeg društva o polisi ili premiji.', steps: ['Provjeri iznos premije i datum od kojeg važi promjena. Kod poskupljenja često imaš pravo na otkaz.'] },
  { id: 'telekom', name: 'Telekom / internet', kind: 'telekom', pattern: /\b(?:Telekom|Vodafone|O2|1&1|Congstar)\b|mobilfunk|internetanschluss/gi, what: 'Pismo telefonskog ili internet operatera.', steps: ['Provjeri trajanje ugovora i otkazni rok.'] },
  { id: 'arbeit', name: 'Poslodavac', kind: 'arbeitgeber', pattern: /arbeitsvertrag|lohnabrechnung|gehaltsabrechnung|entgeltabrechnung|abmahnung|arbeitgeber/gi, what: 'Dokument poslodavca: ugovor, platna lista ili dopis.', steps: ['Uporedi sate, iznose i datume sa svojom evidencijom.'] },
];
const KK_NAMES: [RegExp, string][] = [[/\bAOK\b/i, 'AOK'], [/\bDAK\b/i, 'DAK'], [/techniker krankenkasse|\bTK\b/, 'Techniker Krankenkasse (TK)'], [/\bbarmer\b/i, 'BARMER'], [/\bIKK\b/i, 'IKK'], [/\bBKK\b/i, 'BKK']];
/** "Stuttgart", "Bad Cannstatt": the place right after the office name, only when it stands on the same line. */
const place = (text: string, word: string) => new RegExp(word + '[ \\t]+((?:Bad[ \\t]+)?[A-ZÄÖÜ][a-zäöüß]{2,}(?:-[A-ZÄÖÜ][a-zäöüß]+)?)').exec(text)?.[1];
const NOT_A_PLACE = /^(?:Datum|Bescheid|Steuer|Ihr|Ihre|Sehr|Aktenzeichen|Einkommen|Postfach|Betreff|Telefon|Seite|Kundennummer|Schreiben|Mitteilung|Einladung|Mahnung|Bitte|Guten|Zahlbar)/;

/** The sender named most often wins; a mention at the top (letterhead) weighs more than one in the running text. */
export function detectSender(text: string): LetterSender {
  const head = text.slice(0, 400);
  let best: LetterSender | null = null, top = 0;
  const weigh = (re: RegExp) => {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
    return (text.match(g)?.length ?? 0) + 3 * (head.match(g)?.length ?? 0);
  };
  for (const i of BEHOERDEN_INSTITUTIONS) {
    // the plain name of the office is a much stronger sign than a topic word such as "Steuernummer"
    const n = weigh(i.pattern) + 3 * weigh(new RegExp(i.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'));
    if (n > top) {
      top = n;
      let name = i.name;
      if (i.id === 'krankenkasse') name = KK_NAMES.find(([re]) => re.test(text))?.[1] ?? name;
      else { const p = place(text, i.name); if (p && !NOT_A_PLACE.test(p)) name += ' ' + p; }
      best = { id: i.id, name, kind: i.id === 'krankenkasse' ? 'krankenkasse' : 'behoerde', what: i.summary, steps: i.defaultSteps };
    }
  }
  for (const o of OTHER_SENDERS) {
    const n = weigh(o.pattern);
    if (n > top) {
      top = n;
      const brand = new RegExp(o.pattern.source.split('|').slice(0, 8).join('|').replace(/\)\\b[\s\S]*$/, ')\\b')).exec(text)?.[0];
      best = { id: o.id, name: brand && /^[A-Z0-9]/.test(brand) ? brand : o.name, kind: o.kind, what: o.what, steps: o.steps };
    }
  }
  return best ?? { id: 'unbekannt', name: 'Nepoznat pošiljalac', kind: 'unbekannt', what: 'Dopis čijeg pošiljaoca nisam sigurno prepoznao.', steps: ['Provjeri na vrhu pisma ko ga šalje i šta je navedeno u naslovu (Betreff).'] };
}

// ---------- dates ----------
const MONTHS = ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
const DATE_SRC = '(\\d{1,2})\\.\\s?(?:(\\d{1,2})\\.\\s?(20\\d{2}|\\d{2})(?!\\d)|(januar|februar|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember)\\s+(20\\d{2}))';
const p2 = (n: number) => String(n).padStart(2, '0');
function isoFrom(m: RegExpExecArray, at: number): string | null {
  const d = Number(m[at]);
  const mo = m[at + 1] ? Number(m[at + 1]) : MONTHS.indexOf((m[at + 3] ?? '').toLowerCase().replace('maerz', 'märz')) + 1;
  let y = Number(m[at + 2] ?? m[at + 4]);
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return mo >= 1 && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? y + '-' + p2(mo) + '-' + p2(d) : null;
}
export const displayDE = (iso: string) => iso.split('-').reverse().join('.');
export function daysLeft(iso: string, now = new Date()): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
}
const addDays = (iso: string, n: number) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
export const inDays = (n: number) => {
  if (n === 0) return 'danas';
  const a = Math.abs(n), one = a % 10 === 1 && a % 100 !== 11;
  return n < 0 ? 'prije ' + a + (one ? ' dan' : ' dana') : n === 1 ? 'sutra' : 'za ' + a + (one ? ' dan' : ' dana');
};

/** Date of the letter itself: "Datum: …", "Stuttgart, den …", "Bescheid vom …", otherwise the first date in the header. */
export function letterDate(text: string): string | null {
  for (const src of ['datum\\s*:?\\s*' + DATE_SRC, ',\\s*(?:den\\s+)?' + DATE_SRC, '(?:bescheid|schreiben)[^\\n.]{0,40}?\\bvom\\s+' + DATE_SRC]) {
    const m = new RegExp(src, 'i').exec(text);
    const iso = m && isoFrom(m, 1);
    if (iso) return iso;
  }
  const m = new RegExp(DATE_SRC, 'i').exec(text.slice(0, 500));
  if (!m || /(?:bis|spätestens|fällig|frist|geb\w*|am)[^\n]{0,14}$/i.test(text.slice(0, m.index))) return null;
  return isoFrom(m, 1);
}

// The keyword has to stand directly before the date, so the date of the letter is never mistaken for a deadline.
const GAP = '[^\\d\\n.;]{0,28}';
const RULES: { re: RegExp; label: string; rank: number }[] = [
  { re: new RegExp('(?:zahlungsziel|zahlbar|zahlungsfrist|fällig|fälligkeit|fälligkeitsdatum|überweisen\\s+sie[^\\n.]{0,60}?\\bbis|zahlen\\s+sie[^\\n.]{0,60}?\\bbis|begleichen\\s+sie[^\\n.]{0,60}?\\bbis)' + GAP + DATE_SRC, 'gi'), label: 'Rok za uplatu', rank: 0 },
  { re: new RegExp('(?:widerspruchsfrist|einspruchsfrist|kündigungsfrist|widerrufsfrist)' + GAP + DATE_SRC, 'gi'), label: 'Rok za prigovor ili otkaz', rank: 0 },
  { re: new RegExp('(?:\\bfrist\\b|abgabefrist|einsendeschluss|abgabetermin|spätestens|\\bbis)' + GAP + DATE_SRC, 'gi'), label: 'Zvanični rok (Frist)', rank: 0 },
  { re: new RegExp('(?:rok|najkasnije|platiti\\s+do|dospijeće)' + GAP + DATE_SRC, 'gi'), label: 'Rok', rank: 0 },
  { re: new RegExp('(?:\\btermin|vorsprache|einladung|vorladung)' + GAP + DATE_SRC, 'gi'), label: 'Termin', rank: 1 },
];
const NUM: Record<string, number> = { einer: 1, eines: 1, einem: 1, ein: 1, zwei: 2, zweier: 2, drei: 3, vier: 4, sechs: 6, acht: 8, zehn: 10, vierzehn: 14 };
const REL = /(?:innerhalb|binnen)\s+(?:von\s+)?(\d{1,3}|einer|eines|einem|zweier|zwei|drei|vier|sechs|acht|zehn|vierzehn)\s+(tag|woche|monat)/i;

/** Text of the letter that can carry a period ("vom 01.01.2026 bis 31.12.2026"): the end of a period is not a deadline. */
const isPeriod = (text: string, at: number) => /(?:vom|von|zeitraum|ab)\s*:?\s*\d{1,2}\.\s?\S{1,10}\s?(?:20)?\d{0,4}\s*$/i.test(text.slice(Math.max(0, at - 45), at));

export function findLetterDeadline(text: string, now = new Date()): LetterDeadline | null {
  const found: { iso: string; label: string; rank: number }[] = [];
  for (const r of RULES) {
    r.re.lastIndex = 0;
    for (let m = r.re.exec(text); m; m = r.re.exec(text)) {
      const iso = isoFrom(m, 1);
      if (iso && !isPeriod(text, m.index) && !found.some(f => f.iso === iso)) found.push({ iso, label: r.label, rank: r.rank });
    }
  }
  const make = (iso: string, label: string, source: LetterDeadline['source']): LetterDeadline => ({ iso, display: displayDE(iso), daysLeft: daysLeft(iso, now), label, source });
  if (found.length) {
    // the next one that is still open; when all have passed, the latest
    const open = found.filter(f => daysLeft(f.iso, now) >= 0).sort((a, b) => a.rank - b.rank || a.iso.localeCompare(b.iso));
    const pick = open[0] ?? found.sort((a, b) => b.iso.localeCompare(a.iso))[0];
    return make(pick.iso, pick.label, 'text');
  }
  const base = letterDate(text);
  if (!base) return null;
  const rel = REL.exec(text);
  if (rel) {
    const n = NUM[rel[1].toLowerCase()] ?? Number(rel[1]), unit = rel[2].toLowerCase();
    const iso = unit === 'monat' ? addMonthsISO(base, n) : addDays(base, unit === 'woche' ? n * 7 : n);
    const objection = /einspruch|widerspruch|rechtsbehelf/i.test(text);
    return make(iso, objection ? 'Rok za prigovor' : 'Rok iz pisma', objection ? 'objection' : 'relative');
  }
  if (/rechtsbehelfsbelehrung/i.test(text)) return make(addMonthsISO(base, 1), 'Rok za prigovor', 'objection');
  return null;
}

// ---------- requested documents ----------
const REQUEST = /reichen\s+sie|nachreichen|nachzureichen|einzureichen|einreichen|vorzulegen|vorlegen|legen\s+sie|benötig|beizufügen|beifügen|fügen\s+sie|mitzubringen|mitbringen|bringen\s+sie|übersenden\s+sie|senden\s+sie|schicken\s+sie|fehlende?\s+unterlagen|folgende\s+(?:unterlagen|nachweise|dokumente)|fehlen\s+(?:noch|uns)|dostavi|priloži/i;
/** Documents the letter asks for. Only the sentences with a request count, so "Steuernummer" in the letterhead is no attachment. */
export function requestedDocs(text: string): ChecklistItem[] {
  const parts = text.replace(/\r/g, '').split(/(?<=[^\d\s][.!?])\s+(?=[A-ZÄÖÜ„])|\n{2,}/);
  let hit = '';
  parts.forEach((p, i) => { if (REQUEST.test(p)) hit += '\n' + p + (/:\s*$/.test(p) || /folgende/i.test(p) ? '\n' + (parts[i + 1] ?? '') : ''); });
  return hit ? extractMissingDocsChecklist(hit) : [];
}

export function letterAmount(text: string): number | undefined {
  const N = '(\\d{1,3}(?:\\.\\d{3})+,\\d{2}|\\d+,\\d{2})';
  const m = new RegExp('(?:gesamtbetrag|endbetrag|zahlbetrag|rechnungsbetrag|nachzahlung|nachforderung|offener\\s+betrag|forderung|zu\\s+zahlen|betrag|summe)[^\\n\\d]{0,40}' + N, 'i').exec(text)
    ?? new RegExp(N + '\\s*(?:€|EUR|Euro)', 'i').exec(text);
  const v = m ? Number(m[1].replace(/\./g, '').replace(',', '.')) : NaN;
  return v > 0 ? v : undefined;
}
const eur = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';

const KIND_TEXT: Record<LetterKind, string> = {
  Bescheid: 'Bescheid je zvanična odluka. Ako ne reaguješ u roku, odluka postaje konačna.',
  Mahnung: 'Ovo je opomena: pošiljalac smatra da uplata nije stigla ili kasni.',
  Nachforderung: 'Traže od tebe dodatne dokumente ili doplatu.',
  Einladung: 'Ovo je poziv na termin.',
  Antrag: 'Odnosi se na zahtjev ili formular.',
  Mitteilung: 'Ovo je obavještenje.',
};

export function analyzeLetter(title: string, text: string, now = new Date()): LetterReport {
  const full = (title + '\n' + text).trim();
  const readable = text.replace(/\s/g, '').length >= 20;
  const sender = detectSender(full);
  const docs = requestedDocs(text);
  let letterKind = detectLetterKind(full);
  // a decision with a payment is still a decision: the right to object matters more than the label
  if (letterKind === 'Nachforderung' && !docs.length && /bescheid\b/i.test(full)) letterKind = 'Bescheid';
  const deadline = findLetterDeadline(text, now);
  const dated = letterDate(text);
  const objectBy = dated && /rechtsbehelf|einspruch|widerspruch/i.test(text) ? addMonthsISO(dated, 1) : null;
  const amountEur = letterAmount(text);
  const iban = /\b[A-Z]{2}\d{2}(?:\s?[\dA-Z]{4}){3,7}(?:\s?[\dA-Z]{1,3})?\b/.exec(text)?.[0].trim();
  const ref = extractReferenceNumber(text)?.split(/\s{2,}|\n/)[0].trim() ?? null;
  const by = deadline ? ' do ' + deadline.display : '';

  const what = readable
    ? [sender.kind === 'unbekannt' ? sender.what : 'Pošiljalac: ' + sender.name + '. ' + sender.what, KIND_TEXT[letterKind], amountEur ? 'Pominje se iznos od ' + eur(amountEur) + '.' : ''].filter(Boolean).join(' ')
    : 'U dokumentu nema čitljivog teksta. Vjerovatno je skeniran: otvori ga i pokreni prepoznavanje teksta (OCR), pa se vrati ovdje.';

  const todo: string[] = [];
  if (readable) {
    const pay = amountEur && (letterKind === 'Mahnung' || deadline?.label === 'Rok za uplatu' || /zahlbar|überweisen|zu\s+zahlen|zahlen\s+sie|nachzahlung|begleichen/i.test(text)) && !/abgebucht|sepa-lastschrift|lastschriftverfahren|eingezogen/i.test(text);
    if (pay) todo.push('Provjeri je li iznos tačan i uplati ' + eur(amountEur!) + (deadline?.label === 'Rok za uplatu' ? by : '') + (ref ? '. U svrhu uplate upiši ' + ref + '.' : '.'));
    else if (amountEur && /abgebucht|lastschrift|eingezogen/i.test(text)) todo.push('Iznos se skida automatski sa računa (Lastschrift). Pobrini se da na računu ima dovoljno novca.');
    if (docs.length && letterKind !== 'Einladung') todo.push('Pripremi i pošalji tražene dokumente (' + docs.length + ')' + by + '. Sačuvaj dokaz o slanju.');
    if (letterKind === 'Einladung') todo.push('Dođi na termin' + (deadline?.label === 'Termin' ? ' ' + deadline.display : '') + '. Ako ne možeš, javi se prije termina i zatraži novi.', ...(docs.length ? ['Ponesi tražene dokumente (' + docs.length + '), originale i kopije.'] : []));
    if (letterKind === 'Bescheid') todo.push('Provjeri podatke i iznose. Ako se ne slažeš, uloži ' + (sender.id === 'finanzamt' ? 'Einspruch' : 'Widerspruch') + ' u roku, najčešće mjesec dana od prijema' + (objectBy && daysLeft(objectBy, now) >= 0 ? '; da budeš siguran, najkasnije ' + displayDE(objectBy) : '') + '.');
    for (const st of sender.steps) if (todo.length < 4 && !(letterKind === 'Bescheid' && /Einspruch|Widerspruch|mjesec/i.test(st))) todo.push(st);
  } else todo.push('Otvori dokument i pokreni OCR, ili ga ponovo skeniraj uz dobro svjetlo.');

  const until = deadline
    ? deadline.display + ' (' + inDays(deadline.daysLeft) + '). ' + deadline.label + '.'
      + (deadline.source !== 'text' ? ' Računato od datuma pisma ' + displayDE(letterDate(text)!) + '; tačan početak roka provjeri u pismu.' : '')
    : readable ? 'U tekstu nisam našao jasan rok. Provjeri original, posebno zadnji pasus i poleđinu.' : 'Rok se ne može odrediti bez teksta.';

  return { readable, sender, letterKind, ref, amountEur, iban, letterDate: dated, deadline, what, todo, until, docs };
}

// ---------- optional AI pass ----------
export interface AiLetter { what: string; todo: string[]; until: string; deadlineISO?: string; docs: string[] }
export const letterAiPrompt = (todayISO: string) =>
  'Objasni ovo njemačko službeno pismo osobi koja slabo govori njemački. Piši na srpskom jeziku, ijekavica, latinica, kratko i konkretno. Ne izmišljaj: ako nešto ne piše u pismu, reci da ne piše. Današnji datum je ' + todayISO + '.\n'
  + 'Odgovori samo JSON objektom, bez drugog teksta:\n'
  + '{"sta_je_ovo":"1-3 rečenice","sta_uraditi":["konkretan korak"],"do_kada":"rok i šta se dešava ako se propusti","rok":"YYYY-MM-DD ili prazno","dokumenti":["traženi dokument (njemački naziv)"]}';

export function parseAiLetter(reply: string): AiLetter | null {
  const a = reply.indexOf('{'), b = reply.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(reply.slice(a, b + 1));
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const arr = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, 12) : str(v) ? [str(v)] : []);
    const out: AiLetter = { what: str(j.sta_je_ovo), todo: arr(j.sta_uraditi), until: str(j.do_kada), docs: arr(j.dokumenti) };
    const iso = str(j.rok);
    if (/^20\d{2}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(Date.parse(iso))) out.deadlineISO = iso;
    return out.what || out.todo.length ? out : null;
  } catch { return null; }
}
