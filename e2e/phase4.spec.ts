import { test, expect } from '@playwright/test';

test.describe('Phase 4 E2E: Home tools, GiroCode, Trash, Deadlines, 21-lang Read Aloud & PII Check', () => {
  test('Home screen renders v2.5, Global Search, GiroCode QR generator, Trash Bin & Encrypted Backup', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('global-search')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('home-girocode')).toBeVisible();
    await expect(page.getByTestId('home-trash')).toBeVisible();
    await expect(page.getByTestId('home-backup')).toBeVisible();
    await expect(page.locator('.foot')).toContainText(/2\.5|3\.0/);

    await page.getByTestId('home-girocode').click();
    await page.getByTestId('giro-name').fill('Naturstrom AG');
    await page.getByTestId('giro-iban').fill('DE89370400440532013000');
    await page.getByTestId('giro-amount').fill('99.50');
    await page.getByTestId('giro-purpose').fill('RE-2026-100');
    await page.getByTestId('giro-gen-btn').click();
    await expect(page.locator('.giro-preview img')).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('Word editor: Deadlines (.ics), Read Aloud 21+ languages bar & PII pre-share warning', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('new-docx').click({ timeout: 30_000 });
    const editor = page.getByTestId('doc-editor');
    await expect(editor).toBeVisible({ timeout: 30_000 });

    await editor.click();
    await page.keyboard.type('Finanzamt Stuttgart: Bitte zahlen Sie 150 EUR zahlbar bis 20.02.2027 auf IBAN DE89370400440532013000.');

    await page.getByTestId('docx-deadlines-btn').click();
    await expect(page.getByTestId('deadline-item').first()).toContainText('20.02.2027');
    await page.keyboard.press('Escape');

    await page.getByTestId('doc-read').click();
    await expect(page.getByTestId('tts-bar')).toBeVisible();
    await expect(page.getByTestId('tts-lang').locator('option')).toHaveCount(22);
    await expect(page.getByTestId('tts-rate').locator('option')).toHaveCount(4);

    // Pre-share PII check detects IBAN before exporting
    await page.getByTestId('export').click();
    await page.getByRole('button', { name: /Word \(\.docx\)/ }).click();
    await expect(page.getByTestId('pii-warning-modal')).toBeVisible();
    await expect(page.getByTestId('pii-warning-modal')).toContainText('IBAN');
    await page.getByTestId('pii-continue-btn').click();
  });
});
