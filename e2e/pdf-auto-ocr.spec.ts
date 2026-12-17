import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

// v1.5: scanned / image-only PDFs (e.g. Dario's "AMK Zeugnis_compressed.pdf") get automatic OCR,
// so the text can be selected with a long-press and copied without pressing any button.
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

async function openFile(page: Page, buf: Buffer, name: string) {
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
  await fc.setFiles({ name, mimeType: 'application/pdf', buffer: buf });
}

test('scanned certificate: text becomes selectable automatically and copied text is readable German', async ({ page }) => {
  test.setTimeout(300_000);
  await openFile(page, readFileSync('/workspace/amk-zeugnis/amk.pdf'), 'AMK Zeugnis_compressed.pdf');
  const layer = page.locator('.pdf-page').first().locator('.textLayer');
  await layer.waitFor({ timeout: 60_000 });
  await expect(page.getByTestId('ocr-progress')).toBeVisible({ timeout: 30_000 });
  await page.locator('.pdf-page').first().locator('.textLayer.ocr-text .ocr-word').first().waitFor({ timeout: 240_000 });
  const words = await page.locator('.pdf-page').first().locator('.ocr-word').count();
  expect(words).toBeGreaterThan(50);
  // select all text of page 1 the way a long-press + Select all would, then read what Copy gives
  const text = await page.evaluate(() => {
    const l = document.querySelector('.pdf-page .textLayer')!;
    const r = document.createRange(); r.selectNodeContents(l);
    const s = getSelection()!; s.removeAllRanges(); s.addRange(r);
    return s.toString();
  });
  const letters = (text.match(/\p{L}/gu) || []).length;
  const umlauts = (text.match(/[äöüÄÖÜß]/g) || []).length;
  const bad = (text.match(/[\uFFFD\uE000-\uF8FF]/g) || []).length;
  console.log('page1 selected chars', text.length, 'letters', letters, 'umlauts', umlauts, 'bad', bad, 'words', words);
  expect(letters).toBeGreaterThan(400);
  expect(umlauts).toBeGreaterThan(5);
  expect(bad).toBe(0);
  // selection bar copy goes to the clipboard
  await page.evaluate(() => document.dispatchEvent(new Event('selectionchange')));
  await expect(page.getByTestId('sel-bar')).toBeVisible();
  await page.getByTestId('mk-copy').click();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect((clip.match(/\p{L}/gu) || []).length).toBeGreaterThan(400);
  await page.screenshot({ path: '/workspace/docsstudio-web-screens/v15-auto-ocr.png' });
  // "Copy page" uses the OCR text too
  await page.evaluate(() => getSelection()!.removeAllRanges());
  await page.getByTestId('copy-page-now').click();
  const clip2 = await page.evaluate(() => navigator.clipboard.readText());
  expect((clip2.match(/\p{L}/gu) || []).length).toBeGreaterThan(400);
  // pages 2 and 3 are recognised as well
  await expect.poll(() => page.locator('.textLayer.ocr-text').count(), { timeout: 240_000 }).toBe(3);
});

test('text PDF is not sent through OCR', async ({ page }) => {
  await openFile(page, readFileSync('/workspace/pixelpad/app/src/test/resources/textpos_sample.pdf'), 'text.pdf');
  await page.locator('.pdf-page').first().locator('.textLayer span').first().waitFor();
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('ocr-progress')).toBeHidden();
  expect(await page.locator('.ocr-word').count()).toBe(0);
});
