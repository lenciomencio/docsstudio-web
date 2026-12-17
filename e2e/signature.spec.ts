import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';

// v1.8: import a photo of a signature (pink security background), keep it saved, place with one tap,
// resize with the corner handle without distortion, export it as a transparent image.

async function makePdf() {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const latin = await d.embedFont(readFileSync('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'), { subset: true });
  const p = d.addPage([595, 842]);
  p.drawText('Ugovor', { x: 60, y: 760, size: 20, font: latin });
  p.drawLine({ start: { x: 60, y: 200 }, end: { x: 300, y: 200 }, thickness: 1 });
  return Buffer.from(await d.save());
}
async function openPdf(page: Page) {
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
  await fc.setFiles({ name: 'ugovor.pdf', mimeType: 'application/pdf', buffer: await makePdf() });
  await page.locator('.pdf-page').first().locator('.textLayer span').first().waitFor();
  await page.waitForTimeout(300);
}
const imgBox = async (page: Page) => (await page.locator('.pdf-page').first().locator('svg image').first().boundingBox())!;

test('import signature photo: background removed, saved, placed with one tap, resized keeping ratio, exported transparent', async ({ page }) => {
  test.setTimeout(120_000);
  await openPdf(page);
  await page.getByTestId('tool-sign').click();
  await expect(page.getByRole('button', { name: /Uvezi sliku potpisa/ })).toBeVisible();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('sig-image').click()]);
  await fc.setFiles('/workspace/signature/original.jpg');
  const prev = page.getByTestId('sig-import-preview').locator('img');
  await expect(prev).toBeVisible({ timeout: 30_000 });
  // cleaned image: transparent background, black ink, no pink leftovers, cropped
  const stats = await prev.evaluate(async (el: HTMLImageElement) => {
    await el.decode();
    const c = document.createElement('canvas'); c.width = el.naturalWidth; c.height = el.naturalHeight;
    const x = c.getContext('2d')!; x.drawImage(el, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let clear = 0, solid = 0, coloured = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 10) clear++;
      if (d[i + 3] > 240) solid++;
      if (d[i + 3] > 40 && Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 20) coloured++;
    }
    return { w: c.width, h: c.height, clear: clear / (d.length / 4), solid: solid / (d.length / 4), coloured };
  });
  console.log('STATS', JSON.stringify(stats));
  expect(stats.clear).toBeGreaterThan(0.75);
  expect(stats.solid).toBeGreaterThan(0.08);
  expect(stats.coloured).toBe(0);
  await page.waitForTimeout(700); await page.screenshot({ path: '/workspace/docsstudio-web-screens/v18-sig-import-preview.png' });
  await page.getByTestId('sig-import-save').click();
  const image = page.locator('.pdf-page').first().locator('svg image');
  await expect(image).toHaveCount(1);
  const b0 = await imgBox(page);
  const ratio0 = b0.width / b0.height;
  expect(ratio0).toBeGreaterThan(3);
  await page.screenshot({ path: '/workspace/docsstudio-web-screens/v18-sig-placed.png' });

  // corner handle: drag diagonally down-right by different dx/dy -> still same aspect ratio
  const handle = page.locator('.pdf-page').first().locator('svg .handle');
  await expect(handle).toHaveCount(1);
  const hb = (await handle.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2 + 60, hb.y + hb.height / 2 + 5, { steps: 8 });
  await page.mouse.up();
  const b1 = await imgBox(page);
  expect(b1.width).toBeGreaterThan(b0.width + 30);
  expect(Math.abs(b1.width / b1.height - ratio0) / ratio0).toBeLessThan(0.02);

  // drag it onto the signature line
  await page.mouse.move(b1.x + b1.width / 2, b1.y + b1.height / 2);
  await page.mouse.down();
  await page.mouse.move(b1.x + b1.width / 2 - 40, b1.y + b1.height / 2 + 120, { steps: 8 });
  await page.mouse.up();
  const b2 = await imgBox(page);
  expect(b2.y).toBeGreaterThan(b1.y + 80);

  // export: the PDF contains an image with a soft mask (transparency)
  await page.getByTestId('export').click();
  await page.getByTestId('download').waitFor({ timeout: 60_000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download').click()]);
  const out = readFileSync((await dl.path())!);
  const doc = await PDFDocument.load(out);
  const raw = out.toString('latin1');
  expect(raw).toContain('/SMask');
  expect(doc.getPageCount()).toBe(1);

  // saved: reopen the tool, one tap on the saved signature places it again
  await page.getByTestId('back').click();
  await openPdf(page);
  await page.getByTestId('tool-sign').click();
  await expect(page.getByTestId('sig-saved-0')).toBeVisible();
  await page.getByTestId('sig-saved-0').click();
  await expect(page.locator('.pdf-page').first().locator('svg image')).toHaveCount(1);
  // delete the placed signature
  await page.getByTestId('annot-delete').click();
  await expect(page.locator('.pdf-page').first().locator('svg image')).toHaveCount(0);
  // delete from saved list
  await page.getByTestId('tool-sign').click();
  const savedRow = page.getByTestId('sig-saved-0').locator('..');
  await savedRow.getByRole('button').nth(1).click();
  await expect(page.getByTestId('sig-saved-0')).toHaveCount(0);
});

test('imported transparent PNG signature is kept as is; saved list survives reload', async ({ page }) => {
  test.setTimeout(120_000);
  await openPdf(page);
  await page.getByTestId('tool-sign').click();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('sig-image').click()]);
  await fc.setFiles('/workspace/signature/potpis-dario-transparent.png');
  const prev = page.getByTestId('sig-import-preview').locator('img');
  await expect(prev).toBeVisible({ timeout: 30_000 });
  const clear = await prev.evaluate(async (el: HTMLImageElement) => {
    await el.decode();
    const c = document.createElement('canvas'); c.width = el.naturalWidth; c.height = el.naturalHeight;
    const x = c.getContext('2d')!; x.drawImage(el, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 10) n++;
    return n / (d.length / 4);
  });
  expect(clear).toBeGreaterThan(0.75);
  await page.getByTestId('sig-import-save').click();
  await expect(page.locator('.pdf-page').first().locator('svg image')).toHaveCount(1);
  // reload the app: the signature is still saved
  await page.goto('./');
  await openPdf(page);
  await page.getByTestId('tool-sign').click();
  await expect(page.getByTestId('sig-saved-0')).toBeVisible();
  await page.getByTestId('sig-saved-0').click();
  const img = page.locator('.pdf-page').first().locator('svg image');
  await expect(img).toHaveCount(1);
  const bb = await imgBox(page);
  expect(bb.width / bb.height).toBeGreaterThan(3);
});
