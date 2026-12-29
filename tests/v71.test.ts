import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import { DICTS71, t71, toCyr, type K71 } from '../src/i18n71';
import { splitSentences, summarizeOffline, extractFacts, ibanValid, mainAmount, classifyGermanDoc, answerOffline, analyzeDocumentOffline, LOCAL_AI_INFO } from '../src/ai/localAi';
import * as C from '../src/utils/cases';
import { analyzeBescheid, parsePeriod, newTermin, saveTermin, loadTermine, terminSummaryBlocks } from '../src/utils/behoerdenPro';
import { nextCancellation, thirdWerktag, buildKuendigung, needsPaperSignature, saveContract, loadContracts, CONTRACT_DEFAULTS, type ContractRec } from '../src/utils/contracts';
import { addExpiration, collectExpirations, urgencyOf, expiryIcs, setThresholds, getThresholds } from '../src/utils/expirations';
import { buildDashboard, getDashPrefs, toggleDashCard } from '../src/utils/dashboard';
import { buildIcs, isIso, daysUntil, parseEur, addDaysISO } from '../src/utils/kit71';
import * as V from '../src/core/vault';
import { translatePdfLayout, readBlocks, wrapText, fitText, translatedName, parseNumbered, translatePrompt } from '../src/core/pdfTranslate';
import { glossaryTranslate, glossaryFor } from '../src/core/glossaryDe';
import { pdfPagesText } from '../src/core/pdftext';
import { parseWifiAddress, pairWithPhone, sessionValid, listPhoneFiles, pushPhoneFile, isPrivateHost } from '../src/utils/wifiPairing';
import { redactForAi, maskForRoundTrip } from '../src/utils/piiCheck';
import { normalizeLocalUrl, buildAiRequest, callAi, getAiPrivacy, setAiPrivacy, saveAiSettings, loadAiSettings } from '../src/ai/ai';
import { upsertInboxFromDoc, loadInboxMap } from '../src/utils/smartInbox';

const mem = () => { const m = new Map<string, string>(); return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
let st: ReturnType<typeof mem>;
beforeEach(() => { st = mem(); vi.stubGlobal('localStorage', st); V.lockAllFamilyMembers(); });
afterEach(() => vi.unstubAllGlobals());

const BESCHEID = [
  'Finanzamt Stuttgart I', 'Stuttgart, 25.11.2026', 'Steuernummer: 93081/12345', '',
  'Einkommensteuerbescheid für 2025', '',
  'Sehr geehrter Herr Muster,', '',
  'die Einkommensteuer wird auf 1.240,50 € festgesetzt. Ihr Antrag auf Anerkennung der Fahrtkosten wird abgelehnt.', '',
  'Bitte zahlen Sie die Nachzahlung von 312,40 € spätestens bis zum 08.01.2027. Bitte reichen Sie die Lohnsteuerbescheinigung nach.', '',
  'Rechtsbehelfsbelehrung', '',
  'Gegen diesen Bescheid können Sie innerhalb eines Monats Einspruch einlegen.',
].join('\n');
const NOW = new Date(2026, 11, 1, 12);

describe('7.1 i18n', () => {
  const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
  const keys = Object.keys(DICTS71.sr) as K71[];
  it('every key exists in all ten languages with the same placeholders', () => {
    expect(Object.keys(DICTS71)).toHaveLength(10);
    for (const [l, d] of Object.entries(DICTS71)) for (const k of keys) { expect(d[k]?.trim(), l + ' ' + k).toBeTruthy(); expect(ph(d[k]), l + ' ' + k).toBe(ph(DICTS71.sr[k])); }
  });
  it('no South Slavic letters leak into other languages', () => {
    for (const l of ['en', 'de', 'fr', 'es', 'it', 'ar'] as const) for (const k of keys) expect(DICTS71[l][k], l + ' ' + k).not.toMatch(/[čćđšž]/i);
  });
  it('Arabic and Cyrillic are written in their own script', () => {
    for (const k of keys) {
      expect(DICTS71.ar[k], k).toMatch(/[\u0600-\u06ff]|^PIN$/);
      const rest = DICTS71['sr-Cyrl'][k].replace(/\{\w+\}|\.ics|DocsStudio|Google Drive|Android|Ollama|Recovery Key|Grok Bot|Wi-Fi|E-mail|e-mail|Bescheid|Ausländerbehörde|Bürgeramt|Finanzamt|\bmin\b|[A-Z]{2,}/g, '');
      expect(rest, k).not.toMatch(/[a-zčćđšž]{2,}/i);
    }
    expect(toCyr('Ljubav, Njemačka i džep')).toBe('Љубав, Њемачка и џеп');
    expect(t71('inDays', { n: 3 }, 'sr-Cyrl')).toBe('за 3 д.');
  });
});

describe('Offline Local AI', () => {
  it('needs no network and no download', () => {
    const f = vi.fn(() => { throw new Error('network used'); });
    vi.stubGlobal('fetch', f); vi.stubGlobal('XMLHttpRequest', f);
    const a = analyzeDocumentOffline(BESCHEID);
    answerOffline('Do kada moram platiti?', BESCHEID);
    expect(f).not.toHaveBeenCalled();
    expect(LOCAL_AI_INFO).toMatchObject({ downloads: 0, network: false });
    expect(a.docType).toBe('Bescheid');
    expect(a.summary.every(s => BESCHEID.replace(/\s+/g, ' ').includes(s))).toBe(true);
  });
  it('keeps dates and abbreviations inside sentences', () => {
    const s = splitSentences('Die Rechnung Nr. 12 vom 3. Dezember 2026 ist offen. Bitte zahlen Sie 1.200,00 € bis zum 15.12.2026. Danke.');
    expect(s).toHaveLength(3); expect(s[1]).toContain('15.12.2026');
  });
  it('extracts facts', () => {
    const f = extractFacts(BESCHEID + '\nIBAN DE89 3704 0044 0532 0130 00\nSteuer-ID: 12 345 678 901');
    expect(f.ibans).toEqual(['DE89370400440532013000']);
    expect(f.steuerIds).toEqual(['12345678901']);
    expect(mainAmount(f)).toBe(312.4);
    expect(f.refs[0].value).toBe('93081/12345');
    expect(ibanValid('DE89370400440532013001')).toBe(false);
  });
  it('answers in several languages with the original sentence, and admits when it finds nothing', () => {
    for (const q of ['Do kada moram platiti?', 'До када морам платити?', 'When is the deadline?', 'Bis wann muss ich zahlen?']) expect(answerOffline(q, BESCHEID)!.quotes.join(' '), q).toContain('08.01.2027');
    expect(answerOffline('Koji je IBAN?', BESCHEID)).toBeNull();
  });
  it('classifies typical letters', () => {
    expect(classifyGermanDoc('Mahnung\nTrotz Zahlungserinnerung ist der Betrag offen. Mahngebühr 5,00 €').type).toBe('Mahnung');
    expect(classifyGermanDoc('Rechnung\nRechnungsnummer 1234\nRechnungsbetrag 50,00 € zahlbar bis 1.1.2027').type).toBe('Rechnung');
    expect(classifyGermanDoc('Hallo, wie geht es dir?').type).toBe('Brief');
  });
  it('stays fast and bounded on a very long text', () => {
    const t0 = performance.now();
    analyzeDocumentOffline((BESCHEID + '\n\n').repeat(3000));
    expect(performance.now() - t0).toBeLessThan(8000);
  });
});

describe('Cases and guided workflow', () => {
  it('links documents, notes and deadlines into one timeline', () => {
    const c = C.createCase({ title: 'Finanzamt 2025', type: 'finanzamt' });
    C.linkDoc(c.id, { id: 'd1', name: 'Bescheid', dateISO: '2026-11-25' });
    C.linkDoc(c.id, { id: 'd2', name: 'Einspruch', role: 'out', dateISO: '2026-12-10' });
    C.addDeadline(c.id, { iso: '2026-12-28', label: 'Einspruch' }); C.addDeadline(c.id, { iso: '2026-12-28', label: 'Einspruch' });
    C.addNote(c.id, 'Angerufen', '2026-12-01'); C.linkBill(c.id, 'b1');
    const r = C.loadCases()[0];
    expect(r.status).toBe('waiting'); expect(r.deadlines).toHaveLength(1);
    const tl = C.buildCaseTimeline(r, { bills: [{ id: 'b1', vendor: 'FA', amountEur: 312.4, dateISO: '2026-12-15', paid: true } as any] });
    expect(tl.map(x => x.kind)).toEqual(['letter', 'note', 'reply', 'payment', 'deadline']);
    C.deleteCase(c.id); expect(C.loadCases()).toEqual([]);
  });
  it('runs the whole guided flow end to end', () => {
    const plan = C.runDocumentWorkflow({ docId: 'd1', docName: 'Scan_001', text: BESCHEID }, { now: NOW, land: 'BW' });
    expect(plan).toMatchObject({ needsOcr: false, issuer: 'Finanzamt', docType: 'Bescheid', letterDateISO: '2026-11-25', ref: '93081/12345', amount: 312.4, fileName: '2026_11_25_Finanzamt_Bescheid.pdf' });
    // 25.12. is a holiday, 26.12. too, 27.12. a Sunday
    expect(plan.deadlines[0]).toMatchObject({ iso: '2026-12-28', rawISO: '2026-12-25', rolled: true, confirmed: true });
    expect(plan.deadlines.map(d => d.iso)).toContain('2027-01-08');
    expect(C.loadCases()).toEqual([]); // nothing is written before the confirmation
    const r = C.applyDocumentWorkflow(plan, { fileName: plan.fileName, newCaseTitle: 'Finanzamt', deadlines: [plan.deadlines[0]], archive: true }, BESCHEID);
    expect(r.name).toBe('2026_11_25_Finanzamt_Bescheid');
    expect(r.caseRec!.docs[0].id).toBe('d1');
    expect(loadInboxMap().d1).toMatchObject({ caseName: 'Finanzamt', deadlineISO: '2026-12-28', status: 'akcija' });
    const again = C.runDocumentWorkflow({ docId: 'd2', docName: 'x', text: BESCHEID }, { now: NOW });
    expect(again.suggestedCaseId).toBe(r.caseRec!.id);
    const dash = buildDashboard({ inbox: loadInboxMap(), cases: C.loadCases() }, new Date(2026, 11, 20));
    expect(dash.deadlines).toHaveLength(1); // the same deadline is not counted twice
  });
  it('rolls back when a write fails', () => {
    const plan = C.runDocumentWorkflow({ docId: 'd1', docName: 'x', text: BESCHEID }, { now: NOW });
    const before = JSON.stringify([...st.m]); const set = st.setItem; let threw = 0;
    // break every single write once: the result is either complete or exactly the old state
    for (let at = 1; at <= 14; at++) {
      let n = 0; st.setItem = (k, v) => { if (++n === at) throw new Error('quota'); set(k, v); };
      let ok = true; try { C.applyDocumentWorkflow(plan, { fileName: 'a', newCaseTitle: 'T', deadlines: plan.deadlines, archive: false }, BESCHEID); } catch { ok = false; threw++; }
      st.setItem = set;
      if (ok) { expect(C.loadCases()[0].deadlines).toHaveLength(plan.deadlines.length); expect(loadInboxMap().d1).toMatchObject({ caseName: 'T', status: 'akcija' }); st.clear(); }
      else expect(JSON.stringify([...st.m])).toBe(before);
    }
    expect(threw).toBeGreaterThan(3);
  });
  it('asks for OCR when a scan has no text', () => { expect(C.runDocumentWorkflow({ docId: 'a', docName: 'scan', text: '' }).needsOcr).toBe(true); });
  it('builds safe names from a custom pattern', () => {
    expect(C.smartDocName({ dateISO: '2026-12-03', issuer: 'A/B:C', type: 'Rechnung', amount: 12.5 }, '{Issuer} {YYYY}-{MM} {Amount}')).toBe('A-B-C_2026-12_12.50EUR.pdf');
    expect(C.smartDocName({ dateISO: '2026-12-03', issuer: '', type: 'Brief' })).toBe('2026_12_03_Brief.pdf');
  });
  it('keeps two letters with the same name apart', () => {
    const mk = (id: string, eur: string) => ({ id, name: 'Bescheid', pages: [{ page: 1, text: 'Gesamtbetrag ' + eur + ' € zahlbar bis 10.01.2027' }] });
    const r = C.analyzeCaseDocuments([mk('1', '100,00'), mk('2', '120,00')]);
    expect(r.conflicts[0].values.map(v => v.src.doc)).toEqual(['Bescheid', 'Bescheid (2)']);
    expect(C.buildCasePrompt([mk('1', '1,00'), mk('2', '2,00')], 'X').context).toContain('[Bescheid (2) | p. 1]');
  });
  it('finds contradictions between documents and cites document and page', () => {
    const r = C.analyzeCaseDocuments([
      { id: '1', name: 'Brief A', pages: [{ page: 1, text: 'Gesamtbetrag 100,00 € zahlbar bis 10.01.2027' }] },
      { id: '2', name: 'Brief B', pages: [{ page: 2, text: 'Gesamtbetrag 120,00 € zahlbar bis 20.01.2027' }] }]);
    const a = r.conflicts.find(c => c.kind === 'amount')!;
    expect(a.values.map(v => [v.value, v.src.doc, v.src.page])).toEqual([['100.00 €', 'Brief A', 1], ['120.00 €', 'Brief B', 2]]);
    expect(r.timeline.map(t => t.iso)).toEqual(['2027-01-10', '2027-01-20']);
    expect(C.buildCasePrompt([{ id: '1', name: 'Brief A', pages: [{ page: 3, text: 'x' }] }], 'English').context).toContain('[Brief A | p. 3]');
  });
});

describe('Migration 7.0 to 7.1', () => {
  it('turns inbox case names into cases, keeps everything else byte for byte, and runs once', () => {
    upsertInboxFromDoc('d1', 'Bescheid', BESCHEID); upsertInboxFromDoc('d2', 'Brief', 'Hallo');
    const map = loadInboxMap(); map.d1.caseName = 'Finanzamt 2026'; map.d1.deadlineISO = '2026-12-28'; map.d2.caseName = 'Finanzamt 2026';
    st.setItem('ds_inbox_meta_v1', JSON.stringify(map));
    st.setItem('ds_vault_v1', '{"salt":"x"}'); st.setItem('ds_bills_v1', '[{"id":"b"}]'); st.setItem('ds_doc_wallet_v1', '[{"id":"w"}]');
    const before = Object.fromEntries(st.m);
    expect(C.migrate70to71().created).toBe(1);
    const c = C.loadCases()[0];
    expect(c.title).toBe('Finanzamt 2026'); expect(c.docs.map(d => d.id).sort()).toEqual(['d1', 'd2']); expect(c.deadlines).toHaveLength(1);
    for (const [k, v] of Object.entries(before)) expect(st.getItem(k)).toBe(v);
    expect(C.migrate70to71().created).toBe(0); expect(C.loadCases()).toHaveLength(1);
  });
  it('is harmless on an empty or damaged store', () => {
    expect(C.migrate70to71().created).toBe(0);
    st.clear(); st.setItem('ds_inbox_meta_v1', '{broken'); expect(() => C.migrate70to71()).not.toThrow();
  });
});

describe('Bescheid analyzer and appointments', () => {
  it('separates outcome, duties, remedy and missing papers', () => {
    const b = analyzeBescheid(BESCHEID, { land: 'BW', now: NOW });
    expect(b).toMatchObject({ isBescheid: true, outcome: 'rejected', letterDateISO: '2026-11-25' });
    expect(b.remedy).toMatchObject({ kind: 'Einspruch', periodMonths: 1, assumed: false, rawISO: '2026-12-25', effectiveISO: '2026-12-28', rolled: true });
    expect(b.remedy!.quote).toContain('innerhalb eines Monats');
    expect(b.obligations.join()).toContain('312,40 €');
    expect(b.missing.length).toBeGreaterThan(0);
  });
  it('recognises approval and partial approval', () => {
    expect(analyzeBescheid('Bescheid vom 01.12.2026\nIhr Antrag auf Wohngeld wird bewilligt.').outcome).toBe('approved');
    expect(analyzeBescheid('Bescheid vom 01.12.2026\nIhr Antrag wird teilweise bewilligt. Im Übrigen wird der Antrag abgelehnt.').outcome).toBe('partial');
  });
  it('invents no deadline without a letter date', () => {
    const b = analyzeBescheid('Bescheid\nGegen diesen Bescheid kann innerhalb eines Monats Widerspruch erhoben werden.');
    expect(b.remedy).toMatchObject({ kind: 'Widerspruch', rawISO: null, effectiveISO: null });
  });
  it('parses periods', () => { expect(parsePeriod('innerhalb von zwei Wochen')).toEqual({ days: 14 }); expect(parsePeriod('binnen 14 Tagen')).toEqual({ days: 14 }); expect(parsePeriod('innerhalb eines Monats')).toEqual({ months: 1 }); });
  it('keeps the PIN out of the summary', () => {
    const t = newTermin('auslaenderbehoerde', '2027-01-15'); t.pin = '998877'; t.number = 'T-55'; saveTermin(t);
    expect(loadTermine()).toHaveLength(1);
    const s = JSON.stringify(terminSummaryBlocks(t, { heading: 'H', when: 'W', place: 'P', number: 'N', docs: 'D', questions: 'Q', caseDocs: 'C', timeline: 'T', notes: 'No', docLabel: i => i.doc ?? '' }));
    expect(s).toContain('T-55'); expect(s).toContain('15.01.2027'); expect(s).not.toContain('998877');
  });
});

describe('Contracts and cancellation', () => {
  const k = (o: Partial<ContractRec>): ContractRec => ({ id: 'k', createdAt: 0, provider: 'X', number: '1', startISO: '2026-01-01', type: 'Strom/Gas', ...CONTRACT_DEFAULTS[o.type ?? 'Strom/Gas'], ...o });
  it('computes the last day notice may arrive and never moves it later', () => {
    expect(nextCancellation(k({}), NOW, 'BW')).toMatchObject({ kind: 'anytime' });
    // term ends 31.12.2027, one month notice: must arrive by 30.11.2027
    expect(nextCancellation(k({ startISO: '2027-01-01' }), NOW, 'BW')).toMatchObject({ kind: 'deadline', deadlineISO: '2027-11-30', endISO: '2027-12-31' });
    const v = nextCancellation(k({ type: 'Versicherung', ...CONTRACT_DEFAULTS.Versicherung }), NOW, 'BW');
    expect(v).toMatchObject({ kind: 'deadline', deadlineISO: '2027-09-30', endISO: '2027-12-31' });
    const w = nextCancellation(k({ startISO: '2026-02-01', termMonths: 12, noticeValue: 1 }), NOW, 'BW'); // 31.12.2026
    expect(w.sendByISO! <= w.deadlineISO!).toBe(true);
  });
  it('uses the third working day for rent', () => {
    expect(thirdWerktag('2027-01', 'BW')).toBe('2027-01-05'); // 1.1. holiday, 2.1. Sat, 3.1. Sun, 4.1., 5.1.
    expect(nextCancellation(k({ type: 'Mietvertrag', ...CONTRACT_DEFAULTS.Mietvertrag }), new Date(2026, 11, 10), 'BW')).toMatchObject({ deadlineISO: '2027-01-05', endISO: '2027-03-31' });
  });
  it('writes a complete German letter', () => {
    const l = buildKuendigung(k({ provider: 'MONTANA', number: 'V-77' }), { fullName: 'Max Muster', street: 'Weg 1', city: '70188 Stuttgart' } as any, undefined, NOW);
    expect(l.text).toContain('hiermit kündige ich'); expect(l.text).toContain('V-77'); expect(l.text).toContain('Max Muster'); expect(l.text).toContain('Stuttgart, 01.12.2026');
    expect(needsPaperSignature('Mietvertrag') && needsPaperSignature('Arbeitsvertrag')).toBe(true); expect(needsPaperSignature('Internet')).toBe(false);
  });
  it('stores contracts', () => { const r = saveContract(k({})); saveContract({ ...r, provider: 'Y' }); expect(loadContracts().map(c => c.provider)).toEqual(['Y']); });
});

describe('Expiry monitor, dashboard and calendar', () => {
  it('sorts by urgency and builds one reminder per threshold', () => {
    addExpiration({ title: 'Pass', kind: 'passport', expiryISO: '2026-12-31' }); addExpiration({ title: 'Alt', kind: 'idcard', expiryISO: '2026-11-01' });
    const items = collectExpirations(JSON.parse(st.getItem('ds_expirations_v1')!), [{ id: 'w', title: 'Führerschein', docType: 'Vozačka dozvola', expiryDate: '2027-02-15' } as any], [], NOW);
    expect(items.map(i => [i.title, i.urgency])).toEqual([['Alt', 'expired'], ['Pass', 'd30'], ['Führerschein', 'd90']]);
    const ics = buildIcs(expiryIcs(items, [90, 60, 30, 7], e => e.title));
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2); expect(ics.match(/BEGIN:VALARM/g)).toHaveLength(8); expect(ics).toContain('TRIGGER:-P90D');
    expect([-1, 7, 30, 60, 90, 91].map(urgencyOf)).toEqual(['expired', 'd7', 'd30', 'd60', 'd90', 'ok']);
    setThresholds([30, 7]); expect(getThresholds()).toEqual([30, 7]);
    expect(() => addExpiration({ title: 'x', kind: 'other', expiryISO: '2026-02-30' })).toThrow();
  });
  it('dashboard shows due items and remembers hidden cards', () => {
    const d = buildDashboard({ bills: [{ id: 'b', vendor: 'V', amountEur: 10.1, dateISO: '2026-12-01', paid: false } as any, { id: 'p', vendor: 'P', amountEur: 5, dateISO: '2026-12-01', paid: true } as any], shifts: [{ dateISO: '2026-12-03' } as any, { dateISO: '2026-11-03' } as any], hoursOf: () => 8 }, NOW);
    expect(d).toMatchObject({ billsTotal: 10.1, hours: 8, shifts: 1 });
    toggleDashCard('hours'); expect(getDashPrefs()).toEqual({ home: true, hidden: ['hours'] });
  });
  it('date helpers', () => { expect(isIso('2026-02-29')).toBe(false); expect(addDaysISO('2026-12-31', 1)).toBe('2027-01-01'); expect(daysUntil('2026-12-02', new Date(2026, 11, 1, 23, 59))).toBe(1); expect(parseEur('1.240,50')).toBe(1240.5); });
});

describe('Family vault isolation', () => {
  it('one member can never open another, with PIN, Recovery Key or swapped storage', async () => {
    const a = await V.addFamilyMember({ name: 'Ana', role: 'partner', pin: '1111' }), b = await V.addFamilyMember({ name: 'Ben', role: 'child', pin: '2222' });
    await V.saveFamilyItems(a.member.id, [{ id: '1', title: 'GEHEIM-ANA', body: 'x', updated: 1 }]);
    await V.saveFamilyItems(b.member.id, [{ id: '2', title: 'GEHEIM-BEN', body: 'y', updated: 1 }]);
    V.lockAllFamilyMembers();
    await expect(V.loadFamilyItems(a.member.id)).rejects.toThrow('locked');
    expect(await V.unlockFamilyMember(a.member.id, '2222')).toBe(false);
    expect(await V.unlockFamilyMember(a.member.id, '1111')).toBe(true);
    expect((await V.loadFamilyItems(a.member.id))[0].title).toBe('GEHEIM-ANA');
    expect(V.isFamilyUnlocked(b.member.id)).toBe(false);
    await expect(V.loadFamilyItems(b.member.id)).rejects.toThrow('locked');
    await expect(V.recoverFamilyMember(b.member.id, a.recoveryKey, '9999')).rejects.toThrow('recovery');
    // Ben's encrypted data placed into Ana's record stays unreadable with Ana's key
    const ra = JSON.parse(st.getItem(V.FAMILY_PREFIX + a.member.id)!), rb = JSON.parse(st.getItem(V.FAMILY_PREFIX + b.member.id)!);
    st.setItem(V.FAMILY_PREFIX + a.member.id, JSON.stringify({ ...ra, data: rb.data }));
    await expect(V.loadFamilyItems(a.member.id)).rejects.toThrow();
    expect(JSON.stringify([...st.m])).not.toContain('GEHEIM');
    const salts = [ra.pinWrap, ra.recoveryWrap, ra.data, rb.pinWrap, rb.recoveryWrap, rb.data].map((x: any) => x.salt);
    expect(new Set(salts).size).toBe(6);
  });
  it('same PIN still means separate keys; the owner PIN opens nobody', async () => {
    const own = await V.setupVaultPin('1234');
    const a = await V.addFamilyMember({ name: 'A', role: 'child', pin: '1234' });
    const ra = JSON.parse(st.getItem(V.FAMILY_PREFIX + a.member.id)!);
    const b = await V.addFamilyMember({ name: 'B', role: 'child', pin: '1234' });
    expect(JSON.parse(st.getItem(V.FAMILY_PREFIX + b.member.id)!).pinWrap.salt).not.toBe(ra.pinWrap.salt);
    V.lockVaultSession();
    expect(V.isFamilyUnlocked(a.member.id)).toBe(false);
    await expect(V.recoverFamilyMember(a.member.id, own.recoveryKey, '5555')).rejects.toThrow('recovery');
    expect(V.removeFamilyMember(a.member.id)).toBe(false); // locked members cannot be erased
  });
  it('recovery keeps the items and replaces the key', async () => {
    const a = await V.addFamilyMember({ name: 'A', role: 'child', pin: '1234' });
    await V.saveFamilyItems(a.member.id, [{ id: '1', title: 'T', body: '', updated: 1 }]);
    V.lockAllFamilyMembers();
    const r = await V.recoverFamilyMember(a.member.id, a.recoveryKey, '4321');
    expect((await V.loadFamilyItems(a.member.id))[0].title).toBe('T');
    expect(r.newRecoveryKey).not.toBe(a.recoveryKey);
    V.lockAllFamilyMembers();
    expect(await V.unlockFamilyMember(a.member.id, '1234')).toBe(false); expect(await V.unlockFamilyMember(a.member.id, '4321')).toBe(true);
    await expect(V.recoverFamilyMember(a.member.id, a.recoveryKey, '1111')).rejects.toThrow('recovery');
  });
  it('emergency folder hides vault-locked documents', async () => {
    await V.setupVaultPin('1234'); V.toggleDocLock('secret'); V.lockVaultSession();
    V.saveEmergency({ contacts: [], policies: [], docs: [{ id: 'secret', name: 'S' }, { id: 'open', name: 'O' }], notes: '' });
    expect(V.visibleEmergencyDocs(V.loadEmergency())).toEqual({ docs: [{ id: 'open', name: 'O' }], hidden: 1 });
  });
});

const fonts = { regular: new Uint8Array(readFileSync('public/fonts/DejaVuSans.ttf')), bold: new Uint8Array(readFileSync('public/fonts/DejaVuSans-Bold.ttf')), arabic: new Uint8Array(readFileSync('public/fonts/NotoSansArabic-Regular.ttf')) };
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
async function letterPdf(pages = 1) {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const p = d.addPage([595, 842]);
    p.drawRectangle({ x: 40, y: 700, width: 200, height: 24, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    p.drawText('Rechnungsnummer', { x: 50, y: 707, size: 11, font: f }); p.drawText('4711', { x: 250, y: 707, size: 11, font: f });
    p.drawText('Sehr geehrte Damen und Herren', { x: 50, y: 640, size: 11, font: f });
    p.drawText('IBAN DE89 3704 0044 0532 0130 00', { x: 50, y: 600, size: 11, font: f });
  }
  return d.save();
}
describe('Layout-preserving PDF translation', () => {
  it('never changes the original bytes and returns a separate copy', async () => {
    const src = await letterPdf(2), h0 = sha(src);
    for (const mode of ['overlay', 'bilingual'] as const) {
      const r = await translatePdfLayout(src, { translate: async a => a.map(t => glossaryTranslate(t, 'en')), fonts, mode });
      expect(sha(src)).toBe(h0); expect(r.bytes).not.toBe(src); expect(sha(r.bytes)).not.toBe(h0);
      expect(r.translated).toBe(4);
      const out = (await pdfPagesText(r.bytes)).map(p => p.text).join(' ');
      expect(out).toContain('Invoice number'); expect(out).toContain('Dear Sir or Madam'); expect(out).toContain('4711');
      if (mode === 'overlay') { expect(out).not.toContain('Rechnungsnummer'); expect(out).not.toContain('Sehr geehrte'); }
      expect((await PDFDocument.load(r.bytes)).getPageCount()).toBe(2);
    }
    expect(translatedName('Brief.pdf')).toBe('Brief_translated');
  });
  it('puts the translation at the position of the original', async () => {
    const r = await translatePdfLayout(await letterPdf(), { translate: async a => a.map(t => glossaryTranslate(t, 'sr')), fonts });
    const b = (await readBlocks(r.bytes)).blocks.find(x => x.text.includes('Broj računa'))!;
    expect(b.lines[0].u).toBeCloseTo(50, 0); expect(b.lines[0].v).toBeCloseTo(707, 0);
  });
  it('wraps, shrinks, and otherwise leaves the original with a bilingual fallback', async () => {
    const m = (s: string, z: number) => s.length * z * 0.5;
    expect(wrapText('aa bb cc', 25, 10, m)).toEqual(['aa bb', 'cc']);
    expect(wrapText('Donaudampfschiff', 25, 10, m).every(l => m(l, 10) <= 25)).toBe(true);
    const f = fitText('eins zwei drei vier', 60, 12, 12, m)!; expect(f === null || f.size >= 6).toBe(true);
    expect(fitText('x'.repeat(5000), 50, 12, 12, m)).toBeNull();
    const long = 'sehr langer Text '.repeat(400).trim();
    const r = await translatePdfLayout(await letterPdf(), { translate: async a => a.map(t => (t.startsWith('Sehr') ? long : t)), fonts, mode: 'bilingual' });
    expect(r.overflow).toHaveLength(1);
    const pages = await pdfPagesText(r.bytes);
    expect(pages[0].text).toContain('Sehr geehrte Damen'); expect(pages.length).toBeGreaterThan(1); expect(pages.slice(1).map(p => p.text).join(' ')).toContain('sehr langer Text');
  });
  it('handles rotated pages and Arabic', async () => {
    const d = await PDFDocument.load(await letterPdf()); d.getPage(0).setRotation(degrees(90));
    const r = await translatePdfLayout(await d.save(), { translate: async a => a.map(t => glossaryTranslate(t, 'ar')), fonts, mode: 'bilingual' });
    expect(r.translated).toBe(2); expect((await PDFDocument.load(r.bytes)).getPage(0).getWidth()).toBeCloseTo(842 * 2);
  });
  it('reports scans instead of pretending', async () => {
    const d = await PDFDocument.create(); d.addPage();
    expect(await translatePdfLayout(await d.save(), { translate: async a => a, fonts })).toMatchObject({ translated: 0, pagesWithoutText: [1] });
  });
  it('glossary leaves whole sentences alone and AI replies are matched by number', () => {
    const s = 'Bitte überweisen Sie den Betrag innerhalb der Frist auf unser Konto.';
    expect(glossaryTranslate(s, 'en')).toBe(s);
    for (const l of ['sr', 'sr-Cyrl', 'bs', 'hr', 'en', 'fr', 'es', 'it', 'ar'] as const) expect(glossaryFor(l).every(([a, b]) => a && b)).toBe(true);
    expect(parseNumbered('[[2]] zwei\n[[1]] eins', 3)).toEqual(['eins', 'zwei', '']);
    expect(translatePrompt(['a', 'b'], 'X')).toContain('[[2]] b');
  });
});

describe('Wi-Fi companion pairing (client)', () => {
  const tok = 'a'.repeat(64);
  it('accepts only home network addresses', () => {
    expect(parseWifiAddress('192.168.1.20:41234')).toBe('http://192.168.1.20:41234');
    for (const x of ['8.8.8.8:80', 'https://192.168.1.2:80', 'evil.com:80', '192.168.1.20', '10.0.0.1:99999', '192.168.1.999:80']) expect(parseWifiAddress(x), x).toBeNull();
    expect(isPrivateHost('172.32.0.1')).toBe(false); expect(isPrivateHost('172.31.0.1')).toBe(true);
  });
  it('exchanges the code for a token, sends it as a header and stops after expiry', async () => {
    const calls: any[] = [];
    const f = (async (u: string, i: any) => { calls.push([u, i]); return new Response(JSON.stringify(u.endsWith('/pair') ? { token: tok, expiresInSec: 1800 } : []), { status: 200 }); }) as any;
    const s = await pairWithPhone('192.168.1.20:4000', '123456', f, 1000);
    expect(s.expiresAt).toBe(1000 + 1_800_000);
    await listPhoneFiles(s, f, 2000);
    expect(calls[1][1].headers['X-DS-Token']).toBe(tok); expect(calls[1][0]).not.toContain(tok);
    expect(sessionValid(s, s.expiresAt)).toBe(false);
    await expect(listPhoneFiles(s, f, s.expiresAt)).rejects.toMatchObject({ code: 'session' }); expect(calls).toHaveLength(2);
    await expect(pushPhoneFile(s, { name: 'x', size: 60 * 1024 * 1024 }, '', f, 2000)).rejects.toMatchObject({ code: 'size' });
  });
  it('tells wrong, expired and locked codes apart', async () => {
    for (const [status, code] of [[403, 'code'], [410, 'expired'], [429, 'locked']] as const) await expect(pairWithPhone('10.0.0.2:4000', '111111', (async () => new Response('{}', { status })) as any)).rejects.toMatchObject({ code });
    await expect(pairWithPhone('10.0.0.2:4000', '12', (() => { throw 0; }) as any)).rejects.toMatchObject({ code: 'code' });
  });
});

describe('AI privacy', () => {
  it('local server must be local', () => {
    expect(normalizeLocalUrl('http://localhost:11434/v1/')).toBe('http://localhost:11434/v1');
    for (const u of ['https://api.openai.com/v1', 'http://8.8.8.8/v1', 'ftp://localhost', 'http://localhost.evil.com']) expect(normalizeLocalUrl(u), u).toBeNull();
    const r = buildAiRequest('local', '', 'llama3.2', [{ role: 'user', content: 'x' }], 'doc', 'http://192.168.1.5:11434/v1');
    expect(r.url).toBe('http://192.168.1.5:11434/v1/chat/completions'); expect((r.init.headers as any).Authorization).toBeUndefined();
  });
  it('"local only" blocks online AI at the last step before the network', async () => {
    const f = vi.fn(); vi.stubGlobal('fetch', f);
    expect(getAiPrivacy()).toBe('manual_confirm'); setAiPrivacy('local_only');
    await expect(callAi('gemini', 'key', 'm', [{ role: 'user', content: 'x' }])).rejects.toThrow(); expect(f).not.toHaveBeenCalled();
  });
  it('keeps the local address in the settings', () => { const s = loadAiSettings(); saveAiSettings({ ...s, provider: 'local', localUrl: 'http://10.0.0.5:1/v1' }); expect(loadAiSettings()).toMatchObject({ provider: 'local', localUrl: 'http://10.0.0.5:1/v1' }); });
  it('masks own profile data and addresses, and restores them after translation', () => {
    const s = 'Max Muster, 70188 Stuttgart, IBAN DE89 3704 0044 0532 0130 00, max@web.de';
    const r = redactForAi(s, ['Max Muster']);
    for (const x of ['Max Muster', '70188', 'DE89', 'max@web.de']) expect(r.redacted).not.toContain(x);
    const m = maskForRoundTrip(s, ['Max Muster']);
    for (const x of ['Max Muster', '70188', 'DE89', 'max@web.de']) expect(m.masked).not.toContain(x);
    expect(m.restore(m.masked)).toBe(s);
  });
});

describe('Stress', () => {
  it('500 cases with 5000 deadlines stay responsive', () => {
    const cases = Array.from({ length: 500 }, (_, i) => ({ id: 'c' + i, title: 'Fall ' + i, type: 'custom', docs: [{ id: 'd' + i, name: 'n', role: 'in', dateISO: '2026-12-01' }], deadlines: Array.from({ length: 10 }, (_, j) => ({ id: i + '-' + j, iso: addDaysISO('2026-12-01', j), label: 'Frist', done: false })) }));
    st.setItem(C.CASES_KEY, JSON.stringify(cases));
    const t0 = performance.now();
    const d = buildDashboard({ cases: C.loadCases() }, NOW);
    expect(d.deadlines).toHaveLength(5000); expect(performance.now() - t0).toBeLessThan(1500);
  });
  it('translates a 60-page PDF', async () => {
    const r = await translatePdfLayout(await letterPdf(60), { translate: async a => a.map(t => glossaryTranslate(t, 'en')), fonts });
    expect(r).toMatchObject({ pages: 60, translated: 120, overflow: [] });
  }, 40_000);
  it('reports a full storage instead of losing data', () => { st.setItem = () => { throw new Error('QuotaExceeded'); }; expect(() => C.createCase({ title: 'x' })).toThrow(t71('storageFull')); });
});
