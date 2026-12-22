// Behörden-Assistent 2.0: 12 German institutions, plain-language breakdown, missing-docs checklist,
// formal German reply generator, and PDF submission packet builder with Anlagenverzeichnis (100% offline).
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { h, modal, toast } from '../ui';
import { listRecent, getData } from '../store';
import { extractDeadlines, exportIcsEvent, type DetectedDeadline } from './deadlines';
import { loadFormsProfile, type FormsProfile } from '../core/forms';
import { confirmShareWithPiiCheck } from './piiCheck';
import { download } from '../share';

export interface BehoerdeInfo {
  id: string;
  name: string;
  icon: string;
  summary: string;
  defaultSteps: string[];
  pattern: RegExp;
}

export const BEHOERDEN_INSTITUTIONS: readonly BehoerdeInfo[] = [
  {
    id: 'finanzamt',
    name: 'Finanzamt',
    icon: '🏛️',
    summary: 'Poreska uprava (porez na dohodak, Steuerklasse, Steuerbescheid, ELSTER).',
    defaultSteps: [
      'Provjeri Steuernummer / Steuer-ID i tačan rok (Frist) na vrhu pisma.',
      'Ako je u pitanju Steuerbescheid, imaš 1 mjesec za prigovor (Einspruch) ako nešto ne štima.',
      'Pripremi tražene dokaze (Lohnsteuerbescheinigung, računi) i pošalji prije roka.',
    ],
    pattern: /finanzamt|steuerbescheid|einkommensteuer|steuernummer|elster|lohnsteuer/i,
  },
  {
    id: 'auslaenderbehoerde',
    name: 'Ausländerbehörde',
    icon: '🛂',
    summary: 'Ured za strance (Aufenthaltstitel, produženje boravka, radna dozvola, termin).',
    defaultSteps: [
      'Provjeri datum termina i obavezno pripremi sve tražene originale i kopije.',
      'Provjeri važenje pasoša i trenutnog Aufenthaltstitela.',
      'Složi sve priloge u jedan PDF paket (Anlagenverzeichnis) ako šalješ elektronski.',
    ],
    pattern: /ausländerbehörde|aufenthaltstitel|niederlassungserlaubnis|fiktionsbescheinigung|ausländeramt/i,
  },
  {
    id: 'buergeramt',
    name: 'Bürgeramt',
    icon: '🏢',
    summary: 'Gradski ured (Anmeldung, Meldebescheinigung, lična dokumenta, potvrde).',
    defaultSteps: [
      'Provjeri da li je potreban lični dolazak ili slanje poštom/online.',
      'Za prijavu adrese (Anmeldung) obavezno ponesi Wohnungsgeberbestätigung i pasoš.',
    ],
    pattern: /bürgeramt|bürgerbüro|einwohnermeldeamt|meldebescheinigung|anmeldung|wohnungsgeberbestätigung/i,
  },
  {
    id: 'krankenkasse',
    name: 'Krankenkasse',
    icon: '🏥',
    summary: 'Zdravstveno osiguranje (AOK, TK, BARMER, DAK, IKK — doprinosi, porodično osiguranje, potvrde).',
    defaultSteps: [
      'Provjeri Versichertennummer i da li traže potvrdu o prihodima ili školovanju.',
      'Odgovori u roku da izbjegneš privremenu maksimalnu procjenu doprinosa.',
    ],
    pattern: /krankenkasse|\baok\b|techniker|\btk\b|barmer|\bdak\b|\bikk\b|familienversicherung|krankengeld/i,
  },
  {
    id: 'rentenversicherung',
    name: 'Deutsche Rentenversicherung',
    icon: '👵',
    summary: 'Penziono osiguranje (Kontenklärung, Renteninformation, radni staž).',
    defaultSteps: [
      'Provjeri Versicherungsnummer i periode radnog staža u tabeli.',
      'Ako nedostaju periodi iz inostranstva ili školovanja, priloži potvrde.',
    ],
    pattern: /rentenversicherung|renteninformation|kontenklärung|versicherungsverlauf|\bdrv\b/i,
  },
  {
    id: 'agentur_fuer_arbeit',
    name: 'Agentur für Arbeit',
    icon: '💼',
    summary: 'Zavod za zapošljavanje (Arbeitslosengeld I, prijava, kursevi, potvrde).',
    defaultSteps: [
      'Poštuj tačan datum termina (Meldepflicht) kako ne bi došlo do Sperrzeit-a.',
      'Pripremi Arbeitsbescheinigung i Kundennummer.',
    ],
    pattern: /agentur für arbeit|arbeitsagentur|arbeitslosengeld|arbeitsbescheinigung|sperrzeit/i,
  },
  {
    id: 'jobcenter',
    name: 'Jobcenter',
    icon: '📋',
    summary: 'Jobcenter (Bürgergeld, Weiterbewilligungsantrag, Mitwirkungspflicht).',
    defaultSteps: [
      'Provjeri BG-Nummer (Bedarfsgemeinschaftsnummer) i rok za Mitwirkungspflicht.',
      'Skupi sve tražene bankovne izvode i platne liste i pošalji uz dokaz o slanju.',
    ],
    pattern: /jobcenter|bürgergeld|bedarfsgemeinschaft|bg-nummer|weiterbewilligungsantrag|mitwirkungspflicht/i,
  },
  {
    id: 'familienkasse',
    name: 'Familienkasse',
    icon: '👨‍👩‍👧',
    summary: 'Dječiji doplatak (Kindergeld, Kinderzuschlag, potvrde o školovanju/Ausbildungu).',
    defaultSteps: [
      'Provjeri Kindergeldnummer i da li traže dokaz o Ausbildungu ili školovanju djeteta.',
      'Odgovori prije roka da se isplata Kindergelda ne zaustavi.',
    ],
    pattern: /familienkasse|kindergeld|kinderzuschlag|kindergeldnummer/i,
  },
  {
    id: 'wohngeldstelle',
    name: 'Wohngeldstelle',
    icon: '🏠',
    summary: 'Subvencija za stanarinu (Wohngeldantrag, Mietbescheinigung, dokazi o prihodima).',
    defaultSteps: [
      'Provjeri da li nedostaje Mietvertrag, Mietbescheinigung ili zadnje 3 platne liste.',
      'Pošalji kompletan paket priloga da se zahtjev brže obradi.',
    ],
    pattern: /wohngeldstelle|wohngeld|mietbescheinigung|lastenzuschuss/i,
  },
  {
    id: 'rundfunkbeitrag',
    name: 'Rundfunkbeitrag',
    icon: '📺',
    summary: 'TV/Radio pretplata (ARD ZDF Deutschlandradio Beitragsservice).',
    defaultSteps: [
      'Provjeri Beitragsnummer (9 cifara) i da li je stan već prijavljen na drugog člana domaćinstva.',
      'Ako plaćaš, provjeri SEPA nalog ili rok uplate.',
    ],
    pattern: /rundfunkbeitrag|beitragsservice|ard\s*zdf|beitragsnummer/i,
  },
  {
    id: 'zoll',
    name: 'Zoll',
    icon: '🛃',
    summary: 'Carina (KFZ-Steuer, porez na vozilo, carinska obavještenja).',
    defaultSteps: [
      'Provjeri Kassenzeichen / Steuernummer i registarsku oznaku vozila.',
      'Provjeri SEPA nalog ili rok za uplatu KFZ-Steuera.',
    ],
    pattern: /hauptzollamt|\bzoll\b|kraftfahrzeugsteuer|kfz-steuer|kassenzeichen/i,
  },
  {
    id: 'amtsgericht',
    name: 'Amtsgericht',
    icon: '⚖️',
    summary: 'Opštinski sud (Mahnbescheid, Vollstreckungsbescheid, porodični ili sudski dopisi).',
    defaultSteps: [
      'PAŽNJA: Sudski rokovi su kratki (često 14 dana za Widerspruch na Mahnbescheid)!',
      'Odmah provjeri Aktenzeichen i datum prijema na žutoj koverti.',
      'Za pravna pitanja obrati se advokatu ili Rechtsantragsstelle.',
    ],
    pattern: /amtsgericht|mahnbescheid|vollstreckungsbescheid|beschluss|gerichtsvollzieher|geschäftszeichen/i,
  },
];

export type LetterKind = 'Bescheid' | 'Mahnung' | 'Nachforderung' | 'Einladung' | 'Antrag' | 'Mitteilung';

export interface ChecklistItem {
  id: string;
  label: string;
  germanTerm: string;
  linkedDocId?: string;
  linkedDocName?: string;
}

export interface BehoerdenAnalysis {
  institution: BehoerdeInfo | null;
  letterKind: LetterKind;
  refNumber: string | null;
  deadlines: DetectedDeadline[];
  checklist: ChecklistItem[];
  steps: string[];
  disclaimer: string;
}

const CHECKLIST_RULES: { id: string; label: string; germanTerm: string; pattern: RegExp }[] = [
  { id: 'pass', label: 'Pasoš (kopija)', germanTerm: 'Reisepass', pattern: /reisepass|passkopie|\bpass\b|pasoš/i },
  { id: 'idcard', label: 'Lična karta', germanTerm: 'Personalausweis', pattern: /personalausweis|ausweis|lična karta/i },
  { id: 'aufenthalt', label: 'Boravišna dozvola (Aufenthaltstitel)', germanTerm: 'Aufenthaltstitel', pattern: /aufenthaltstitel|aufenthaltserlaubnis|fiktionsbescheinigung/i },
  { id: 'lohn', label: 'Platne liste (Lohnabrechnungen)', germanTerm: 'Lohnabrechnungen', pattern: /lohnabrechnung|gehaltsabrechnung|entgeltabrechnung|verdienstbescheinigung|einkommensnachweis|platn[ae]\s+list/i },
  { id: 'kk', label: 'Potvrda zdravstvenog (Krankenkasse)', germanTerm: 'Krankenkassenbescheinigung', pattern: /krankenkassenbescheinigung|mitgliedsbescheinigung|versicherungsnachweis/i },
  { id: 'miete', label: 'Ugovor o stanu (Mietvertrag)', germanTerm: 'Mietvertrag', pattern: /mietvertrag|mietbescheinigung|wohnungsgeberbestätigung|nebenkosten/i },
  { id: 'melde', label: 'Prijava prebivališta (Meldebescheinigung)', germanTerm: 'Meldebescheinigung', pattern: /meldebescheinigung|anmeldebestätigung|erweiterte meldebescheinigung/i },
  { id: 'konto', label: 'Bankovni izvodi (Kontoauszüge)', germanTerm: 'Kontoauszüge', pattern: /kontoausz[üu]g|bankovni izvod/i },
  { id: 'steuerid', label: 'Poreski broj (Steuer-ID)', germanTerm: 'Steuer-ID', pattern: /steuer-?id|identifikationsnummer|steuernummer/i },
  { id: 'arbeit', label: 'Ugovor o radu / Potvrda poslodavca', germanTerm: 'Arbeitsvertrag / Arbeitgeberbescheinigung', pattern: /arbeitsvertrag|arbeitgeberbescheinigung|arbeitsbescheinigung|ausbildungsvertrag/i },
  { id: 'schule', label: 'Potvrda o školovanju / Ausbildungu', germanTerm: 'Schul- / Ausbildungsbescheinigung', pattern: /schulbescheinigung|ausbildungsbescheinigung|immatrikulationsbescheinigung/i },
  { id: 'urkunde', label: 'Izvod iz matične knjige / Presuda', germanTerm: 'Geburts- / Heiratsurkunde / Urteil', pattern: /geburtsurkunde|heiratsurkunde|scheidungsurteil|familienbuch/i },
];

export const NON_LEGAL_DISCLAIMER =
  'Napomena: informativno objašnjenje, nije pravni savjet — provjerite tačan rok i zahtjeve na originalnom dokumentu.';

export function detectInstitution(text: string): BehoerdeInfo | null {
  for (const inst of BEHOERDEN_INSTITUTIONS) {
    if (inst.pattern.test(text)) return inst;
  }
  return null;
}

export function detectLetterKind(text: string): LetterKind {
  if (/mahnung|zahlungsaufforderung|mahnbescheid|säumniszuschlag/i.test(text)) return 'Mahnung';
  if (/nachforderung|nachzahlung|bitte reichen sie.*nach|fehlende unterlagen|mitwirkungspflicht/i.test(text)) return 'Nachforderung';
  if (/einladung|termin am|persönliche vorsprache|erscheinen sie/i.test(text)) return 'Einladung';
  if (/bescheid|festsetzung|bewilligung|ablehnung/i.test(text)) return 'Bescheid';
  if (/antrag|formular|beantragen/i.test(text)) return 'Antrag';
  return 'Mitteilung';
}

export function extractReferenceNumber(text: string): string | null {
  const m = text.match(
    /(?:aktenzeichen|geschäftszeichen|steuernummer|kundennummer|bg-nummer|kindergeldnummer|beitragsnummer|versicherungsnummer|kassenzeichen|vertragskonto|az\.?)\s*[:#]?\s*([A-Z0-9][A-Z0-9\-/. ]{3,28})/i,
  );
  return m ? m[1].trim().replace(/\s{2,}/g, ' ') : null;
}

export function extractMissingDocsChecklist(text: string): ChecklistItem[] {
  const out: ChecklistItem[] = [];
  for (const rule of CHECKLIST_RULES) {
    if (rule.pattern.test(text)) {
      out.push({ id: rule.id, label: rule.label, germanTerm: rule.germanTerm });
    }
  }
  return out;
}

export function analyzeBehoerdenLetter(title: string, text: string): BehoerdenAnalysis {
  const combined = title + '\n' + text;
  const institution = detectInstitution(combined);
  const letterKind = detectLetterKind(combined);
  const refNumber = extractReferenceNumber(combined);
  const deadlines = extractDeadlines(combined);
  const checklist = extractMissingDocsChecklist(combined);

  const steps: string[] = [];
  if (deadlines.length > 0) {
    steps.push(`Glavni rok: ${deadlines[0].dateISO} (${deadlines[0].label}) — odmah dodaj podsjetnik u kalendar.`);
  }
  if (checklist.length > 0) {
    steps.push(`Institucija pominje ${checklist.length} prilog(a) — označi ih u kontrolnoj listi ispod i poveži sa fajlovima.`);
  }
  if (institution) {
    steps.push(...institution.defaultSteps);
  } else {
    steps.push(
      'Provjeri pošiljaoca, broj predmeta (Aktenzeichen) i tačan rok odgovora.',
      'Ako traže dodatne dokumente, pošalji ih u jednom urednom PDF paketu (Anlagenverzeichnis).',
    );
  }

  return {
    institution,
    letterKind,
    refNumber,
    deadlines,
    checklist,
    steps,
    disclaimer: NON_LEGAL_DISCLAIMER,
  };
}

export function generateFormalGermanReply(
  analysis: BehoerdenAnalysis,
  profile: FormsProfile,
): { german: string; serbianSummary: string } {
  const senderName = profile.fullName || '[Ime i prezime]';
  const senderAddr = [profile.street, profile.city].filter(Boolean).join(', ') || '[Ulica i broj, poštanski broj i grad]';
  const senderContact = [profile.phone, profile.email].filter(Boolean).join(' · ');
  const instName = analysis.institution?.name || '[Naziv institucije / Behörde]';
  const refLine = analysis.refNumber ? `Ihr Zeichen / Aktenzeichen: ${analysis.refNumber}` : 'Ihr Zeichen / Aktenzeichen: [Unesite broj predmeta]';
  const today = new Date().toLocaleDateString('de-DE');

  const attachmentsList = analysis.checklist.length
    ? analysis.checklist.map((c, i) => `${i + 1}. ${c.germanTerm}`).join('\n')
    : '1. [Naziv priloga / Kopie]';

  const bodyGerman =
    analysis.letterKind === 'Nachforderung' || analysis.checklist.length > 0
      ? `vielen Dank für Ihr Schreiben. Bezugnehmend auf Ihr oben genanntes Zeichen übersende ich Ihnen fristgerecht die angeforderten Unterlagen als Anlage:\n\n${attachmentsList}\n\nBitte bestätigen Sie mir kurz den Eingang der Unterlagen. Für Rückfragen stehe ich Ihnen gerne zur Verfügung.`
      : analysis.letterKind === 'Einladung'
        ? 'vielen Dank für Ihre Einladung. Hiermit bestätige ich den genannten Termin und bringe die erforderlichen Unterlagen mit. Sollten vorab noch Dokumente benötigt werden, bitte ich um eine kurze Mitteilung.'
        : 'vielen Dank für Ihr Schreiben. Hiermit nehme ich fristgerecht Bezug auf Ihr oben genanntes Zeichen und bitte um weitere Bearbeitung bzw. kurze Rückmeldung. Für eventuelle Rückfragen stehe ich Ihnen jederzeit gerne zur Verfügung.';

  const german = [
    senderName,
    senderAddr,
    senderContact,
    '',
    instName,
    '',
    `Datum: ${today}`,
    refLine,
    '',
    `Betreff: Rückmeldung zu Ihrem Schreiben (${analysis.letterKind})`,
    '',
    'Sehr geehrte Damen und Herren,',
    '',
    bodyGerman,
    '',
    'Mit freundlichen Grüßen',
    '',
    senderName,
  ].filter((l, idx, arr) => !(l === '' && arr[idx - 1] === '')).join('\n');

  const serbianSummary =
    `Formalni njemački odgovor za ${instName} (${analysis.letterKind}). `
    + (analysis.refNumber ? `Ubačen broj predmeta: ${analysis.refNumber}. ` : 'Dodaj broj predmeta (Aktenzeichen) prije slanja. ')
    + (analysis.checklist.length ? `Navedeno ${analysis.checklist.length} priloga za slanje.` : 'Možeš dopisati tačne priloge po potrebi.');

  return { german, serbianSummary };
}

/** Transliterate Serbian/non-WinAnsi chars so StandardFonts.Helvetica never throws. */
export function toWinAnsi(str: string): string {
  return str
    .replace(/č/g, 'c').replace(/Č/g, 'C')
    .replace(/ć/g, 'c').replace(/Ć/g, 'C')
    .replace(/đ/g, 'dj').replace(/Đ/g, 'Dj')
    .replace(/š/g, 's').replace(/Š/g, 'S')
    .replace(/ž/g, 'z').replace(/Ž/g, 'Z')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, ' ');
}

export interface PacketAttachment {
  label: string;
  bytes: Uint8Array;
  type: 'pdf' | 'image' | 'text';
}

export interface PacketResult {
  bytes: Uint8Array;
  pageCount: number;
  indexEntries: { label: string; startPage: number; pages: number }[];
}

/**
 * Builds a single clean PDF submission packet with a generated Anlagenverzeichnis cover/index page
 * followed by all attached PDFs, images, or text documents.
 */
export async function buildSubmissionPacketPdf(opts: {
  title: string;
  institution: string;
  refNumber?: string;
  senderName?: string;
  items: PacketAttachment[];
}): Promise<PacketResult> {
  const outDoc = await PDFDocument.create();
  const font = await outDoc.embedFont(StandardFonts.Helvetica);
  const bold = await outDoc.embedFont(StandardFonts.HelveticaBold);

  // Reserve page 1 for Anlagenverzeichnis (we fill page numbers after appending attachments)
  const cover = outDoc.addPage([595.28, 841.89]);
  const indexEntries: { label: string; startPage: number; pages: number }[] = [];

  for (const item of opts.items) {
    const startPage = outDoc.getPageCount() + 1;
    let added = 0;

    if (item.type === 'pdf') {
      const src = await PDFDocument.load(item.bytes, { ignoreEncryption: true });
      const copied = await outDoc.copyPages(src, src.getPageIndices());
      for (const p of copied) { outDoc.addPage(p); added++; }
    } else if (item.type === 'image') {
      const p = outDoc.addPage([595.28, 841.89]);
      const isPng = item.bytes[0] === 0x89 && item.bytes[1] === 0x50;
      const img = isPng ? await outDoc.embedPng(item.bytes) : await outDoc.embedJpg(item.bytes);
      const maxW = 515, maxH = 740;
      const scale = Math.min(maxW / img.width, maxH / img.height, 1);
      const w = img.width * scale, hImg = img.height * scale;
      p.drawImage(img, { x: (595.28 - w) / 2, y: (841.89 - hImg) / 2, width: w, height: hImg });
      added = 1;
    } else {
      const txt = toWinAnsi(new TextDecoder().decode(item.bytes));
      const p = outDoc.addPage([595.28, 841.89]);
      const lines = txt.split(/\r?\n/);
      let y = 790;
      p.drawText(toWinAnsi(item.label), { x: 48, y, size: 13, font: bold, color: rgb(0.1, 0.1, 0.1) });
      y -= 24;
      for (const line of lines) {
        if (y < 54) break;
        p.drawText(line.slice(0, 92), { x: 48, y, size: 10.5, font, color: rgb(0.15, 0.15, 0.15) });
        y -= 15;
      }
      added = 1;
    }

    indexEntries.push({ label: item.label, startPage, pages: added });
  }

  // Draw Anlagenverzeichnis cover page
  let y = 780;
  cover.drawText('ANLAGENVERZEICHNIS / SADRZAJ PAKETA', { x: 48, y, size: 16, font: bold, color: rgb(0.08, 0.16, 0.36) });
  y -= 24;
  cover.drawText(toWinAnsi(opts.title), { x: 48, y, size: 12.5, font: bold, color: rgb(0.12, 0.12, 0.12) });
  y -= 20;
  cover.drawText(toWinAnsi('Institucija / Behörde: ' + opts.institution), { x: 48, y, size: 10.5, font, color: rgb(0.25, 0.25, 0.25) });
  y -= 16;
  if (opts.refNumber) {
    cover.drawText(toWinAnsi('Aktenzeichen / Broj predmeta: ' + opts.refNumber), { x: 48, y, size: 10.5, font, color: rgb(0.25, 0.25, 0.25) });
    y -= 16;
  }
  if (opts.senderName) {
    cover.drawText(toWinAnsi('Absender / Posiljalac: ' + opts.senderName), { x: 48, y, size: 10.5, font, color: rgb(0.25, 0.25, 0.25) });
    y -= 16;
  }
  cover.drawText('Datum: ' + new Date().toLocaleDateString('de-DE'), { x: 48, y, size: 10.5, font, color: rgb(0.25, 0.25, 0.25) });
  y -= 26;

  cover.drawLine({ start: { x: 48, y }, end: { x: 547, y }, thickness: 1, color: rgb(0.75, 0.78, 0.84) });
  y -= 20;

  cover.drawText('Nr.   Anlage / Dokument', { x: 48, y, size: 10.5, font: bold, color: rgb(0.1, 0.1, 0.1) });
  cover.drawText('Seite / Str.', { x: 470, y, size: 10.5, font: bold, color: rgb(0.1, 0.1, 0.1) });
  y -= 18;

  indexEntries.forEach((entry, idx) => {
    if (y < 70) return;
    const endPage = entry.startPage + entry.pages - 1;
    const pageRange = entry.pages > 1 ? `${entry.startPage}-${endPage}` : String(entry.startPage);
    cover.drawText(toWinAnsi(`${idx + 1}.    ${entry.label.slice(0, 62)}`), { x: 48, y, size: 10.5, font, color: rgb(0.15, 0.15, 0.15) });
    cover.drawText(pageRange, { x: 476, y, size: 10.5, font, color: rgb(0.15, 0.15, 0.15) });
    y -= 18;
  });

  cover.drawText(`Ukupno stranica u paketu: ${outDoc.getPageCount()} (ukljucujuci Anlagenverzeichnis)`, {
    x: 48, y: 48, size: 9.5, font, color: rgb(0.4, 0.4, 0.4),
  });

  const bytes = await outDoc.save();
  return { bytes: new Uint8Array(bytes), pageCount: outDoc.getPageCount(), indexEntries };
}

export async function openBehoerdenModal(opts: {
  docId?: string;
  docName: string;
  text: string;
  onCreateReplyDoc?: (title: string, html: string) => void;
  onOpenAiPlain?: (prompt: string) => void;
}) {
  const analysis = analyzeBehoerdenLetter(opts.docName, opts.text);
  const localDocs = await listRecent();
  const profile = loadFormsProfile();

  const checklist: ChecklistItem[] = analysis.checklist.length
    ? analysis.checklist.map(c => ({ ...c }))
    : [
        { id: 'main', label: 'Glavno pismo / Zahtjev', germanTerm: 'Anschreiben / Antrag' },
        { id: 'id', label: 'Pasoš / Lična karta', germanTerm: 'Reisepass / Ausweis' },
      ];

  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'behoerden-modal' });

  // 1. Institution & Kind header
  const inst = analysis.institution;
  const headerCard = h('div', { class: 'v6-card' },
    h('div', { class: 'v6-card-head' },
      h('strong', {}, (inst ? `${inst.icon} ${inst.name}` : '🏛️ Njemački zvanični dopis') + ` · ${analysis.letterKind}`),
      analysis.refNumber ? h('span', { class: 'v6-pill' }, 'Az: ' + analysis.refNumber) : null,
    ),
    h('p', { class: 'muted', style: { margin: '4px 0' } }, inst ? inst.summary : 'Prepoznato pismo institucije. Izaberi ili provjeri korake ispod.'),
    h('div', { class: 'v6-alert info' }, 'ℹ️ ' + analysis.disclaimer),
  );

  // 2. Steps + Plain-language AI button
  const stepsCard = h('div', { class: 'v6-card' },
    h('strong', {}, '2. Šta institucija traži i šta uraditi'),
    h('ul', { class: 'v6-ul' }, ...analysis.steps.map(st => h('li', {}, st))),
    opts.onOpenAiPlain ? h('button', {
      class: 'btn',
      'data-testid': 'behoerden-ai-plain-btn',
      onclick: () => {
        const prompt = 'Objasni mi ovo njemačko pismo kao običnom čovjeku na srpskom jeziku (ijekavica): 1) Šta je ovo pismo, 2) Šta tačno traže, 3) Koji je rok, 4) Koje priloge treba poslati, 5) Šta da uradim korak po korak.';
        m.close();
        opts.onOpenAiPlain!(prompt);
      },
    }, '✨ Objasni mi kao običnom čovjeku (AI)') : null,
  );

  // 3. Deadlines
  const dlCard = h('div', { class: 'v6-card' },
    h('strong', {}, '3. Rokovi (Fristen)'),
    ...(analysis.deadlines.length
      ? analysis.deadlines.map(dl => h('div', { class: 'v6-subrow' },
          h('span', {}, `📅 ${dl.dateISO} — ${dl.label}`),
          h('button', {
            class: 'btn primary',
            onclick: () => exportIcsEvent({ title: `Rok (${inst?.name || 'Behörde'}): ${opts.docName}`, dateISO: dl.dateISO, description: dl.context, docName: opts.docName }),
          }, '📅 U kalendar (.ics)'),
        ))
      : [h('p', { class: 'muted', style: { margin: '4px 0' } }, 'Nije automatski pronađen jasan rok u tekstu — provjeri datum ručno na pismu.')]),
  );

  // 4. Missing Docs Checklist linked to local archive
  const progressEl = h('span', { class: 'v6-pill', 'data-testid': 'behoerden-checklist-progress' }, '');
  const listEl = h('div', { class: 'v6-list' });

  const renderChecklist = () => {
    const done = checklist.filter(c => Boolean(c.linkedDocId)).length;
    progressEl.textContent = `${done} od ${checklist.length} dodano`;
    listEl.replaceChildren(...checklist.map(item => {
      const sel = h('select', {
        class: 'tts-select',
        'data-testid': 'checklist-select-' + item.id,
        onchange: () => {
          const doc = localDocs.find(d => d.id === sel.value);
          item.linkedDocId = doc?.id;
          item.linkedDocName = doc?.name;
          renderChecklist();
        },
      },
        h('option', { value: '' }, '— Nedostaje (izaberi dokument) —'),
        ...localDocs.map(d => h('option', { value: d.id, selected: item.linkedDocId === d.id }, d.name)),
      ) as HTMLSelectElement;

      return h('div', { class: 'v6-subrow', 'data-testid': 'checklist-row' },
        h('span', {}, (item.linkedDocId ? '✅ ' : '⬜ ') + item.label),
        sel,
      );
    }));
  };
  renderChecklist();

  const buildPacketBtn = h('button', {
    class: 'btn primary',
    'data-testid': 'behoerden-build-packet-btn',
    onclick: async () => {
      const linked = checklist.filter(c => c.linkedDocId);
      if (!linked.length) {
        toast('Poveži bar jedan dokument iz kontrolne liste da napraviš PDF paket.', 2800);
        return;
      }
      const attachments: PacketAttachment[] = [];
      let combinedText = '';
      for (const item of linked) {
        const data = await getData<any>(item.linkedDocId!);
        if (!data) continue;
        if (data.srcs?.[0] instanceof Uint8Array) {
          attachments.push({ label: `${item.label} (${item.linkedDocName || ''})`, bytes: data.srcs[0], type: 'pdf' });
        } else if (typeof data.html === 'string') {
          const plain = data.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          combinedText += plain + '\n';
          attachments.push({ label: `${item.label} (${item.linkedDocName || ''})`, bytes: new TextEncoder().encode(plain || item.label), type: 'text' });
        } else {
          attachments.push({ label: item.label, bytes: new TextEncoder().encode(item.linkedDocName || item.label), type: 'text' });
        }
      }
      if (!attachments.length) { toast('Izabrani fajlovi nemaju sadržaj za spajanje.', 2500); return; }

      const runExport = async () => {
        const pkt = await buildSubmissionPacketPdf({
          title: `Antrag / Paket: ${opts.docName}`,
          institution: inst?.name || 'Behörde',
          refNumber: analysis.refNumber || undefined,
          senderName: profile.fullName || undefined,
          items: attachments,
        });
        const safeInst = (inst?.id || 'behoerde').replace(/[^a-z0-9]/gi, '_');
        const filename = `Paket_${safeInst}_${new Date().getFullYear()}.pdf`;
        download(new Blob([pkt.bytes as BlobPart], { type: 'application/pdf' }), filename);
        toast(`PDF paket napravljen (${pkt.pageCount} str. sa Anlagenverzeichnisom) ✓`, 3200);
      };
      confirmShareWithPiiCheck(combinedText || opts.text, {
        onContinue: () => { void runExport(); },
      });
    },
  }, '📦 Napravi PDF paket (Anlagenverzeichnis)');

  const checklistCard = h('div', { class: 'v6-card' },
    h('div', { class: 'v6-card-head' },
      h('strong', {}, '4. Kontrolna lista priloga'),
      progressEl,
    ),
    listEl,
    h('div', { class: 'v6-card-actions' }, buildPacketBtn),
  );

  // 5. Formal German Reply
  const reply = generateFormalGermanReply(analysis, profile);
  const replyArea = h('textarea', {
    class: 'v6-textarea',
    rows: 8,
    'data-testid': 'behoerden-reply-text',
  }, reply.german) as HTMLTextAreaElement;

  const replyCard = h('div', { class: 'v6-card' },
    h('strong', {}, '5. Formalni odgovor (DE + SR sažetak)'),
    h('small', { class: 'muted' }, reply.serbianSummary),
    replyArea,
    h('div', { class: 'v6-card-actions' },
      h('button', {
        class: 'btn',
        onclick: async () => {
          try { await navigator.clipboard.writeText(replyArea.value); toast('Odgovor kopiran ✓'); } catch { toast('Kopiraj ručno iz polja iznad.'); }
        },
      }, '📋 Kopiraj DE odgovor'),
      opts.onCreateReplyDoc ? h('button', {
        class: 'btn primary',
        'data-testid': 'behoerden-open-word-btn',
        onclick: () => {
          const html = replyArea.value.split('\n').map(l => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;') || '<br>'}</p>`).join('');
          m.close();
          opts.onCreateReplyDoc!(`Odgovor_${inst?.name || 'Behoerde'}`, html);
        },
      }, '📝 Otvori u Wordu') : null,
    ),
  );

  wrap.append(headerCard, stepsCard, dlCard, checklistCard, replyCard);
  const m = modal('🏛️ Behörden-Assistent 2.0', wrap, { wide: true });
}
