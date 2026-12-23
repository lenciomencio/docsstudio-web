// Behörden-Assistent 2.0: 12 German institutions, plain-language breakdown, missing-docs checklist,
// formal German reply generator, and PDF submission packet builder with Anlagenverzeichnis (100% offline).
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { copyTextToClipboard } from '../android';
import { h, modal, toast } from '../ui';
import { listRecent, getData } from '../store';
import { extractDeadlines, exportIcsEvent, type DetectedDeadline } from './deadlines';
import { applyBgb193Rollover, addMonthsISO, formatIsoDE, getSelectedBundesland, type BundeslandCode } from './holidays';
import { t7 } from '../i18n7';
import { loadFormsProfile, type FormsProfile } from '../core/forms';
import { confirmShareWithPiiCheck } from './piiCheck';
import { download } from '../share';
import { letterPanel } from './letterUi';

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

export interface RechtsbehelfInfo {
  detected: boolean;
  kind: 'Widerspruch' | 'Einspruch' | 'Anhörung';
  baseDateISO: string;
  rawDeadlineISO: string;
  effectiveDeadlineISO: string;
  rolledOver: boolean;
  reasons: string[];
  land: BundeslandCode;
}

export type BehoerdenTemplateId =
  | 'widerspruch'
  | 'fristverlaengerung'
  | 'einspruch_finanzamt'
  | 'nachreichung'
  | 'ratenzahlung'
  | 'terminverschiebung'
  | 'adressaenderung';

export const BEHOERDEN_TEMPLATES: readonly { id: BehoerdenTemplateId; titleDE: string }[] = [
  { id: 'widerspruch', titleDE: 'Widerspruch gegen Bescheid' },
  { id: 'fristverlaengerung', titleDE: 'Antrag auf Fristverlängerung' },
  { id: 'einspruch_finanzamt', titleDE: 'Einspruch beim Finanzamt' },
  { id: 'nachreichung', titleDE: 'Nachreichung von Unterlagen' },
  { id: 'ratenzahlung', titleDE: 'Antrag auf Ratenzahlung / Stundung' },
  { id: 'terminverschiebung', titleDE: 'Bitte um Terminverschiebung' },
  { id: 'adressaenderung', titleDE: 'Mitteilung einer Adressänderung' },
];

export interface BehoerdenAnalysis {
  institution: BehoerdeInfo | null;
  letterKind: LetterKind;
  refNumber: string | null;
  deadlines: DetectedDeadline[];
  checklist: ChecklistItem[];
  steps: string[];
  disclaimer: string;
  /** v7.0: Automatic Rechtsbehelf / Widerspruch / Einspruch detection with 1-month § 193 BGB deadline */
  rechtsbehelf: RechtsbehelfInfo | null;
}

const CHECKLIST_RULES: { id: string; label: string; germanTerm: string; pattern: RegExp }[] = [
  { id: 'pass', label: 'Pasoš (kopija)', germanTerm: 'Reisepass', pattern: /reisepass|passkopie|\bpass\b|pasoš/i },
  { id: 'idcard', label: 'Lična karta', germanTerm: 'Personalausweis', pattern: /personalausweis|ausweis|lična karta/i },
  { id: 'aufenthalt', label: 'Boravišna dozvola (Aufenthaltstitel)', germanTerm: 'Aufenthaltstitel', pattern: /aufenthaltstitel|aufenthaltserlaubnis|fiktionsbescheinigung/i },
  { id: 'lohn', label: 'Platne liste (Lohnabrechnungen)', germanTerm: 'Lohnabrechnungen', pattern: /lohnabrechnung|gehaltsabrechnung|entgeltabrechnung|verdienstbescheinigung|einkommensnachweis|platn[ae]\s+list/i },
  { id: 'lstb', label: 'Godišnja poreska potvrda poslodavca (Lohnsteuerbescheinigung)', germanTerm: 'Lohnsteuerbescheinigung', pattern: /lohnsteuerbescheinigung/i },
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

export function detectRechtsbehelf(
  text: string,
  land: BundeslandCode = getSelectedBundesland(),
  now = new Date(),
): RechtsbehelfInfo | null {
  const hasKeyword = /(widerspruch|einspruch|rechtsbehelfsbelehrung|anhörung|bescheid)/i.test(text);
  if (!hasKeyword) return null;

  let kind: 'Widerspruch' | 'Einspruch' | 'Anhörung' = 'Widerspruch';
  if (/einspruch|finanzamt|steuerbescheid/i.test(text)) kind = 'Einspruch';
  else if (/anhörung/i.test(text) && !/widerspruch|rechtsbehelfsbelehrung/i.test(text)) kind = 'Anhörung';

  // Extract receipt/letter date (German DD.MM.YYYY or ISO YYYY-MM-DD), fallback to today
  let baseDateISO = now.toISOString().slice(0, 10);
  const datedMatch =
    /(?:bescheid\s+vom|datum[:\s]+|vom|eingang[:\s]+)\s*(\d{1,2})\.(\d{1,2})\.(20\d{2})/i.exec(text)
    || /\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/.exec(text);
  const isoMatch = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(text);
  if (datedMatch) {
    baseDateISO = `${datedMatch[3]}-${datedMatch[2].padStart(2, '0')}-${datedMatch[1].padStart(2, '0')}`;
  } else if (isoMatch) {
    baseDateISO = isoMatch[0];
  }

  const rawDeadlineISO = addMonthsISO(baseDateISO, 1);
  const bgb = applyBgb193Rollover(rawDeadlineISO, land);
  return {
    detected: true,
    kind,
    baseDateISO,
    rawDeadlineISO,
    effectiveDeadlineISO: bgb.effectiveISO,
    rolledOver: bgb.rolledOver,
    reasons: bgb.reasons,
    land,
  };
}

export function renderBehoerdenTemplate(
  templateId: BehoerdenTemplateId,
  analysis: BehoerdenAnalysis,
  profile: FormsProfile,
): string {
  const senderName = profile.fullName || '[Vor- und Nachname]';
  const senderAddr = [profile.street, profile.city].filter(Boolean).join(', ') || '[Straße Nr., PLZ Ort]';
  const senderContact = [profile.phone, profile.email].filter(Boolean).join(' · ');
  const instName = analysis.institution?.name || '[Name der Behörde]';
  const refLine = analysis.refNumber
    ? `Ihr Zeichen / Aktenzeichen: ${analysis.refNumber}`
    : 'Ihr Zeichen / Aktenzeichen: [Aktenzeichen eintragen]';
  const today = new Date().toLocaleDateString('de-DE');

  const header = [
    senderName,
    senderAddr,
    senderContact || null,
    '',
    instName,
    '',
    `Datum: ${today}`,
    refLine,
    '',
  ].filter((x): x is string => x !== null).join('\n');

  const bodies: Record<BehoerdenTemplateId, { subject: string; body: string }> = {
    widerspruch: {
      subject: 'Betreff: Fristwahrender Widerspruch gegen Ihren Bescheid',
      body: [
        'Sehr geehrte Damen und Herren,',
        '',
        'hiermit lege ich fristwahrend Widerspruch gegen Ihren oben genannten Bescheid ein.',
        'Die ausführliche Begründung sowie eventuelle weitere Nachweise werde ich zeitnah nachreichen. Gleichzeitig beantrage ich Akteneinsicht gemäß § 25 SGB X / § 29 VwVfG.',
        '',
        'Bitte bestätigen Sie mir den fristgerechten Eingang dieses Widerspruchs schriftlich.',
      ].join('\n'),
    },
    fristverlaengerung: {
      subject: 'Betreff: Antrag auf Fristverlängerung',
      body: [
        'Sehr geehrte Damen und Herren,',
        '',
        'bezugnehmend auf Ihr Schreiben bitte ich höflich um eine Verlängerung der gesetzten Frist um 14 Tage, da mir einzelne angeforderte Unterlagen noch nicht vollständig vorliegen.',
        'Sobald alle Nachweise eingetroffen sind, reiche ich diese umgehend bei Ihnen ein.',
        '',
        'Über eine kurze schriftliche Bestätigung der Fristverlängerung wäre ich Ihnen sehr dankbar.',
      ].join('\n'),
    },
    einspruch_finanzamt: {
      subject: 'Betreff: Einspruch gegen den Steuerbescheid (§ 347 AO)',
      body: [
        'Sehr geehrte Damen und Herren,',
        '',
        'hiermit lege ich gegen den oben genannten Steuerbescheid fristgerecht Einspruch gemäß § 347 AO ein.',
        'Begründung: [z. B. Nicht berücksichtigte Werbungskosten / Sonderausgaben / Steuerklasse]. Die entsprechenden Belege sind diesem Schreiben beigefügt bzw. werden kurzfristig nachgereicht.',
        '',
        'Ich bitte um Überprüfung und Änderung des Bescheids sowie um eine schriftliche Eingangsbestätigung.',
      ].join('\n'),
    },
    nachreichung: {
      subject: 'Betreff: Nachreichung der angeforderten Unterlagen',
      body: [
        'Sehr geehrte Damen und Herren,',
        '',
        'bezugnehmend auf Ihr Schreiben übersende ich Ihnen anbei die angeforderten Unterlagen zur weiteren Bearbeitung meines Anliegens.',
        '',
        'Für Rückfragen stehe ich Ihnen gerne zur Verfügung und bitte um eine kurze Eingangsbestätigung.',
      ].join('\n'),
    },
    ratenzahlung: {
      subject: 'Betreff: Antrag auf Ratenzahlung / Stundung',
      body: [
        'Sehr geehrte Damen und Herren,',
        '',
        'aus meiner derzeitigen finanziellen Situation heraus ist es mir leider nicht möglich, den geforderten Gesamtbetrag in einer Summe zu begleichen.',
        'Ich bitte Sie daher höflich um Gewährung einer Ratenzahlung in monatlichen Raten von [Betrag, z. B. 50,00 EUR] ab dem [Datum].',
        '',
        'Über eine wohlwollende Prüfung und schriftliche Bestätigung meines Antrags danke ich Ihnen im Voraus.',
      ].join('\n'),
    },
    terminverschiebung: {
      subject: 'Betreff: Bitte um Terminverschiebung',
      body: [
        'Sehr geehrte Damen und Herren,',
        '',
        'leider bin ich aus wichtigen beruflichen / persönlichen Gründen verhindert, den für den [Datum, Uhrzeit] angesetzten Termin wahrzunehmen.',
        'Ich bitte Sie daher höflich um einen neuen Terminvorschlag (bevorzugt am [Wochentag / Uhrzeit]).',
        '',
        'Vielen Dank für Ihr Verständnis.',
      ].join('\n'),
    },
    adressaenderung: {
      subject: 'Betreff: Mitteilung meiner neuen Anschrift',
      body: [
        'Sehr geehrte Damen und Herren,',
        '',
        'hiermit teile ich Ihnen mit, dass sich meine Wohnanschrift ab dem [Datum] geändert hat.',
        'Meine neue Anschrift lautet: ' + senderAddr + '.',
        '',
        'Ich bitte Sie, diese Änderung in Ihren Unterlagen zu vermerken und künftige Schreiben an die neue Adresse zu senden.',
      ].join('\n'),
    },
  };

  const b = bodies[templateId];
  return [
    header,
    b.subject,
    '',
    b.body,
    '',
    'Mit freundlichen Grüßen',
    senderName,
  ].join('\n');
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

  const rechtsbehelf = detectRechtsbehelf(combined);
  return {
    institution,
    letterKind,
    refNumber,
    deadlines,
    checklist,
    steps,
    disclaimer: t7('notLegalAdvice'),
    rechtsbehelf,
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
  if (opts.text.trim()) wrap.append(h('div', { class: 'v6-card' }, letterPanel({ id: opts.docId, name: opts.docName, text: opts.text })));

  // 1. Institution & Kind header
  const inst = analysis.institution;
  const rb = analysis.rechtsbehelf;
  const headerCard = h('div', { class: 'v6-card' },
    h('div', { class: 'v6-card-head' },
      h('strong', {}, (inst ? `${inst.icon} ${inst.name}` : '🏛️ ' + t7('behInstitution')) + ` · ${analysis.letterKind}`),
      analysis.refNumber ? h('span', { class: 'v6-pill' }, 'Az: ' + analysis.refNumber) : null,
    ),
    h('div', { class: 'v6-alert info' }, 'ℹ️ ' + t7('notLegalAdvice')),
    rb ? h('div', { class: 'v6-alert warn', 'data-testid': 'behoerden-rechtsbehelf-warn' },
      h('div', {}, h('strong', {}, t7('behRechtsbehelfWarn'))),
      h('div', { style: { fontSize: '12px', marginTop: '4px' } },
        `${t7('behObjectionDeadline')} (${rb.kind}): ` +
        (rb.rolledOver
          ? `${formatIsoDE(rb.rawDeadlineISO)} → ${formatIsoDE(rb.effectiveDeadlineISO)} (§ 193 BGB, ${rb.land})`
          : formatIsoDE(rb.effectiveDeadlineISO)),
      ),
      h('button', {
        class: 'btn primary',
        style: { marginTop: '6px' },
        'data-testid': 'behoerden-objection-ics',
        onclick: () => exportIcsEvent({
          title: `${rb.kind}: ${inst?.name || opts.docName}`,
          dateISO: rb.effectiveDeadlineISO,
          description: `1-month legal deadline (${rb.kind})`,
          docName: opts.docName,
        }),
      }, t7('behAddObjectionIcs')),
    ) : null,
  );

  // 2. Deadlines
  const dlCard = h('div', { class: 'v6-card' },
    h('strong', {}, '⏰ ' + t7('inboxUpcomingTitle')),
    ...(analysis.deadlines.length
      ? analysis.deadlines.map(dl => {
          const bgb = applyBgb193Rollover(dl.dateISO);
          const lbl = bgb.rolledOver
            ? `${formatIsoDE(bgb.originalISO)} → ${formatIsoDE(bgb.effectiveISO)} (§ 193 BGB)`
            : formatIsoDE(dl.dateISO);
          return h('div', { class: 'v6-subrow' },
            h('span', {}, `📅 ${lbl} — ${dl.label}`),
            h('button', {
              class: 'btn primary',
              onclick: () => exportIcsEvent({ title: `${inst?.name || 'Behörde'}: ${opts.docName}`, dateISO: bgb.effectiveISO, description: dl.context, docName: opts.docName }),
            }, t7('inboxAddCal')),
          );
        })
      : [h('p', { class: 'muted', style: { margin: '4px 0' } }, t7('inboxNoUpcoming'))]),
  );

  // 3. Missing Docs Checklist linked to local archive
  const progressEl = h('span', { class: 'v6-pill', 'data-testid': 'behoerden-checklist-progress' }, '');
  const listEl = h('div', { class: 'v6-list' });

  const renderChecklist = () => {
    const done = checklist.filter(c => Boolean(c.linkedDocId)).length;
    progressEl.textContent = `${done} / ${checklist.length}`;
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
        h('option', { value: '' }, '— ' + item.germanTerm + ' —'),
        ...localDocs.map(d => h('option', { value: d.id, selected: d.id === item.linkedDocId }, d.name)),
      ) as HTMLSelectElement;

      return h('div', { class: 'v6-subrow' },
        h('span', {}, (item.linkedDocId ? '✅ ' : '⬜ ') + item.germanTerm),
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
      if (!linked.length) { toast(t7('behChecklistEmpty'), 2400); return; }
      const attachments: PacketAttachment[] = [];
      let combinedText = '';
      for (const item of linked) {
        const data = await getData<any>(item.linkedDocId!);
        if (!data) continue;
        if (data.srcs?.[0] instanceof Uint8Array) {
          attachments.push({ label: `${item.germanTerm} (${item.linkedDocName || ''})`, bytes: data.srcs[0], type: 'pdf' });
        } else if (typeof data.html === 'string') {
          const plain = data.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          combinedText += plain + '\n';
          attachments.push({ label: `${item.germanTerm} (${item.linkedDocName || ''})`, bytes: new TextEncoder().encode(plain || item.germanTerm), type: 'text' });
        } else {
          attachments.push({ label: item.germanTerm, bytes: new TextEncoder().encode(item.linkedDocName || item.germanTerm), type: 'text' });
        }
      }
      if (!attachments.length) return;
      const runExport = async () => {
        const pkt = await buildSubmissionPacketPdf({
          title: `Antrag / Paket: ${opts.docName}`,
          institution: inst?.name || 'Behörde',
          refNumber: analysis.refNumber || undefined,
          senderName: profile.fullName || undefined,
          items: attachments,
        });
        const safeInst = (inst?.id || 'behoerde').replace(/[^a-z0-9]/gi, '_');
        download(new Blob([pkt.bytes as BlobPart], { type: 'application/pdf' }), `Packet_${safeInst}_${new Date().getFullYear()}.pdf`);
        toast(`PDF ✓ (${pkt.pageCount} p.)`, 2400);
      };
      confirmShareWithPiiCheck(combinedText || opts.text, {
        onContinue: () => { void runExport(); },
      });
    },
  }, t7('behBuildPacket'));

  const checklistCard = h('div', { class: 'v6-card' },
    h('div', { class: 'v6-card-head' },
      h('strong', {}, t7('behChecklistTitle')),
      progressEl,
    ),
    listEl,
    h('div', { class: 'v6-card-actions' }, buildPacketBtn),
  );

  // 4. Formal German Reply + 7 Ready-to-use Templates
  const reply = generateFormalGermanReply(analysis, profile);
  const replyArea = h('textarea', {
    class: 'v6-textarea',
    rows: 8,
    'data-testid': 'behoerden-reply-text',
  }, reply.german) as HTMLTextAreaElement;

  const tplSel = h('select', {
    class: 'input',
    'data-testid': 'behoerden-template-select',
    onchange: () => {
      const id = tplSel.value as BehoerdenTemplateId | '';
      if (!id) return;
      replyArea.value = renderBehoerdenTemplate(id, analysis, profile);
    },
  },
    h('option', { value: '' }, '— ' + t7('behTemplateSelect') + ' —'),
    ...BEHOERDEN_TEMPLATES.map(tp => h('option', { value: tp.id }, t7(('behTpl_' + tp.id) as 'behTpl_widerspruch'))),
  ) as HTMLSelectElement;

  const replyCard = h('div', { class: 'v6-card' },
    h('strong', {}, t7('behTemplatesTitle')),
    tplSel,
    replyArea,
    h('div', { class: 'v6-card-actions' },
      h('button', {
        class: 'btn',
        onclick: async () => {
          if (await copyTextToClipboard(replyArea.value)) toast(t7('copied')); else toast(t7('copy'));
        },
      }, '📋 ' + t7('copy')),
      opts.onCreateReplyDoc ? h('button', {
        class: 'btn primary',
        'data-testid': 'behoerden-open-word-btn',
        onclick: () => {
          const html = replyArea.value.split('\n').map(l => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;') || '<br>'}</p>`).join('');
          m.close();
          opts.onCreateReplyDoc!(`Reply_${inst?.name || 'Behoerde'}`, html);
        },
      }, t7('behOpenInWord')) : null,
    ),
  );

  wrap.append(headerCard, dlCard, checklistCard, replyCard);
  const m = modal(t7('behTitle'), wrap, { wide: true });
}
