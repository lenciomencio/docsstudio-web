import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { formatTextForSpeech, guessLang } from '../src/core/tts';
import {
  classifyDocument,
  upsertInboxFromDoc,
  setDocStatus,
  markCalendarAdded,
  markReplySent,
  hasCalendarReminderWarning,
  hasUnansweredLetterWarning,
  getUpcomingDeadlines,
  loadInboxMap,
} from '../src/utils/smartInbox';
import {
  BEHOERDEN_INSTITUTIONS,
  detectInstitution,
  analyzeBehoerdenLetter,
  generateFormalGermanReply,
  buildSubmissionPacketPdf,
} from '../src/utils/behoerden';
import {
  getExpiryStatus,
  getWalletExpiryAlerts,
  generateExpiryRemindersIcs,
  saveWalletCards,
  loadWalletCards,
  WALLET_ENC_KEY,
  type WalletCard,
} from '../src/utils/docWallet';
import {
  addBill,
  toggleBillPaid,
  analyzeVendorHistory,
  findDuplicateDocuments,
  loadBills,
} from '../src/utils/billsTracker';
import {
  calcShiftNetHours,
  summarizeMonth,
  compareWithLohnabrechnung,
  exportShiftsToXlsx,
  exportShiftsToPdf,
  type ShiftEntry,
} from '../src/utils/arbeitszeit';
import {
  runPdfPreflight,
  textToPdfBytes,
  textToDocxBytes,
  xlsxToCsvBytes,
} from '../src/utils/convertCenter';

function makeMemStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(k: string) { return map.has(k) ? map.get(k)! : null; },
    key(i: number) { return Array.from(map.keys())[i] ?? null; },
    removeItem(k: string) { map.delete(k); },
    setItem(k: string, v: string) { map.set(k, String(v)); },
  };
}

describe('DocsStudio 6.0 — 1. TTS Polish (number formatting & German detection)', () => {
  it('formats German postal codes, long customer IDs, IBANs and phone numbers without touching prices/dates/years', () => {
    const sample =
      'Dario Peric, Musterstr. 12, 70190 Stuttgart. Kundennummer: 7131062219, Vertragskonto: 200501307265. ' +
      'IBAN DE89 3704 0044 0532 0130 00. Tel: +49 711 123456. ' +
      'Betrag: 115,37 € (150 EUR) ab 01.12.2026 bis 2027.';
    const out = formatTextForSpeech(sample);
    expect(out).toContain('7 0 1 9 0 Stuttgart');
    expect(out).toContain('7 1 3 1 0 6 2 2 1 9');
    expect(out).toContain('2 0 0 5 0 1 3 0 7 2 6 5');
    expect(out).toContain('D E 8 9, 3 7 0 4');
    expect(out).toContain('+4 9, 7 1 1, 1 2 3 4 5 6');
    // Prices, dates, and years stay natural
    expect(out).toContain('115,37 €');
    expect(out).toContain('150 EUR');
    expect(out).toContain('01.12.2026');
    expect(out).toContain('2027');
  });

  it('accurately detects German letters on Automatski even with Serbian personal names', () => {
    const deLetter =
      'Erhöhung Ihres Strom Tarifs zum 01.12.2026. Guten Tag Dario Peric, Kundennummer 7131062219, ' +
      'Lieferstelle 70190 Stuttgart. Was hat sich geändert? Bitte prüfen Sie Ihren neuen Abschlag.';
    expect(guessLang(deLetter, 'sr')).toBe('de');

    const srText = 'Poštovani, dostavljamo vam račun i ugovor za naredni mjesec. Molimo izvršite plaćanje na vrijeme.';
    expect(guessLang(srText, 'sr')).toBe('sr');

    const enText = 'Dear customer, please review your monthly invoice and confirm the payment before the due date.';
    expect(guessLang(enText, 'sr')).toBe('en');
  });
});

describe('DocsStudio 6.0 — 2. Smart Inbox, Statuses & Fristen', () => {
  it('auto-classifies German letters, tracks status, calendar reminder warning & 14-day unanswered alert', () => {
    const st = makeMemStorage();
    const cls = classifyDocument(
      'Finanzamt_Bescheid.pdf',
      'Finanzamt Stuttgart. Einkommensteuerbescheid. Gesamtbetrag: 420,50 €. Zahlbar bis 15.01.2027.',
    );
    expect(cls.category).toBe('Finanzamt');
    expect(cls.amountEur).toBe(420.5);
    expect(cls.deadlineISO).toBe('2027-01-15');

    const rec = upsertInboxFromDoc('doc1', 'Finanzamt_Bescheid.pdf', 'Finanzamt Stuttgart. Zahlbar bis 15.01.2027.', st);
    expect(rec.status).toBe('akcija');
    expect(hasCalendarReminderWarning(rec)).toBe(true);

    markCalendarAdded('doc1', st);
    expect(hasCalendarReminderWarning(loadInboxMap(st)['doc1'])).toBe(false);

    // Unanswered letter > 14 days
    const twentyDaysAgo = Date.now() - 20 * 24 * 60 * 60 * 1000;
    markReplySent('doc1', twentyDaysAgo, st);
    const updated = loadInboxMap(st)['doc1'];
    expect(updated.status).toBe('ceka_odgovor');
    expect(hasUnansweredLetterWarning(updated)).toBe(true);

    setDocStatus('doc1', 'zavrseno', st);
    expect(hasUnansweredLetterWarning(loadInboxMap(st)['doc1'])).toBe(false);

    upsertInboxFromDoc('doc2', 'Mahnung_Strom.pdf', 'Mahnung! Bitte zahlen Sie bis 28.12.2026.', st);
    const upcoming = getUpcomingDeadlines(loadInboxMap(st), new Date('2026-12-22T10:00:00Z'));
    expect(upcoming.length).toBe(1);
    expect(upcoming[0].rec.docId).toBe('doc2');
    expect(upcoming[0].urgency).toBe('urgent');
  });
});

describe('DocsStudio 6.0 — 3. Behörden-Assistent 2.0 & Anlagenverzeichnis PDF Packet', () => {
  it('supports all 12 German institutions, extracts checklist & generates formal DE reply', () => {
    expect(BEHOERDEN_INSTITUTIONS.length).toBe(12);
    expect(detectInstitution('Ausländerbehörde Stuttgart Aufenthaltstitel')?.id).toBe('auslaenderbehoerde');
    expect(detectInstitution('Familienkasse Kindergeldnummer 123FK456')?.id).toBe('familienkasse');
    expect(detectInstitution('ARD ZDF Beitragsservice Rundfunkbeitrag')?.id).toBe('rundfunkbeitrag');

    const letter =
      'Ausländerbehörde Stuttgart. Aktenzeichen: ABH-2026-9912. Bitte reichen Sie bis zum 20.01.2027 folgende fehlende Unterlagen nach: ' +
      'Reisepass, Aufenthaltstitel, die letzten 3 Lohnabrechnungen, Mietvertrag und Meldebescheinigung.';
    const analysis = analyzeBehoerdenLetter('ABH_Nachforderung.pdf', letter);
    expect(analysis.institution?.id).toBe('auslaenderbehoerde');
    expect(analysis.letterKind).toBe('Nachforderung');
    expect(analysis.refNumber).toContain('ABH-2026-9912');
    expect(analysis.checklist.length).toBeGreaterThanOrEqual(5);

    const reply = generateFormalGermanReply(analysis, {
      fullName: 'Dario Peric',
      street: 'Musterstr. 12',
      city: '70190 Stuttgart',
      dob: '01.01.1976',
      phone: '+49 711 123456',
      email: 'dario@example.com',
      taxId: '12345678901',
      iban: 'DE89370400440532013000',
    });
    expect(reply.german).toContain('Dario Peric');
    expect(reply.german).toContain('ABH-2026-9912');
    expect(reply.german).toContain('Reisepass');
  });

  it('merges attachments into a PDF packet with an Anlagenverzeichnis cover page', async () => {
    const attPdf = await PDFDocument.create();
    const p1 = attPdf.addPage([595, 842]);
    const f = await attPdf.embedFont(StandardFonts.Helvetica);
    p1.drawText('Lohnabrechnung Nov 2026', { x: 50, y: 780, size: 12, font: f });
    const attBytes = new Uint8Array(await attPdf.save());

    const pkt = await buildSubmissionPacketPdf({
      title: 'Antrag Verlängerung Aufenthaltstitel',
      institution: 'Ausländerbehörde',
      refNumber: 'ABH-2026-9912',
      senderName: 'Dario Perić',
      items: [
        { label: 'Platne liste (Lohnabrechnung)', bytes: attBytes, type: 'pdf' },
        { label: 'Propratna izjava', bytes: new TextEncoder().encode('Priloženi dokumenti za zahtjev.'), type: 'text' },
      ],
    });
    expect(pkt.pageCount).toBe(3); // 1 cover + 1 pdf + 1 text
    expect(pkt.indexEntries.length).toBe(2);
    expect(pkt.indexEntries[0].startPage).toBe(2);
    expect(pkt.indexEntries[1].startPage).toBe(3);
  });
});

describe('DocsStudio 6.0 — 4. Digitalni novčanik dokumenata & Expiry Alerts', () => {
  it('computes 90/60/30/expired thresholds, generates 4-event .ics, and encrypts with AES-256-GCM', async () => {
    const now = new Date('2026-12-22T10:00:00Z');
    expect(getExpiryStatus('2026-12-10', now).level).toBe('expired');
    expect(getExpiryStatus('2027-01-10', now).level).toBe('urgent30');
    expect(getExpiryStatus('2027-02-10', now).level).toBe('soon60');
    expect(getExpiryStatus('2027-03-10', now).level).toBe('notice90');
    expect(getExpiryStatus('2028-06-01', now).level).toBe('ok');

    const card: WalletCard = {
      id: 'w1',
      title: 'Aufenthaltstitel Dario',
      docType: 'Aufenthaltstitel',
      docNumber: 'Y12345678',
      expiryDate: '2027-02-15',
      ownerGroup: 'Moji dokumenti',
      updatedAt: Date.now(),
    };
    expect(getWalletExpiryAlerts([card], now).length).toBe(1);

    const ics = generateExpiryRemindersIcs(card);
    expect((ics.match(/BEGIN:VEVENT/g) || []).length).toBe(4);
    expect(ics).toContain('90 dana do isteka');
    expect(ics).toContain('30 dana do isteka');

    const st = makeMemStorage();
    const res = await saveWalletCards([card], st, '4321');
    expect(res.encrypted).toBe(true);
    const rawEnc = st.getItem(WALLET_ENC_KEY) || '';
    expect(rawEnc).not.toContain('Y12345678');
    expect(rawEnc).not.toContain('Aufenthaltstitel Dario');

    const decrypted = await loadWalletCards(st, '4321');
    expect(decrypted.length).toBe(1);
    expect(decrypted[0].docNumber).toBe('Y12345678');
    expect(await loadWalletCards(st, '0000')).toEqual([]);
  });
});

describe('DocsStudio 6.0 — 5. Bills Tracker & 3-Level Duplicate Detector', () => {
  it('tracks bills as unpaid by default, flags price hikes, and finds exact/bill/similar duplicates', async () => {
    const st = makeMemStorage();
    const b1 = addBill({ vendor: 'MONTANA', category: 'Struja', dateISO: '2026-11-01', amountEur: 95.0 }, st);
    const b2 = addBill({ vendor: 'MONTANA', category: 'Struja', dateISO: '2026-12-01', amountEur: 116.0 }, st);
    expect(b1.paid).toBe(false);
    expect(b2.paid).toBe(false);
    toggleBillPaid(b1.id, st);
    expect(loadBills(st).find(x => x.id === b1.id)?.paid).toBe(true);

    const vendors = analyzeVendorHistory(loadBills(st));
    expect(vendors[0].vendor).toBe('MONTANA');
    expect(vendors[0].pctChange).toBeCloseTo(22.1, 1);
    expect(vendors[0].priceHikeAlert).toBe(true);

    const sameBytes = new TextEncoder().encode('EXACT_FILE_CONTENT_123456');
    const dupes = await findDuplicateDocuments([
      { id: '1', title: 'Racun A', type: 'pdf', bytes: sameBytes },
      { id: '2', title: 'Racun A kopija', type: 'pdf', bytes: sameBytes },
      { id: '3', title: 'Strom Nov', type: 'pdf', vendor: 'EnBW', amountEur: 88.5, dateISO: '2026-11-05' },
      { id: '4', title: 'EnBW Scan', type: 'pdf', vendor: 'enbw', amountEur: 88.5, dateISO: '2026-11-05' },
      { id: '5', title: 'Ugovor o stanu Stuttgart 2026', type: 'docx', text: 'Mietvertrag Stuttgart Ost monatliche Miete 950 Euro' },
      { id: '6', title: 'Ugovor o stanu Stuttgart 2026 v2', type: 'docx', text: 'Mietvertrag Stuttgart Ost monatliche Miete 950 Euro' },
    ]);
    expect(dupes.some(d => d.level === 'exact')).toBe(true);
    expect(dupes.some(d => d.level === 'same_bill')).toBe(true);
    expect(dupes.some(d => d.level === 'similar')).toBe(true);
  });
});

describe('DocsStudio 6.0 — 6. Arbeitszeit-Modul & Lohnabrechnung Comparison', () => {
  it('computes overnight shift net hours (22:00-06:00), monthly summary, Lohnabrechnung diff & exports', async () => {
    expect(calcShiftNetHours('22:00', '06:00', 30)).toBe(7.5);
    expect(calcShiftNetHours('22:00', '06:00', 0)).toBe(8);
    expect(calcShiftNetHours('08:00', '16:30', 30)).toBe(8);

    const shifts: ShiftEntry[] = [
      { id: '1', dateISO: '2026-12-01', startTime: '22:00', endTime: '06:00', breakMin: 30, type: 'nocna' },
      { id: '2', dateISO: '2026-12-02', startTime: '22:00', endTime: '06:00', breakMin: 30, type: 'nocna' },
      { id: '3', dateISO: '2026-12-06', startTime: '08:00', endTime: '14:00', breakMin: 0, type: 'vikend_praznik' },
    ];
    const sum = summarizeMonth(shifts, '2026-12', 20);
    expect(sum.nightHours).toBe(15);
    expect(sum.weekendHours).toBe(6);
    expect(sum.totalHours).toBe(21);
    expect(sum.overtimeHours).toBe(1);

    const diff = compareWithLohnabrechnung(sum, { totalHours: 19, nightHours: 15, overtimeHours: 0 });
    expect(diff.hasDifference).toBe(true);
    expect(diff.totalDiff).toBe(2);
    expect(diff.overtimeDiff).toBe(1);

    const xlsxBytes = exportShiftsToXlsx(shifts, sum);
    expect(xlsxBytes.length).toBeGreaterThan(200);
    const pdfBytes = await exportShiftsToPdf(shifts, sum);
    expect(pdfBytes.length).toBeGreaterThan(400);
  });
});

describe('DocsStudio 6.0 — 7. PDF Preflight & Convert Center', () => {
  it('detects blank pages, mixed orientations, metadata and converts TXT/XLSX offline', async () => {
    const doc = await PDFDocument.create();
    doc.setAuthor('Test Author');
    doc.addPage([595, 842]); // portrait, blank
    const p2 = doc.addPage([842, 595]); // landscape
    const font = await doc.embedFont(StandardFonts.Helvetica);
    p2.drawText('Hello Preflight', { x: 40, y: 500, size: 12, font });
    const bytes = new Uint8Array(await doc.save());

    const rep = await runPdfPreflight(bytes, ['', 'Hello Preflight']);
    expect(rep.pageCount).toBe(2);
    expect(rep.blankPages).toContain(1);
    expect(rep.mixedOrientations).toBe(true);
    expect(rep.hasMetadata).toBe(true);
    expect(rep.hasSearchableText).toBe(true);

    const pdfOut = await textToPdfBytes('Test linija za konverziju čćžšđ äöüß', 'Naslov');
    expect(pdfOut.length).toBeGreaterThan(400);
    const docxOut = await textToDocxBytes('Prva linija\nDruga linija', 'Naslov');
    expect(docxOut.length).toBeGreaterThan(500);
    const csvOut = xlsxToCsvBytes(exportShiftsToXlsx([], summarizeMonth([], '2026-12')));
    expect(new TextDecoder().decode(csvOut)).toContain('2026-12');
  });
});
