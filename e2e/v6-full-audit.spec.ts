import { test, expect } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

async function makeGermanPdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setAuthor('Test Behoerde');
  const p1 = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  p1.drawText('Auslaenderbehoerde Stuttgart - Aktenzeichen: ABH-2026-8841', { x: 40, y: 780, size: 12, font, color: rgb(0, 0, 0) });
  p1.drawText('Guten Tag Dario Peric, Kundennummer: 7131062219, 70190 Stuttgart.', { x: 40, y: 755, size: 11, font, color: rgb(0, 0, 0) });
  p1.drawText('Bitte reichen Sie bis zum 25.01.2027 Reisepass, Aufenthaltstitel und Mietvertrag nach.', { x: 40, y: 730, size: 11, font, color: rgb(0, 0, 0) });
  doc.addPage([842, 595]); // blank landscape page to trigger Preflight checks
  return doc.save();
}

test.describe('DocsStudio 6.0 — Full Mobile E2E Audit (390×844)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('1. Home v3.0 Hub renders all 6 modules + Smart Inbox & Fristen Dashboard', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.foot')).toContainText('3.0');
    await expect(page.getByTestId('v6-hub')).toBeVisible();
    await expect(page.getByTestId('home-smart-inbox')).toBeVisible();
    await expect(page.getByTestId('home-behoerden')).toBeVisible();
    await expect(page.getByTestId('home-wallet')).toBeVisible();
    await expect(page.getByTestId('home-bills')).toBeVisible();
    await expect(page.getByTestId('home-arbeitszeit')).toBeVisible();
    await expect(page.getByTestId('home-convert')).toBeVisible();

    // Create a Word letter with a German deadline so Smart Inbox picks it up
    await page.getByTestId('new-docx').click();
    const editor = page.getByTestId('doc-editor');
    await expect(editor).toBeVisible();
    await editor.fill('Finanzamt Stuttgart. Einkommensteuerbescheid. Gesamtbetrag: 310,00 €. Zahlbar bis 18.01.2027.');
    await page.waitForTimeout(800); // allow debounced save + Smart Inbox upsert
    await page.locator('.topbar .back-btn, [aria-label="Nazad"], button:has-text("←")').first().click();

    await expect(page.getByTestId('home-smart-inbox')).toBeVisible();
    await page.getByTestId('home-smart-inbox').click();
    await expect(page.getByTestId('smart-inbox-modal')).toBeVisible();
    await expect(page.getByTestId('inbox-cal-warning')).toBeVisible();
    await expect(page.getByTestId('inbox-item').first()).toContainText('Finanzamt');

    // Switch to Rokovi (Fristen) tab
    await page.getByTestId('inbox-tab-fristen').click();
    await expect(page.getByTestId('fristen-item').first()).toContainText('2027-01-18');
  });

  test('2. Digitalni novčanik adds expiring card & triggers Home alert banner', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('home-wallet').click();
    await expect(page.getByTestId('doc-wallet-modal')).toBeVisible();

    // Date ~25 days from Dec 22, 2026 -> 2027-01-16 (within 30 days)
    await page.getByTestId('wallet-title-in').fill('Aufenthaltstitel Dario');
    await page.getByTestId('wallet-type-sel').selectOption('Aufenthaltstitel');
    await page.getByTestId('wallet-num-in').fill('Y99887766');
    await page.getByTestId('wallet-exp-in').fill('2027-01-16');
    await page.getByTestId('wallet-add-btn').click();

    await expect(page.getByTestId('wallet-card').first()).toContainText('Aufenthaltstitel Dario');
    await expect(page.getByTestId('wallet-ics-btn').first()).toBeVisible();

    // Close modal and verify Home expiry alert banner appears
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('home-wallet-expiry-banner')).toBeVisible();
  });

  test('3. Računi kroz vrijeme logs bills, flags price hike, toggles Paid & scans Duplicates', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('home-bills').click();
    await expect(page.getByTestId('bills-tracker-modal')).toBeVisible();

    await page.getByTestId('bill-vendor-in').fill('MONTANA');
    await page.getByTestId('bill-cat-sel').selectOption('Struja');
    await page.getByTestId('bill-date-in').fill('2026-11-01');
    await page.getByTestId('bill-amount-in').fill('95');
    await page.getByTestId('bill-add-btn').click();

    await page.getByTestId('bill-vendor-in').fill('MONTANA');
    await page.getByTestId('bill-cat-sel').selectOption('Struja');
    await page.getByTestId('bill-date-in').fill('2026-12-01');
    await page.getByTestId('bill-amount-in').fill('116');
    await page.getByTestId('bill-add-btn').click();

    await expect(page.getByTestId('bill-hike-alert')).toContainText('+22.1%');
    const toggleBtn = page.getByTestId('bill-toggle-paid').first();
    await expect(toggleBtn).toContainText('Neplaćeno');
    await toggleBtn.click();
    await expect(page.getByTestId('bill-toggle-paid').first()).toContainText('Plaćeno');

    await page.getByTestId('bills-tab-dupes').click();
    await expect(page.getByTestId('dupes-empty')).toBeVisible();
  });

  test('4. Arbeitszeit-Modul logs overnight shift (22:00-06:00) & compares with Lohnabrechnung', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('home-arbeitszeit').click();
    await expect(page.getByTestId('arbeitszeit-modal')).toBeVisible();

    await page.getByTestId('az-date-in').fill('2026-12-10');
    await page.getByTestId('az-start-in').fill('22:00');
    await page.getByTestId('az-end-in').fill('06:00');
    await page.getByTestId('az-break-in').fill('30');
    await page.getByTestId('az-type-sel').selectOption('nocna');
    await page.getByTestId('az-add-btn').click();

    await expect(page.getByTestId('az-shift-row').first()).toContainText('7.5h');
    await expect(page.getByTestId('az-kpis')).toContainText('7.5 h');

    await page.getByTestId('az-rep-total').fill('6');
    await page.getByTestId('az-rep-night').fill('6');
    await page.getByTestId('az-rep-ot').fill('0');
    await page.getByTestId('az-compare-btn').click();
    await expect(page.getByTestId('az-diff-result')).toContainText('+1.5h');
  });

  test('5. Convert Center renders all offline conversion routes', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('home-convert').click();
    await expect(page.getByTestId('convert-center-modal')).toBeVisible();
    await expect(page.getByTestId('convert-txt-pdf')).toBeVisible();
    await expect(page.getByTestId('convert-docx-pdf')).toBeVisible();
    await expect(page.getByTestId('convert-xlsx-csv')).toBeVisible();
    await expect(page.getByTestId('convert-xml-pdf')).toBeVisible();
    await expect(page.getByTestId('convert-img-pdf')).toBeVisible();
  });

  test('6. PDF Editor: Behörden-Assistent 2.0, Preflight Check & .tts-bar NEVER overlaps .bottombar', async ({ page }) => {
    await page.goto('/');
    const pdfBytes = await makeGermanPdfBytes();
    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.getByTestId('open-file').click();
    const chooser = await fileChooserPromise;
    await chooser.setFiles({
      name: 'ABH_Brief.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(pdfBytes),
    });

    await expect(page.getByTestId('pdf-behoerden-btn')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('text-layer').first()).toContainText('ABH-2026-8841', { timeout: 10000 });

    // 6a. Behörden-Assistent 2.0 from PDF
    await page.getByTestId('pdf-behoerden-btn').click();
    await expect(page.getByTestId('behoerden-modal')).toBeVisible();
    await expect(page.getByTestId('behoerden-reply-text')).toHaveValue(/ABH-2026-8841/);
    await page.keyboard.press('Escape');

    // 6b. PDF Preflight Quality Check
    await page.getByTestId('pdf-preflight-btn').click();
    await expect(page.getByTestId('pdf-preflight-modal')).toBeVisible();
    await expect(page.getByTestId('pdf-preflight-modal')).toContainText('Miješana orijentacija');
    await expect(page.getByTestId('pdf-preflight-modal')).toContainText('skriveni metapodaci');
    await page.keyboard.press('Escape');

    // 6c. Open floating .tts-bar and verify it sits cleanly ABOVE .bottombar (zero overlap!)
    await page.locator('[data-testid="pdf-tts-btn"], button[title*="naglas"], button:has-text("🔊")').first().click();
    const ttsBar = page.getByTestId('tts-bar');
    const bottomBar = page.locator('.bottombar');
    await expect(ttsBar).toBeVisible();
    await expect(bottomBar).toBeVisible();
    const ttsBox = await ttsBar.boundingBox();
    const botBox = await bottomBar.boundingBox();
    expect(ttsBox).not.toBeNull();
    expect(botBox).not.toBeNull();
    // ttsBar bottom edge must be <= bottomBar top edge!
    expect(ttsBox!.y + ttsBox!.height).toBeLessThanOrEqual(botBox!.y + 1);
  });

  for (const [lang, expected] of [
    ['en', ['PDF tools', 'Compare documents', 'Vault', 'Trash', 'Encrypted backup', 'Document wallet', 'Bills over time', 'Work hours', 'Smart Inbox & Deadlines']],
    ['de', ['PDF-Werkzeuge', 'Dokumente vergleichen', 'Tresor', 'Papierkorb', 'Verschlüsselte Sicherung', 'Dokumenten-Wallet', 'Rechnungen im Zeitverlauf', 'Arbeitszeit', 'Smart Inbox & Fristen']],
  ] as const) {
    test('7. i18n: Home in ' + lang + ' has no hardcoded Serbian 6.0 labels', async ({ page }) => {
      await page.goto('/');
      await page.getByTestId('lang-select').selectOption(lang);
      const home = page.locator('.home');
      for (const e of expected) await expect(home).toContainText(e);
      const pills = await page.locator('.tag-pill').allInnerTexts();
      expect(pills).not.toContain('Sve');
      const overflow = await page.locator('.v6-hub-btn').evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.textContent));
      expect(overflow).toEqual([]);
      const txt = (await page.evaluate(() => document.body.innerText)) + ' ' + (await page.getByTestId('global-search').getAttribute('placeholder'));
      for (const bad of ['Faktura / Račun', 'Spremna tabela', 'Osnovna struktura', 'Zvanično pismo', 'Mjesečni budžet', 'Evidencija troškova', 'Praćenje dnevnih', 'Porez', 'Zdravlje', 'Ugovor', 'PDF alati', 'Uporedi dokumente', 'Sef (AES', 'Kanta za smeće', 'Šifrovana kopija', 'Wi-Fi prenos', 'Pretraži sadržaj', 'Digitalni novčanik', 'Računi kroz vrijeme', 'Šabloni', 'Radni sati']) expect(txt).not.toContain(bad);
    });
  }
});
