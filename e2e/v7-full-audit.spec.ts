import { test, expect } from '@playwright/test';

const FORBIDDEN_SERBIAN = [
  'Potrebna akcija',
  'Čeka odgovor',
  'Plaćeno',
  'Završeno',
  'Arhivirano',
  'Dodaj račun',
  'Dodaj smjenu',
  'Dodaj karticu',
  'Nema unijetih',
  'Pretraži sadržaj',
  'Faktura',
  'Ugovor',
  'Porez',
  'Zdravlje',
  'Sef',
  'Kanta za smeće',
  'Šifrovana kopija',
];

test.describe('DocsStudio 7.0 Full E2E Audit (390x844 mobile)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('1. Vault 2.0: Recovery Key setup, forgot-PIN recovery & auto-lock selector', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('home-vault').click();
    await page.getByTestId('vault-pin-input').fill('2580');
    await page.getByTestId('vault-save-pin').click();

    const keyEl = page.getByTestId('vault-recovery-key');
    await expect(keyEl).toBeVisible();
    const recKey = (await keyEl.textContent())!.trim();
    expect(recKey).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){5}$/);
    await page.getByTestId('vault-recovery-done').click();

    // Open unlocked Vault, check auto-lock selector, then lock now
    await page.getByTestId('home-vault').click();
    await expect(page.getByTestId('vault-autolock-select')).toBeVisible();
    await page.getByTestId('vault-lock-now').click();

    // Forgot PIN -> recover with Recovery Key and set new PIN 7391
    await page.getByTestId('home-vault').click();
    await page.getByTestId('vault-forgot-pin-btn').click();
    await page.getByTestId('vault-recover-key-input').fill(recKey);
    await page.getByTestId('vault-recover-newpin-input').fill('7391');
    await page.getByTestId('vault-recover-submit').click();

    await expect(page.getByTestId('vault-recovery-key')).toBeVisible();
    await page.getByTestId('vault-recovery-done').click();
  });

  test('2. Smart Inbox Fristen 2.0: Bundesland holidays, § 193 BGB rollover, snooze & recurrence', async ({ page }) => {
    await page.goto('/');
    // Seed an inbox item with Christmas 2026 deadline (2026-12-25 -> 2026-12-28 § 193 BGB)
    await page.evaluate(() => {
      localStorage.setItem('ds_inbox_meta_v1', JSON.stringify({
        'doc-xmas': {
          docId: 'doc-xmas',
          title: 'Finanzamt Bescheid 2026',
          category: 'Finanzamt',
          sender: 'Finanzamt Stuttgart',
          deadlineISO: '2026-12-25',
          status: 'akcija',
          suggestedAction: 'Check deadline',
          updatedAt: Date.now(),
        },
      }));
    });
    await page.reload();
    await page.getByTestId('home-smart-inbox').click();
    await expect(page.getByTestId('inbox-bundesland-select')).toHaveValue('BW');

    // Switch to Fristen tab and verify § 193 BGB rollover
    await page.getByTestId('inbox-tab-fristen').click();
    await expect(page.getByTestId('fristen-date-pill').first()).toContainText('28.12.2026 (§ 193 BGB');
    await expect(page.getByTestId('fristen-bgb193-note').first()).toBeVisible();

    // Set quarterly recurrence & advance
    await page.getByTestId('fristen-recurrence-select').first().selectOption('quarterly');
    await page.getByTestId('fristen-next-recurrence').first().click();

    // Back to All tab and test Snooze +3d + Show Snoozed
    await page.getByTestId('inbox-tab-all').click();
    await page.getByTestId('inbox-snooze-3').first().click();
    await expect(page.getByTestId('inbox-item')).toHaveCount(0);
    await page.getByTestId('inbox-show-snoozed').check();
    await expect(page.getByTestId('inbox-item')).toHaveCount(1);
  });

  test('3. Behörden-Assistent 3.0: Rechtsbehelf 1-month deadline & 7 German templates + Word Print btn', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('new-docx').click();
    const editor = page.locator('[contenteditable="true"]').first();
    await expect(editor).toBeVisible();
    await expect(page.getByTestId('docx-print-btn')).toBeVisible();

    await editor.fill('Finanzamt Stuttgart I. Einkommensteuerbescheid vom 25.11.2026. Rechtsbehelfsbelehrung: Einspruch innerhalb eines Monats. Aktenzeichen: 93081/12345.');
    await page.getByTestId('docx-behoerden-btn').click();

    await expect(page.getByTestId('behoerden-rechtsbehelf-warn')).toBeVisible();
    await expect(page.getByTestId('behoerden-rechtsbehelf-warn')).toContainText('28.12.2026 (§ 193 BGB');
    await expect(page.getByTestId('behoerden-objection-ics')).toBeVisible();

    await page.getByTestId('behoerden-template-select').selectOption('einspruch_finanzamt');
    const txt = await page.getByTestId('behoerden-reply-text').inputValue();
    expect(txt).toContain('Einspruch gegen den Steuerbescheid');
    expect(txt).toContain('93081/12345');
  });

  test('4. Arbeitszeit Shift Presets & CSV + Bills Subscriptions & German Tax Export', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('home-arbeitszeit').click();
    await page.getByTestId('az-preset-day').click();
    await expect(page.getByTestId('az-start-in')).toHaveValue('08:00');
    await expect(page.getByTestId('az-end-in')).toHaveValue('16:30');
    await page.getByTestId('az-preset-night').click();
    await expect(page.getByTestId('az-start-in')).toHaveValue('22:00');
    await page.getByTestId('az-add-btn').click();
    await expect(page.getByTestId('az-export-csv')).toBeVisible();
    await page.keyboard.press('Escape');

    // Bills: Subscriptions & Tax
    await page.getByTestId('home-bills').click();
    await page.getByTestId('bill-vendor-in').fill('Barkibu');
    await page.getByTestId('bill-amount-in').fill('99.37');
    await page.getByTestId('bill-tax-sel').selectOption('Sonderausgaben');
    await page.getByTestId('bill-add-btn').click();

    await page.getByTestId('bill-vendor-in').fill('Barkibu');
    await page.getByTestId('bill-amount-in').fill('99.37');
    await page.getByTestId('bill-tax-sel').selectOption('Sonderausgaben');
    await page.getByTestId('bill-add-btn').click();

    await page.getByTestId('bill-vendor-in').fill('VHS Stuttgart');
    await page.getByTestId('bill-amount-in').fill('458');
    await page.getByTestId('bill-tax-sel').selectOption('Werbungskosten');
    await page.getByTestId('bill-add-btn').click();

    await page.getByTestId('bills-tab-subs').click();
    await expect(page.getByTestId('bill-sub-row')).toContainText('Barkibu');

    await page.getByTestId('bills-tab-tax').click();
    await expect(page.getByTestId('bills-tax-card')).toContainText('458.00 €');
    await expect(page.getByTestId('bills-tax-card')).toContainText('198.74 €');
    await expect(page.getByTestId('bills-tax-csv-btn')).toBeVisible();
  });

  test('5. Command Palette (Home button & Ctrl+K) + Excel Print button', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('home-cmd-btn').click();
    await expect(page.getByTestId('command-palette-modal')).toBeVisible();
    await page.getByTestId('cmd-palette-input').fill('excel');
    await page.getByTestId('cmd-new-xlsx').click();
    await expect(page.getByTestId('xlsx-print-btn')).toBeVisible();
  });

  for (const lang of ['en', 'de'] as const) {
    test(`6. Strict 100% ${lang.toUpperCase()} modal i18n audit — ZERO leftover Serbian strings`, async ({ page }) => {
      await page.goto('/');
      await page.getByTestId('lang-select').selectOption(lang);

      const modalTriggers = [
        'home-smart-inbox',
        'home-behoerden',
        'home-wallet',
        'home-bills',
        'home-arbeitszeit',
        'home-convert',
        'home-cmd-btn',
        'home-vault',
      ];

      for (const tid of modalTriggers) {
        await page.getByTestId(tid).click();
        const modalEl = page.locator('.modal').last();
        await expect(modalEl).toBeVisible();
        const text = (await modalEl.innerText()) || '';
        for (const bad of FORBIDDEN_SERBIAN) {
          expect(text, `Found leftover Serbian "${bad}" in ${lang.toUpperCase()} modal triggered by ${tid}`).not.toContain(bad);
        }
        await page.keyboard.press('Escape');
        await expect(page.locator('.modal')).toHaveCount(0);
      }
    });
  }
});
