import { describe, it, expect, beforeEach } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { encryptJson, decryptJson, isEncryptedBlob } from '../src/utils/crypto';
import { setupVaultPin, verifyVaultPin, lockVaultSession, loadVaultNotes, saveVaultNotes } from '../src/core/vault';
import { FORMS_STORAGE_KEY, FORMS_ENC_STORAGE_KEY, saveFormsProfile, loadFormsProfile, isFormsProfileEncrypted } from '../src/core/forms';
import { extractDeadlines, generateIcs } from '../src/utils/deadlines';
import { parseEInvoiceXml, extractZugferdFromPdf } from '../src/utils/einvoice';
import { buildEpcPayload, parseEpcPayload, generateGiroCodeDataUrl } from '../src/utils/girocode';
import { scanPii } from '../src/utils/piiCheck';
import { matchFormField, inspectPdfFormFields, applyPdfFormAutofill } from '../src/utils/pdfAutofill';
import { indexDocument, searchDocuments, removeFromSearchIndex, clearSearchIndex } from '../src/utils/searchIndex';
import { recordVersion, listVersions, moveToTrash, listTrash, deleteFromTrashPermanently, emptyTrash } from '../src/utils/versions';
import { AI_LANGUAGES } from '../src/ai/panel';
import { TTS_LANGUAGES, guessLang, bcp47 } from '../src/core/tts';

function makeFakeStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

describe('Phase 4: 21 Languages (incl. Greek, Chinese, Japanese) & TTS', () => {
  it('offers all 21 AI translate languages including el, zh, ja', () => {
    expect(AI_LANGUAGES.length).toBe(21);
    const codes = AI_LANGUAGES.map(l => l.code);
    expect(codes).toContain('el');
    expect(codes).toContain('zh');
    expect(codes).toContain('ja');
    expect(codes).toContain('sr');
    expect(codes).toContain('de');
    expect(codes).toContain('en');
  });

  it('supports 21+ languages in TTS with script auto-detection for Greek, Chinese & Japanese', () => {
    expect(TTS_LANGUAGES.length).toBeGreaterThanOrEqual(22);
    expect(guessLang('Καλημέρα, αυτό είναι ένα ελληνικό έγγραφο.', 'sr')).toBe('el');
    expect(guessLang('这是一份中文测试文档，包含重要信息。', 'sr')).toBe('zh');
    expect(guessLang('これは日本語のテスト文書です。よろしくお願いします。', 'sr')).toBe('ja');
    expect(bcp47('el')).toBe('el-GR');
    expect(bcp47('zh')).toBe('zh-CN');
    expect(bcp47('ja')).toBe('ja-JP');
  });
});

describe('Phase 4: Real AES-GCM 256-bit Encryption for Vault & Instant Forms Profile', () => {
  it('encrypts and decrypts JSON with PBKDF2 + AES-GCM and rejects wrong PIN', async () => {
    const blob = await encryptJson({ iban: 'DE89370400440532013000', taxId: '12345678901' }, '2580', 10_000);
    expect(isEncryptedBlob(blob)).toBe(true);
    expect(blob.ct).not.toContain('DE89370400440532013000');
    const out = await decryptJson<{ iban: string; taxId: string }>(blob, '2580');
    expect(out.iban).toBe('DE89370400440532013000');
    await expect(decryptJson(blob, '9999')).rejects.toThrow();
  });

  it('migrates plaintext FormsProfile to AES-GCM encrypted storage on PIN setup and unlocks on PIN verify', async () => {
    const st = makeFakeStorage();
    lockVaultSession();
    saveFormsProfile({
      fullName: 'Dario Peric', street: 'Musterstraße 12', city: '70188 Stuttgart',
      dob: '01.01.1976', phone: '+49170123456', email: 'dario@example.com', taxId: '12345678901', iban: 'DE89370400440532013000',
    }, st);
    expect(st.map.has(FORMS_STORAGE_KEY)).toBe(true);

    await setupVaultPin('4826', st);
    expect(st.map.has(FORMS_STORAGE_KEY)).toBe(false);
    expect(isFormsProfileEncrypted(st)).toBe(true);
    expect(st.map.get(FORMS_ENC_STORAGE_KEY)).not.toContain('DE89370400440532013000');

    await saveVaultNotes([{ id: 'n1', title: 'Bank PIN', body: 'tajna-123', updated: Date.now() }], '4826', st);
    const notes = await loadVaultNotes('4826', st);
    expect(notes[0].body).toBe('tajna-123');

    lockVaultSession();
    expect(loadFormsProfile(st).iban).toBe('');

    expect(await verifyVaultPin('4826', st)).toBe(true);
    expect(loadFormsProfile(st).iban).toBe('DE89370400440532013000');
    lockVaultSession();
  });
});

describe('Phase 4: Deadlines Extractor & RFC 5545 .ics Generator', () => {
  it('extracts German, Serbian & English deadlines with priority and generates valid .ics', () => {
    const text = 'Finanzamt Stuttgart: Bitte zahlen Sie 240 EUR zahlbar bis 15.02.2027. Kündigungsfrist: 2027-03-31.';
    const list = extractDeadlines(text);
    expect(list.length).toBeGreaterThanOrEqual(2);
    expect(list[0].dateISO).toBe('2027-02-15');
    expect(list[0].priority).toBe('high');

    const ics = generateIcs({ title: 'Rok plaćanja: Finanzamt', dateISO: '2027-02-15', docName: 'finanzamt.pdf' });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('DTSTART;VALUE=DATE:20270215');
    expect(ics).toContain('DTEND;VALUE=DATE:20270216');
    expect(ics).toContain('TRIGGER:-P3D');
    expect(ics).toContain('TRIGGER:-P1D');
    expect(ics).toContain('END:VCALENDAR');
  });
});

describe('Phase 4: German E-Invoice Parser (XRechnung CII, UBL & ZUGFeRD PDF)', () => {
  const sampleCii = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">',
    '  <rsm:ExchangedDocument><ram:ID>RE-2026-0042</ram:ID><ram:IssueDateTime><udt:DateTimeString format="102">20261220</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>',
    '  <rsm:SupplyChainTradeTransaction>',
    '    <ram:IncludedSupplyChainTradeLineItem><ram:SpecifiedTradeProduct><ram:Name>Stromtarif Öko</ram:Name></ram:SpecifiedTradeProduct><ram:SpecifiedLineTradeDelivery><ram:BilledQuantity>1</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery><ram:SpecifiedLineTradeSettlement><ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>100.00</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>',
    '    <ram:ApplicableHeaderTradeAgreement><ram:SellerTradeParty><ram:Name>Naturstrom AG</ram:Name></ram:SellerTradeParty><ram:BuyerTradeParty><ram:Name>Dario Peric</ram:Name></ram:BuyerTradeParty></ram:ApplicableHeaderTradeAgreement>',
    '    <ram:ApplicableHeaderTradeSettlement><ram:PaymentReference>KD-998877</ram:PaymentReference><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>',
    '      <ram:SpecifiedTradeSettlementPaymentMeans><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>DE89370400440532013000</ram:IBANID></ram:PayeePartyCreditorFinancialAccount><ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>COBADEFFXXX</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution></ram:SpecifiedTradeSettlementPaymentMeans>',
    '      <ram:SpecifiedTradePaymentTerms><ram:DueDateDateTime><udt:DateTimeString format="102">20270115</udt:DateTimeString></ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>',
    '      <ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:TaxBasisTotalAmount>100.00</ram:TaxBasisTotalAmount><ram:TaxTotalAmount>19.00</ram:TaxTotalAmount><ram:DuePayableAmount>119.00</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>',
    '    </ram:ApplicableHeaderTradeSettlement>',
    '  </rsm:SupplyChainTradeTransaction>',
    '</rsm:CrossIndustryInvoice>',
  ].join('\n');

  const sampleUbl = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">',
    '  <cbc:ID>UBL-2026-88</cbc:ID><cbc:IssueDate>2026-12-22</cbc:IssueDate><cbc:DueDate>2027-01-10</cbc:DueDate><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>',
    '  <cac:AccountingSupplierParty><cac:Party><cac:PartyName><cbc:Name>Montana Energie GmbH</cbc:Name></cac:PartyName></cac:Party></cac:AccountingSupplierParty>',
    '  <cac:AccountingCustomerParty><cac:Party><cac:PartyName><cbc:Name>Dario Peric</cbc:Name></cac:PartyName></cac:Party></cac:AccountingCustomerParty>',
    '  <cac:PaymentMeans><cbc:PaymentID>REF-88</cbc:PaymentID><cac:PayeeFinancialAccount><cbc:ID>DE44500105175407324931</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>',
    '  <cac:LegalMonetaryTotal><cbc:TaxExclusiveAmount>50.00</cbc:TaxExclusiveAmount><cbc:PayableAmount>59.50</cbc:PayableAmount></cac:LegalMonetaryTotal>',
    '</Invoice>',
  ].join('\n');

  it('parses XRechnung CII XML accurately', async () => {
    const inv = await parseEInvoiceXml(sampleCii);
    expect(inv).not.toBeNull();
    expect(inv!.standard).toBe('XRechnung CII');
    expect(inv!.invoiceNumber).toBe('RE-2026-0042');
    expect(inv!.seller.name).toBe('Naturstrom AG');
    expect(inv!.grossAmount).toBe('119.00');
    expect(inv!.dueDate).toBe('2027-01-15');
    expect(inv!.iban).toBe('DE89370400440532013000');
    expect(inv!.items[0].name).toBe('Stromtarif Öko');
  });

  it('parses XRechnung UBL XML accurately', async () => {
    const inv = await parseEInvoiceXml(sampleUbl);
    expect(inv).not.toBeNull();
    expect(inv!.standard).toBe('XRechnung UBL');
    expect(inv!.invoiceNumber).toBe('UBL-2026-88');
    expect(inv!.seller.name).toBe('Montana Energie GmbH');
    expect(inv!.grossAmount).toBe('59.50');
    expect(inv!.dueDate).toBe('2027-01-10');
  });

  it('extracts embedded ZUGFeRD / Factur-X XML from a PDF file', async () => {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage([595, 842]);
    await pdfDoc.attach(new TextEncoder().encode(sampleCii), 'factur-x.xml', { mimeType: 'application/xml' });
    const pdfBytes = await pdfDoc.save();
    const inv = await extractZugferdFromPdf(pdfBytes);
    expect(inv).not.toBeNull();
    expect(inv!.standard).toBe('ZUGFeRD / Factur-X');
    expect(inv!.invoiceNumber).toBe('RE-2026-0042');
    expect(inv!.grossAmount).toBe('119.00');
  });
});

describe('Phase 4: GiroCode (EPC069-12) Generator & Parser', () => {
  it('encodes, parses, and generates a PNG QR data URL for SEPA GiroCode', async () => {
    const payload = buildEpcPayload({
      name: 'Naturstrom AG',
      iban: 'de89 3704 0044 0532 0130 00',
      bic: 'COBADEFFXXX',
      amount: '119,00',
      purpose: 'Rechnung RE-2026-0042',
    });
    expect(payload).toContain('BCD\n002\n1\nSCT\nCOBADEFFXXX\nNaturstrom AG\nDE89370400440532013000\nEUR119.00');
    const parsed = parseEpcPayload(payload);
    expect(parsed).not.toBeNull();
    expect(parsed!.iban).toBe('DE89370400440532013000');
    expect(parsed!.amount).toBe('119.00');
    expect(parsed!.purpose).toBe('Rechnung RE-2026-0042');

    const dataUrl = await generateGiroCodeDataUrl({ name: 'Naturstrom AG', iban: 'DE89370400440532013000', amount: '119.00' });
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });
});

describe('Phase 4: Pre-Share PII Sensitive Data Scanner', () => {
  it('detects IBAN, Steuer-ID, email, phone and German street address', () => {
    const sample = 'Kunde: Dario Peric, Musterstraße 14, 70188 Stuttgart. IBAN: DE89 3704 0044 0532 0130 00. Steuer-ID: 12 345 678 901. Tel: +49 170 9876543, Email: dario@example.de';
    const findings = scanPii(sample);
    const kinds = new Set(findings.map(f => f.kind));
    expect(kinds.has('iban')).toBe(true);
    expect(kinds.has('taxId')).toBe(true);
    expect(kinds.has('email')).toBe(true);
    expect(kinds.has('phone')).toBe(true);
    expect(kinds.has('address')).toBe(true);
  });
});

describe('Phase 4: Smart PDF AcroForm Autofill', () => {
  it('matches German/Serbian/English field names and fills a real AcroForm PDF', async () => {
    const profile = {
      fullName: 'Dario Peric', street: 'Musterstraße 12', city: '70188 Stuttgart',
      dob: '01.01.1976', phone: '+49170111222', email: 'dario@test.de', taxId: '12345678901', iban: 'DE89370400440532013000',
    };
    expect(matchFormField('Vorname', profile)?.value).toBe('Dario');
    expect(matchFormField('Nachname', profile)?.value).toBe('Peric');
    expect(matchFormField('PLZ', profile)?.value).toBe('70188');
    expect(matchFormField('Wohnort', profile)?.value).toBe('Stuttgart');
    expect(matchFormField('IBAN', profile)?.value).toBe('DE89370400440532013000');

    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const form = doc.getForm();
    const fVorname = form.createTextField('Vorname');
    fVorname.addToPage(page, { x: 50, y: 700, width: 150, height: 20 });
    const fIban = form.createTextField('IBAN');
    fIban.addToPage(page, { x: 50, y: 660, width: 200, height: 20 });
    const bytes = await doc.save();

    const inspected = await inspectPdfFormFields(bytes, profile);
    expect(inspected.length).toBe(2);
    expect(inspected.find(f => f.fieldName === 'Vorname')?.suggestedValue).toBe('Dario');

    const filled = await applyPdfFormAutofill(bytes, { Vorname: 'Dario', IBAN: 'DE89370400440532013000' });
    const reloaded = await PDFDocument.load(filled);
    expect(reloaded.getForm().getTextField('Vorname').getText()).toBe('Dario');
    expect(reloaded.getForm().getTextField('IBAN').getText()).toBe('DE89370400440532013000');
  });
});

describe('Phase 4: Offline Full-Text Search Index, Version History & Trash Bin', () => {
  beforeEach(async () => {
    await clearSearchIndex();
    await emptyTrash();
  });

  it('indexes documents including OCR text and finds diacritic-folded matches with page numbers', async () => {
    await indexDocument({
      id: 'doc-montana',
      title: 'Ugovor Struja',
      type: 'pdf',
      tags: ['Ugovor'],
      text: 'MONTANA Energieversorgung Kündigungsfrist 31.12.2026',
      pages: { 1: 'Naslovna strana', 2: 'MONTANA Kündigungsfrist 31.12.2026' },
    });
    const hits = await searchDocuments('kundigungsfrist');
    expect(hits.length).toBe(1);
    expect(hits[0].id).toBe('doc-montana');
    expect(hits[0].page).toBe(2);

    await removeFromSearchIndex('doc-montana');
    expect((await searchDocuments('montana')).length).toBe(0);
  });

  it('tracks version snapshots and soft-deletes to 30-day Trash Bin', async () => {
    const meta = { id: 'doc-v1', name: 'Faktura', type: 'docx' as const, updated: Date.now() };
    await recordVersion(meta, { html: '<p>Verzija 1</p>' });
    const versions = await listVersions('doc-v1');
    expect(versions.length).toBe(1);

    await moveToTrash(meta, { html: '<p>Verzija 1</p>' });
    const trash = await listTrash();
    expect(trash.length).toBe(1);
    expect(trash[0].id).toBe('doc-v1');

    const future = Date.now() + 31 * 86400_000;
    expect((await listTrash(future)).length).toBe(0);
    await deleteFromTrashPermanently('doc-v1');
  });
});
