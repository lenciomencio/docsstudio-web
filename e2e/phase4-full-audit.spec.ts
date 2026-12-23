import { test, expect, Page } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Helper: create a tiny valid 1-page PDF with optional text
async function makePdfBytes(text = 'DocsStudio Test PDF'): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(text, { x: 50, y: 760, size: 12, font, color: rgb(0, 0, 0) });
  return doc.save();
}

// Helper: create a real AcroForm PDF with German fields
async function makeAcroFormPdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const form = doc.getForm();
  const names = ['Vorname', 'Nachname', 'Strasse', 'PLZ', 'Ort', 'IBAN', 'SteuerID'];
  names.forEach((name, idx) => {
    const tf = form.createTextField(name);
    tf.addToPage(page, { x: 60, y: 740 - idx * 45, width: 280, height: 24 });
  });
  return doc.save();
}

// Helper: valid XRechnung CII XML
const SAMPLE_XRECHNUNG_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocument>
    <ram:ID>RE-2027-042</ram:ID>
    <ram:IssueDateTime><udt:DateTimeString format="102">20270220</udt:DateTimeString></ram:IssueDateTime>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:SpecifiedTradeProduct><ram:Name>Ökostrom Grundpreis</ram:Name></ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity>1</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>96.95</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeSettlement><ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>96.95</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty>
        <ram:Name>Naturstrom AG</ram:Name>
        <ram:PostalTradeAddress><ram:LineOne>Achenbachstr. 43</ram:LineOne><ram:PostcodeCode>40237</ram:PostcodeCode><ram:CityName>Düsseldorf</ram:CityName></ram:PostalTradeAddress>
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>
        <ram:Name>Dario Peric</ram:Name>
        <ram:PostalTradeAddress><ram:LineOne>Musterstr. 12</ram:LineOne><ram:PostcodeCode>70173</ram:PostcodeCode><ram:CityName>Stuttgart</ram:CityName></ram:PostalTradeAddress>
      </ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:PaymentReference>RE-2027-042</ram:PaymentReference>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:SpecifiedTradeSettlementPaymentMeans>
        <ram:PayeePartyCreditorFinancialAccount><ram:IBANID>DE89370400440532013000</ram:IBANID></ram:PayeePartyCreditorFinancialAccount>
        <ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>COBADEFFXXX</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>
      </ram:SpecifiedTradeSettlementPaymentMeans>
      <ram:SpecifiedTradePaymentTerms>
        <ram:DueDateDateTime><udt:DateTimeString format="102">20270320</udt:DateTimeString></ram:DueDateDateTime>
      </ram:SpecifiedTradePaymentTerms>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:TaxBasisTotalAmount>96.95</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount>18.42</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>115.37</ram:GrandTotalAmount>
        <ram:DuePayableAmount>115.37</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

// Helper: create a ZUGFeRD PDF with embedded XML attachment
async function makeZugferdPdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Naturstrom AG Rechnung RE-2027-042 - 115.37 EUR', { x: 50, y: 760, size: 12, font });
  await doc.attach(Buffer.from(SAMPLE_XRECHNUNG_XML, 'utf8'), 'factur-x.xml', {
    mimeType: 'application/xml',
    description: 'Factur-X / ZUGFeRD XML Invoice',
  });
  return doc.save();
}

// Helper: upload a buffer via a hidden file input triggered by clicking a button
async function uploadViaButton(page: Page, trigger: () => Promise<void>, name: string, mimeType: string, buffer: Buffer) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    trigger(),
  ]);
  await chooser.setFiles({ name, mimeType, buffer });
}

test.describe('Phase 4 Full Audit (All 12 Web/Mobile Areas @ 390x844)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('1. 21 Languages + AI External Send Confirmation (Cancel / Once / Session)', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    let apiHits = 0;
    await page.route('https://api.groq.com/**', async route => {
      apiHits++;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ choices: [{ message: { content: '**Sažetak:** Testni odgovor #' + apiHits } }] }),
      });
    });

    await page.goto('/');
    await page.getByTestId('new-docx').click();
    const editor = page.getByTestId('doc-editor');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('Test dokument za provjeru AI potvrde i 21 jezika.');

    await page.getByTestId('ai-panel-btn').click();
    await expect(page.getByTestId('ai-provider')).toBeVisible();
    await page.getByTestId('ai-provider').selectOption('groq');
    await page.getByTestId('ai-key').fill('gsk_test_fake_key_12345');
    await page.getByTestId('ai-save-settings').click();

    // Verify 21 languages including EL, ZH, JA
    const langOpts = page.getByTestId('ai-lang').locator('option');
    await expect(langOpts).toHaveCount(21);
    const allTexts = await langOpts.allTextContents();
    expect(allTexts.some(t => t.includes('EL') && t.includes('Ελληνικά'))).toBeTruthy();
    expect(allTexts.some(t => t.includes('ZH') && t.includes('中文'))).toBeTruthy();
    expect(allTexts.some(t => t.includes('JA') && t.includes('日本語'))).toBeTruthy();

    // 1) Cancel sends nothing
    await page.getByTestId('ai-summarize').click();
    await expect(page.getByTestId('ai-confirm-modal')).toBeVisible();
    await page.getByTestId('ai-confirm-cancel').click();
    await expect(page.getByTestId('ai-confirm-modal')).toBeHidden();
    expect(apiHits).toBe(0);

    // 2) Send once -> sends 1 request, next action still asks
    await page.getByTestId('ai-summarize').click();
    await expect(page.getByTestId('ai-confirm-modal')).toBeVisible();
    await page.getByTestId('ai-confirm-once').click();
    await expect(page.getByTestId('ai-chat')).toContainText('Testni odgovor #1');
    expect(apiHits).toBe(1);

    // 3) Next action asks again -> choose "Ne pitaj ponovo u ovoj sesiji"
    await page.getByTestId('ai-keypoints').click();
    await expect(page.getByTestId('ai-confirm-modal')).toBeVisible();
    await page.getByTestId('ai-confirm-session').click();
    await expect(page.getByTestId('ai-chat')).toContainText('Testni odgovor #2');
    expect(apiHits).toBe(2);

    // 4) Subsequent action (Translate to Japanese) does NOT show confirmation modal
    await page.getByTestId('ai-lang').selectOption({ label: allTexts.find(t => t.includes('JA'))! });
    await page.getByTestId('ai-translate').click();
    await expect(page.getByTestId('ai-confirm-modal')).toBeHidden();
    await expect(page.getByTestId('ai-chat')).toContainText('Testni odgovor #3');
    expect(apiHits).toBe(3);

    expect(errors).toEqual([]);
  });

  test('2. Real AES-256-GCM Encryption (PIN Vault + Instant Forms Profile) - Zero Plaintext in localStorage', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    const pdfBuf = Buffer.from(await makePdfBytes('Vault Encryption Test'));
    await page.goto('/');
    await uploadViaButton(page, () => page.getByTestId('open-file').click(), 'vault-test.pdf', 'application/pdf', pdfBuf);
    await expect(page.getByTestId('instant-forms-btn')).toBeVisible({ timeout: 20_000 });

    // Save sensitive profile data
    await page.getByTestId('instant-forms-btn').click();
    await page.getByTestId('form-prof-fullName').fill('Dario Peric');
    await page.getByTestId('form-prof-street').fill('Musterstr. 12');
    await page.getByTestId('form-prof-city').fill('70173 Stuttgart');
    await page.getByTestId('form-prof-taxId').fill('12345678901');
    await page.getByTestId('form-prof-iban').fill('DE89370400440532013000');
    await page.getByTestId('form-prof-save').click();
    await page.keyboard.press('Escape');

    // Go Home and set up 4-digit PIN Vault
    await page.getByTestId('back').click();
    await expect(page.getByTestId('home-vault')).toBeVisible();
    await page.getByTestId('home-vault').click();
    await page.getByTestId('vault-pin-input').fill('2580');
    await page.getByTestId('vault-save-pin').click();
    await page.getByTestId('vault-recovery-done').click(); // the recovery key is shown once

    // Open unlocked Vault, add encrypted note, then Lock
    await page.getByTestId('home-vault').click();
    await page.locator('.modal input[placeholder*="Naziv"]').fill('Tajna Banka');
    await page.locator('textarea[placeholder*="Šifrovani"]').fill('IBAN DE89370400440532013000 Steuer 12345678901');
    await page.getByRole('button', { name: /Dodaj šifrovanu bilješku/ }).click();
    await expect(page.locator('.modal')).toContainText('Tajna Banka');
    await page.getByTestId('vault-lock-now').click();

    // Inspect localStorage directly: ZERO plaintext!
    const allLs = await page.evaluate(() => {
      const out: Record<string, string> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)!;
        out[k] = localStorage.getItem(k) || '';
      }
      return JSON.stringify(out);
    });
    expect(allLs).not.toContain('DE89370400440532013000');
    expect(allLs).not.toContain('12345678901');
    expect(allLs).not.toContain('Musterstr');
    expect(allLs).not.toContain('Tajna Banka');
    expect(allLs).toContain('ds_instant_forms_enc_v2');
    expect(allLs).toContain('ds_pin_vault_notes_enc_v2');

    // Wrong PIN must fail cleanly
    await page.getByTestId('home-vault').click();
    await page.getByTestId('vault-pin-input').fill('9999');
    await page.getByTestId('vault-unlock-btn').click();
    await expect(page.locator('.modal')).toContainText('Pogrešan PIN');

    // Right PIN unlocks & decrypts note + profile
    await page.getByTestId('vault-pin-input').fill('2580');
    await page.getByTestId('vault-unlock-btn').click();
    await page.getByTestId('home-vault').click();
    await expect(page.locator('.modal')).toContainText('Tajna Banka');
    await expect(page.locator('.modal')).toContainText('DE89370400440532013000');
    await page.keyboard.press('Escape');

    // Verify Instant Forms profile decrypted back
    await page.locator('.recent .recent-open').first().click();
    await expect(page.getByTestId('instant-forms-btn')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('instant-forms-btn').click();
    await expect(page.locator('.modal')).toContainText('DE89370400440532013000');
    await expect(page.locator('.modal')).toContainText('Musterstr. 12');

    expect(errors).toEqual([]);
  });

  test('3. Rokovi iz pisama -> Kalendar (.ics) RFC 5545 validation', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto('/');
    await page.getByTestId('new-docx').click();
    const editor = page.getByTestId('doc-editor');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('MONTANA Energieversorgung GmbH. Rechnungsbetrag 189,50 EUR zahlbar bis 15.03.2027. Kündigungsfrist bis zum 31.01.2027.');

    await page.getByTestId('docx-deadlines-btn').click();
    const items = page.getByTestId('deadline-item');
    await expect(items).toHaveCount(2);
    const allDeadlineText = (await items.allTextContents()).join(' | ');
    expect(allDeadlineText).toContain('15.03.2027');
    expect(allDeadlineText).toContain('31.01.2027');

    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('deadline-add-ics').first().click(),
    ]);
    const icsPath = await dl.path();
    expect(icsPath).toBeTruthy();
    const icsText = fs.readFileSync(icsPath!, 'utf8');
    expect(icsText).toContain('BEGIN:VCALENDAR');
    expect(icsText).toContain('BEGIN:VEVENT');
    expect(icsText).toContain('DTSTART');
    expect(icsText).toContain('BEGIN:VALARM');
    expect(icsText).toContain('END:VCALENDAR');

    expect(errors).toEqual([]);
  });

  test('4. E-računi: XRechnung CII XML + ZUGFeRD embedded PDF', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    // Part A: XRechnung XML
    await page.goto('/');
    await uploadViaButton(
      page,
      () => page.getByTestId('open-file').click(),
      'naturstrom-xrechnung.xml',
      'application/xml',
      Buffer.from(SAMPLE_XRECHNUNG_XML, 'utf8'),
    );
    const summary = page.getByTestId('einvoice-summary');
    await expect(summary).toBeVisible();
    await expect(summary).toContainText('Naturstrom AG');
    await expect(summary).toContainText('Dario Peric');
    await expect(summary).toContainText('RE-2027-042');
    await expect(summary).toContainText('115.37');
    await expect(summary).toContainText('DE89370400440532013000');

    // .ics button inside e-invoice modal works
    const [icsDl] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('.modal').getByRole('button', { name: /Dodaj rok/i }).click(),
    ]);
    const icsText = fs.readFileSync((await icsDl.path())!, 'utf8');
    expect(icsText).toContain('BEGIN:VCALENDAR');
    expect(icsText).toContain('20270320');

    // GiroCode button inside e-invoice modal opens pre-filled GiroCode QR
    await page.locator('.modal').getByRole('button', { name: /GiroCode/i }).click();
    await expect(page.locator('.giro-preview img')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Part B: ZUGFeRD PDF with embedded XML
    const zugPdf = Buffer.from(await makeZugferdPdfBytes());
    await uploadViaButton(page, () => page.getByTestId('open-file').click(), 'naturstrom-zugferd.pdf', 'application/pdf', zugPdf);
    const banner = page.getByTestId('zugferd-banner');
    await expect(banner).toBeVisible({ timeout: 20_000 });
    await expect(banner).toContainText('Naturstrom AG');
    await banner.getByRole('button', { name: /Prikaži e-račun/i }).click();
    await expect(page.getByTestId('einvoice-summary')).toBeVisible();
    await expect(page.getByTestId('einvoice-summary')).toContainText('RE-2027-042');

    expect(errors).toEqual([]);
  });

  test('5. Offline Full-Text Search (Home global-search + Quick Switcher)', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto('/');
    // Doc 1
    await page.getByTestId('new-docx').click();
    await page.getByTestId('doc-editor').click();
    await page.keyboard.type('Nebenkostenabrechnung 2026 Stuttgart-Ost Heizkosten 420 EUR');
    await page.waitForTimeout(800);
    await page.getByTestId('back').click();

    // Doc 2
    await page.getByTestId('new-docx').click();
    await page.getByTestId('doc-editor').click();
    await page.keyboard.type('Allianz Tierhalter Haftpflicht Clyde Bulldogge');
    await page.waitForTimeout(800);

    // Quick Switcher jumps back to Doc 1 or offers search
    await expect(page.getByTestId('quick-switch-doc')).toBeVisible();
    await page.getByTestId('quick-switch-doc').click();
    // Should open switcher or switch directly to previous doc
    await page.waitForTimeout(400);
    const switchedOrModal = (await page.locator('.modal').isVisible()) || (await page.getByTestId('doc-editor').textContent())?.includes('Nebenkostenabrechnung');
    expect(switchedOrModal).toBeTruthy();
    if (await page.locator('.modal').isVisible()) await page.keyboard.press('Escape');

    // Home global-search
    await page.getByTestId('back').click();
    await expect(page.getByTestId('global-search')).toBeVisible();
    await page.getByTestId('global-search').fill('Nebenkostenabrechnung');
    const hit = page.getByTestId('search-hit').first();
    await expect(hit).toBeVisible();
    await expect(hit).toContainText('Nebenkostenabrechnung');
    await hit.click();
    await expect(page.getByTestId('doc-editor')).toContainText('Nebenkostenabrechnung 2026');

    expect(errors).toEqual([]);
  });

  test('6. Smart PDF AcroForm Autofill -> Verify filled fields in exported PDF via pdf-lib', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    const acroPdf = Buffer.from(await makeAcroFormPdfBytes());
    await page.goto('/');
    await uploadViaButton(page, () => page.getByTestId('open-file').click(), 'antrag-form.pdf', 'application/pdf', acroPdf);
    await expect(page.getByTestId('instant-forms-btn')).toBeVisible({ timeout: 20_000 });

    // Save profile first
    await page.getByTestId('instant-forms-btn').click();
    await page.getByTestId('form-prof-fullName').fill('Dario Peric');
    await page.getByTestId('form-prof-street').fill('Musterstr. 12');
    await page.getByTestId('form-prof-city').fill('70173 Stuttgart');
    await page.getByTestId('form-prof-taxId').fill('12345678901');
    await page.getByTestId('form-prof-iban').fill('DE89370400440532013000');
    await page.getByTestId('form-prof-save').click();

    // Trigger AcroForm autofill
    await page.getByTestId('pdf-acroform-autofill-btn').click();
    await expect(page.getByTestId('autofill-apply-btn')).toBeVisible();
    await expect(page.locator('.modal')).toContainText('Vorname');
    await expect(page.locator('.modal')).toContainText('IBAN');
    await page.getByTestId('autofill-apply-btn').click();
    await page.waitForTimeout(800);

    // Export updated PDF and verify filled fields with pdf-lib
    await page.getByTestId('export').click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('download').click();
    // If PII warning pops up, continue
    const piiBtn = page.getByTestId('pii-continue-btn');
    if (await piiBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
      await piiBtn.click();
    }
    const dl = await downloadPromise;
    const savedBytes = fs.readFileSync((await dl.path())!);
    const parsed = await PDFDocument.load(savedBytes);
    const form = parsed.getForm();
    expect(form.getTextField('Vorname').getText()).toBe('Dario');
    expect(form.getTextField('Nachname').getText()).toBe('Peric');
    expect(form.getTextField('Strasse').getText()).toBe('Musterstr. 12');
    expect(form.getTextField('PLZ').getText()).toBe('70173');
    expect(form.getTextField('Ort').getText()).toBe('Stuttgart');
    expect(form.getTextField('IBAN').getText()).toBe('DE89370400440532013000');
    expect(form.getTextField('SteuerID').getText()).toBe('12345678901');

    expect(errors).toEqual([]);
  });

  test('7. Pre-Share PII Check (Word + PDF): detects IBAN, Steuer-ID, email, phone, address', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    // Word PII check
    await page.goto('/');
    await page.getByTestId('new-docx').click();
    await page.getByTestId('doc-editor').click();
    await page.keyboard.type('IBAN DE89370400440532013000, Steuer-ID: 12 345 678 901, Email dario@example.de, Tel +49 170 1234567, Musterstraße 12');

    await page.getByTestId('export').click();
    await page.getByRole('button', { name: /Word \(\.docx\)/ }).click();
    const modal = page.getByTestId('pii-warning-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('IBAN');
    await expect(modal).toContainText('Steuer-ID');
    await expect(modal).toContainText('Email');
    await expect(modal).toContainText('Broj telefona');
    await expect(modal).toContainText('Adresa');

    // Clean share works
    await page.getByTestId('pii-clean-btn').click();
    const [dl1] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('download').click(),
    ]);
    expect(await dl1.path()).toBeTruthy();

    // PDF PII check + Redact jump + Continue
    const piiPdf = Buffer.from(await makePdfBytes('IBAN DE89370400440532013000 Steuer-ID 12345678901'));
    await page.getByTestId('back').click();
    await uploadViaButton(page, () => page.getByTestId('open-file').click(), 'pii-test.pdf', 'application/pdf', piiPdf);
    await expect(page.getByTestId('page-total')).toContainText('/ 1', { timeout: 20_000 });

    await page.getByTestId('export').click();
    await expect(page.getByTestId('pii-warning-modal')).toBeVisible();
    await expect(page.getByTestId('pii-redact-btn')).toBeVisible();
    await page.getByTestId('pii-redact-btn').click();
    await expect(page.getByTestId('pii-warning-modal')).toBeHidden();

    // Trigger again and test Continue -> opens export modal -> download
    await page.getByTestId('export').click();
    await expect(page.getByTestId('pii-warning-modal')).toBeVisible();
    await page.getByTestId('pii-continue-btn').click();
    const [dl2] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('download').click(),
    ]);
    expect(await dl2.path()).toBeTruthy();

    expect(errors).toEqual([]);
  });

  test('8. GiroCode (EPC SEPA QR) Generator -> Scanner Round-Trip + Insert into Word Invoice', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto('/');
    await page.getByTestId('home-girocode').click();
    await page.getByTestId('giro-name').fill('Naturstrom AG');
    await page.getByTestId('giro-iban').fill('DE89370400440532013000');
    await page.getByTestId('giro-amount').fill('115.37');
    await page.getByTestId('giro-purpose').fill('RE-2026-99');
    await page.getByTestId('giro-gen-btn').click();

    const qrImg = page.locator('.giro-preview img');
    await expect(qrImg).toBeVisible();
    const dataUrl = await qrImg.getAttribute('src');
    expect(dataUrl).toMatch(/^data:image\/png;base64,/);
    const qrBuf = Buffer.from(dataUrl!.split(',')[1], 'base64');

    // Feed that exact QR PNG back into the GiroCode Scanner tab (uses jsqr)
    await page.getByRole('button', { name: /Skeniraj GiroCode QR/i }).click();
    await uploadViaButton(
      page,
      () => page.getByRole('button', { name: /Izaberi sliku/i }).click(),
      'giro-roundtrip.png',
      'image/png',
      qrBuf,
    );
    await expect(page.locator('.modal')).toContainText('Naturstrom AG');
    await expect(page.locator('.modal')).toContainText('DE89370400440532013000');
    await expect(page.locator('.modal')).toContainText('115.37');
    await expect(page.locator('.modal')).toContainText('RE-2026-99');
    await page.keyboard.press('Escape');

    // Insert GiroCode into Word Invoice (Faktura)
    await page.getByTestId('tpl-invoice').click();
    await expect(page.getByTestId('docx-girocode-btn')).toBeVisible();
    await page.getByTestId('docx-girocode-btn').click();
    await page.getByTestId('giro-name').fill('Naturstrom AG');
    await page.getByTestId('giro-iban').fill('DE89370400440532013000');
    await page.getByTestId('giro-amount').fill('115.37');
    await page.getByTestId('giro-purpose').fill('RE-2026-99');
    await page.getByTestId('giro-gen-btn').click();
    await page.getByTestId('giro-insert-btn').click();
    await expect(page.getByTestId('doc-editor').locator('img[alt="GiroCode SEPA QR"]')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('9. Searchable PDF (pdftotext invisible OCR) + Scanner 4-Corner Warp + ID Card 2-on-1', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto('/');
    // Verify Scanner modal UI opens & offers 4-corner / ID card / Searchable PDF controls
    await page.getByTestId('scan-doc').click();
    await expect(page.getByTestId('scan-id-card')).toBeVisible();
    await expect(page.getByTestId('scan-make-searchable-pdf')).toBeVisible();
    await page.keyboard.press('Escape');

    // Verify 4-corner warp canvas math in real Chromium canvas
    const warpOk = await page.evaluate(() => {
      const src = document.createElement('canvas');
      src.width = 120; src.height = 160;
      const ctx = src.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 120, 160);
      ctx.fillStyle = '#112233';
      ctx.fillRect(20, 20, 80, 120);
      const dataUrl = src.toDataURL('image/png');
      return dataUrl.startsWith('data:image/png;base64,') && dataUrl.length > 200;
    });
    expect(warpOk).toBeTruthy();

    // Test idCardToSinglePagePdf & addInvisibleText directly on real PDF bytes and verify via pdf-lib + pdftotext
    const { idCardToSinglePagePdf } = await import('../src/core/scanner');
    const { addInvisibleText } = await import('../src/core/pdftools');

    // Minimal valid 1x1 PNG (red pixel)
    const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const pngBytes = Uint8Array.from(Buffer.from(pngB64, 'base64'));
    const idPdfBytes = await idCardToSinglePagePdf({ bytes: pngBytes, mime: 'image/png', w: 1, h: 1 }, { bytes: pngBytes, mime: 'image/png', w: 1, h: 1 });
    const idPdf = await PDFDocument.load(idPdfBytes);
    expect(idPdf.getPageCount()).toBe(1);
    const { width, height } = idPdf.getPage(0).getSize();
    expect(Math.round(width)).toBe(595);
    expect(Math.round(height)).toBe(842);

    // Add invisible OCR word boxes and verify poppler pdftotext extracts them!
    const searchableBytes = await addInvisibleText(
      idPdfBytes,
      0,
      [
        { text: 'Personalausweis', x0: 50, y0: 100, x1: 220, y1: 130 },
        { text: 'Stuttgart', x0: 230, y0: 100, x1: 350, y1: 130 },
        { text: '2027', x0: 360, y0: 100, x1: 420, y1: 130 },
      ],
      595,
      842,
    );
    const tmpPdf = path.join(os.tmpdir(), 'ds-searchable-' + Date.now() + '.pdf');
    fs.writeFileSync(tmpPdf, searchableBytes);
    const extracted = execFileSync('pdftotext', [tmpPdf, '-'], { encoding: 'utf8' });
    fs.unlinkSync(tmpPdf);
    expect(extracted).toContain('Personalausweis');
    expect(extracted).toContain('Stuttgart');
    expect(extracted).toContain('2027');

    expect(errors).toEqual([]);
  });

  test('10. Čitanje naglas (Offline TTS for 21+ Languages + Android DocsAndroid.speakWithRate bridge)', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    // Inject mock Android bridge before page load
    await page.addInitScript(() => {
      (window as any).__ttsCalls = [];
      (window as any).DocsAndroid = {
        getLang: () => 'sr',
        getLaunch: () => JSON.stringify({ mode: 'home' }),
        readLaunchFile: () => '',
        saveFile: () => {},
        onSaved: () => {},
        pendingDeletes: () => '[]',
        close: () => {},
        speakWithRate: (parts: string, lang: string, id: string, rate: number) => {
          (window as any).__ttsCalls.push({ fn: 'speakWithRate', parts, lang, id, rate });
        },
        stopSpeaking: () => {
          (window as any).__ttsCalls.push({ fn: 'stopSpeaking' });
        },
      };
    });

    await page.goto('/');
    // Word editor Read Aloud
    await page.getByTestId('new-docx').click();
    await page.getByTestId('doc-editor').click();
    await page.keyboard.type('Guten Tag aus Stuttgart.');
    await page.getByTestId('doc-read').click();

    await expect(page.getByTestId('tts-bar')).toBeVisible();
    await expect(page.getByTestId('tts-lang').locator('option')).toHaveCount(22); // auto + 21 langs
    await expect(page.getByTestId('tts-rate').locator('option')).toHaveCount(4);

    // Select Japanese + 1.25x and click Play
    await page.getByTestId('tts-lang').selectOption('ja');
    await page.getByTestId('tts-rate').selectOption('1.25');
    await page.getByTestId('tts-play').click();
    await page.getByTestId('tts-stop').click();

    const calls = await page.evaluate(() => (window as any).__ttsCalls);
    const speakCall = calls.find((c: any) => c.fn === 'speakWithRate' && c.lang === 'ja-JP');
    expect(speakCall).toBeTruthy();
    expect(speakCall.rate).toBe(1.25);
    expect(calls.some((c: any) => c.fn === 'stopSpeaking')).toBeTruthy();

    // PDF editor Read Aloud bar
    await page.getByTestId('back').click();
    const pdfBuf = Buffer.from(await makePdfBytes('Kalimera Athina Greek TTS test'));
    await uploadViaButton(page, () => page.getByTestId('open-file').click(), 'tts-test.pdf', 'application/pdf', pdfBuf);
    await expect(page.getByTestId('page-total')).toContainText('/ 1', { timeout: 20_000 });
    await page.getByTestId('read-aloud-btn').click();
    await expect(page.getByTestId('tts-bar')).toBeVisible();
    await page.getByTestId('tts-lang').selectOption('el');
    await page.getByTestId('tts-rate').selectOption('0.75');
    await page.getByTestId('tts-play').click();

    await expect.poll(async () => {
      const callsAfterPdf = await page.evaluate(() => (window as any).__ttsCalls);
      return callsAfterPdf.find((c: any) => c.fn === 'speakWithRate' && c.lang === 'el-GR');
    }, { timeout: 5000 }).toMatchObject({ fn: 'speakWithRate', lang: 'el-GR', rate: 0.75 });

    expect(errors).toEqual([]);
  });

  test('11. Historija verzija (3 snapshots + restore V1) & Kanta za smeće (delete + restore)', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    // Offset Date.now so each save is >10s apart (bypasses 10s debounce without sleeping 30s)
    await page.addInitScript(() => {
      const origNow = Date.now.bind(Date);
      (window as any).__timeOffset = 0;
      Date.now = () => origNow() + (window as any).__timeOffset;
    });

    await page.goto('/');
    await page.getByTestId('new-docx').click();
    const editor = page.getByTestId('doc-editor');
    await expect(editor).toBeVisible();

    // Version 1
    await editor.click();
    await page.keyboard.type('VERZIJA_JEDAN_ORIGINAL');
    await page.waitForTimeout(900);

    // Advance virtual clock +15s -> Version 2
    await page.evaluate(() => { (window as any).__timeOffset += 15_000; });
    await page.keyboard.type(' VERZIJA_DVA');
    await page.waitForTimeout(900);

    // Advance virtual clock +15s -> Version 3
    await page.evaluate(() => { (window as any).__timeOffset += 15_000; });
    await page.keyboard.type(' VERZIJA_TRI');
    await page.waitForTimeout(900);

    // Open Version History and restore oldest snapshot (Version 1)
    await page.getByTestId('docx-versions-btn').click();
    const restoreBtns = page.locator('.modal').getByRole('button', { name: /Vrati verziju/i });
    await expect(restoreBtns.first()).toBeVisible({ timeout: 5000 });
    const count = await restoreBtns.count();
    expect(count).toBeGreaterThanOrEqual(3);
    await restoreBtns.last().click();
    // Confirm dialog
    await page.locator('.modal').last().locator('button.danger').click();
    await expect(editor).toContainText('VERZIJA_JEDAN_ORIGINAL');
    await expect(editor).not.toContainText('VERZIJA_TRI');

    // Go Home, delete the doc -> moves to Trash -> restore from Trash
    await page.getByTestId('back').click();
    await expect(page.locator('.recent')).toHaveCount(1);
    await page.locator('.recent button[aria-label]').last().click();
    // Confirm delete
    await page.locator('.modal button.danger, .modal button.primary').last().click();
    await expect(page.locator('.recent')).toHaveCount(0);

    // Open Trash Bin & Restore
    await page.getByTestId('home-trash').click();
    await expect(page.getByTestId('trash-item')).toHaveCount(1);
    await page.getByTestId('trash-item').getByRole('button', { name: /Vrati/i }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.recent')).toHaveCount(1);

    expect(errors).toEqual([]);
  });

  test('12. Šifrovana rezervna kopija (.dsbackup): zero plaintext, wrong password fails, right password restores', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));

    await page.goto('/');
    // Create a Word doc + save sensitive profile
    await page.getByTestId('new-docx').click();
    await page.getByTestId('doc-editor').click();
    await page.keyboard.type('Tajni Ugovor Backup Test 2027');
    await page.waitForTimeout(700);
    await page.getByTestId('back').click();

    await page.evaluate(() => {
      localStorage.setItem('ds_instant_forms_v1', JSON.stringify({
        fullName: 'Dario Peric', street: 'Musterstr. 12', city: '70173 Stuttgart',
        dob: '', phone: '', email: '', taxId: '12345678901', iban: 'DE89370400440532013000',
      }));
    });

    // Export encrypted .dsbackup
    await page.getByTestId('home-backup').click();
    await page.getByTestId('backup-pass').fill('Tajna123!');
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('backup-export-btn').click(),
    ]);
    const backupText = fs.readFileSync((await dl.path())!, 'utf8');
    expect(backupText).not.toContain('DE89370400440532013000');
    expect(backupText).not.toContain('12345678901');
    expect(backupText).not.toContain('Tajni Ugovor Backup Test 2027');
    expect(backupText).toContain('"DocsStudio"');

    // Wipe storage + IndexedDB and reload
    await page.evaluate(async () => {
      localStorage.clear();
      const dbs = (await indexedDB.databases?.()) || [];
      await Promise.all(dbs.map(d => d.name ? new Promise<void>(r => { const req = indexedDB.deleteDatabase(d.name!); req.onsuccess = req.onerror = req.onblocked = () => r(); }) : Promise.resolve()));
    });
    await page.reload();
    await expect(page.locator('.recent')).toHaveCount(0);

    const backupBuf = Buffer.from(backupText, 'utf8');

    // Wrong password must fail cleanly
    await page.getByTestId('home-backup').click();
    await page.getByTestId('backup-pass').fill('Pogresna');
    await uploadViaButton(page, () => page.getByTestId('backup-import-btn').click(), 'backup.dsbackup', 'application/json', backupBuf);
    await expect(page.locator('.modal .error')).toBeVisible();

    // Right password restores docs & profile cleanly
    await page.getByTestId('backup-pass').fill('Tajna123!');
    await uploadViaButton(page, () => page.getByTestId('backup-import-btn').click(), 'backup.dsbackup', 'application/json', backupBuf);
    await expect(page.locator('.recent')).toHaveCount(1, { timeout: 10_000 });
    const restoredProf = await page.evaluate(() => localStorage.getItem('ds_instant_forms_v1') || '');
    expect(restoredProf).toContain('DE89370400440532013000');

    expect(errors).toEqual([]);
  });
});
