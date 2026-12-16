import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

const SHOTS = '/workspace/docsstudio-web-screens/';

async function makePdf(rotate = 0) {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const latin = await d.embedFont(readFileSync('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'), { subset: true });
  const arabic = await d.embedFont(readFileSync('public/fonts/NotoSansArabic-Regular.ttf'), { subset: true });
  const p = d.addPage([595, 842]);
  p.drawText('Hello world from DocsStudio', { x: 60, y: 760, size: 20, font: latin });
  p.drawText('Ћирилица и латиница: čćžšđ', { x: 60, y: 710, size: 20, font: latin });
  p.drawText('مرحبا بالعالم', { x: 300, y: 660, size: 22, font: arabic });
  if (rotate) p.setRotation({ type: 'degrees', angle: rotate } as any);
  d.addPage([595, 842]); // scanned-like page without text
  return Buffer.from(await d.save());
}

async function open(page: Page, buf: Buffer) {
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
  await fc.setFiles({ name: 'tekst.pdf', mimeType: 'application/pdf', buffer: buf });
  await page.locator('.pdf-page').first().locator('.textLayer span').first().waitFor();
  await page.waitForTimeout(500);
}

async function dragSelect(page: Page, span: ReturnType<Page['locator']>) {
  const b = (await span.boundingBox())!;
  await page.mouse.move(b.x + 1, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 3, b.y + b.height / 2, { steps: 15 });
  await page.mouse.up();
  return page.evaluate(() => String(getSelection()));
}

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('pdf: text can be selected on the page and copied (Latin, Cyrillic, Arabic)', async ({ page }) => {
  await open(page, await makePdf());
  const layer = page.locator('.pdf-page').first().locator('.textLayer');
  const latin = layer.locator('span', { hasText: 'Hello world' }).first();
  const sel = await dragSelect(page, latin);
  expect(sel).toContain('Hello world from DocsStud');
  await page.keyboard.press('Control+C');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Hello world');
  await page.screenshot({ path: SHOTS + 'pdf-text-selected.png' });

  const cyr = layer.locator('span', { hasText: 'Ћирилица' }).first();
  expect(await dragSelect(page, cyr)).toContain('Ћирилица и латиница');

  const ar = layer.locator('span[dir=rtl]').first();
  const arSel = await dragSelect(page, ar);
  expect(arSel).toContain('بالعالم');
  expect(arSel).not.toMatch(/[\u0000-\u0008]/);
  // the text layer sits exactly over the rendered glyphs
  const boxes = await page.evaluate(() => {
    const span = [...document.querySelectorAll('.textLayer span')].find(s => s.textContent!.includes('Hello'))!;
    const r = span.getBoundingClientRect();
    const pg = span.closest('.pdf-page')!.getBoundingClientRect();
    return { left: (r.left - pg.left) / pg.width, top: (r.top - pg.top) / pg.height };
  });
  expect(Math.abs(boxes.left - 60 / 595)).toBeLessThan(0.02);
  expect(boxes.top).toBeGreaterThan((842 - 780) / 842 - 0.01);
  expect(boxes.top).toBeLessThan((842 - 760) / 842);
});

test('pdf: selection still works after zooming (resize) and annotation tools block it only while active', async ({ page }) => {
  await open(page, await makePdf());
  await page.setViewportSize({ width: 700, height: 900 });
  await page.waitForTimeout(800);
  const layer = page.locator('.pdf-page').first().locator('.textLayer');
  const latin = layer.locator('span', { hasText: 'Hello world' }).first();
  const boxes = await page.evaluate(() => {
    const span = [...document.querySelectorAll('.textLayer span')].find(s => s.textContent!.includes('Hello'))!;
    const r = span.getBoundingClientRect();
    const pg = span.closest('.pdf-page')!.getBoundingClientRect();
    return (r.left - pg.left) / pg.width;
  });
  expect(Math.abs(boxes - 60 / 595)).toBeLessThan(0.02);
  expect(await dragSelect(page, latin)).toContain('Hello world');

  await page.getByTestId('tool-ink').click();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.textLayer')!).pointerEvents)).toBe('none');
  await page.getByTestId('tool-view').click();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.textLayer')!).pointerEvents)).not.toBe('none');
  expect(await dragSelect(page, latin)).toContain('Hello world');
});

test('pdf: rotated page keeps the text layer aligned', async ({ page }) => {
  await open(page, await makePdf(90));
  const layer = page.locator('.pdf-page').first().locator('.textLayer');
  await expect(layer).toHaveAttribute('data-main-rotation', '90');
  const inside = await page.evaluate(() => {
    const span = [...document.querySelectorAll('.textLayer span')].find(s => s.textContent!.includes('Hello'))!;
    const r = span.getBoundingClientRect();
    const pg = span.closest('.pdf-page')!.getBoundingClientRect();
    return r.left >= pg.left - 1 && r.right <= pg.right + 1 && r.top >= pg.top - 1 && r.bottom <= pg.bottom + 1;
  });
  expect(inside).toBe(true);
});

test('pdf: copy text dialog copies a page or the whole document', async ({ page }) => {
  await open(page, await makePdf());
  await page.getByTestId('copy-text-btn').click();
  const area = page.getByTestId('copy-text-area');
  await expect(area).toHaveValue(/Hello world from DocsStudio/);
  await expect(area).toHaveValue(/Ћирилица/);
  await page.getByTestId('copy-page').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Hello world from DocsStudio');
  await page.getByTestId('copy-next').click();
  await expect(page.getByTestId('copy-no-text')).toBeVisible();
  await page.getByTestId('copy-all').click();
  const all = await page.evaluate(() => navigator.clipboard.readText());
  expect(all).toContain('Hello world');
  expect(all).toContain('مرحبا بالعالم');
  await page.screenshot({ path: SHOTS + 'pdf-copy-text-dialog.png' });
});
