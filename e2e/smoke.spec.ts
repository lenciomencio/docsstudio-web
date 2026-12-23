import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import { pptxToPres } from '../src/core/pptmodel';

const SHOTS = '/workspace/docsstudio-web-screens/';
const errors: string[] = [];

async function setup(page: Page) {
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
}
async function download(page: Page): Promise<Buffer> {
  await page.getByTestId('download').waitFor({ timeout: 30_000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download').click()]);
  const p = await dl.path();
  return readFileSync(p!);
}

test('home + offline', async ({ page, context }) => {
  await setup(page);
  await page.screenshot({ path: SHOTS + '01-home.png' });
  // service worker installs and app reloads offline
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
  await page.getByTestId('new-xlsx').click();
  await expect(page.getByTestId('fx')).toBeVisible();
  await context.setOffline(false);
});

test('word editor: format, export docx + pdf', async ({ page }) => {
  await setup(page);
  await page.getByTestId('new-docx').click();
  const ed = page.getByTestId('doc-editor');
  await expect(ed).toBeVisible();
  await ed.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Zahtjev za godišnji odmor');
  await page.getByRole('button', { name: 'Naslov 1' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Običan tekst' }).click();
  await page.keyboard.type('Poštovani, ');
  await page.getByRole('button', { name: 'Podebljano' }).click();
  await page.keyboard.type('molim');
  await page.getByRole('button', { name: 'Podebljano' }).click();
  await page.keyboard.type(' odobrenje za 8.1.2027.');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Numerisana lista' }).click();
  await page.keyboard.type('Prva stavka');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Druga stavka');
  await page.screenshot({ path: SHOTS + '02-word.png' });
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /Word \(\.docx\)/ }).click();
  const docx = await download(page);
  const { value: html } = await mammoth.convertToHtml({ buffer: docx });
  expect(html).toContain('<h1>Zahtjev za godišnji odmor</h1>');
  expect(html).toContain('<strong>molim</strong>');
  expect(html).toMatch(/<ol><li>Prva stavka<\/li><li>Druga stavka<\/li><\/ol>/);
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /^PDF/ }).click();
  const pdf = await download(page);
  expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
  // reopen from recent list keeps content
  await page.getByTestId('back').click();
  await page.locator('.recent-open').filter({ hasText: 'Novi dokument' }).first().click();
  await expect(page.getByTestId('doc-editor')).toContainText('Druga stavka');
});

test('excel editor: formulas, rows, sheets, export', async ({ page }) => {
  await setup(page);
  await page.getByTestId('new-xlsx').click();
  const fx = page.getByTestId('fx');
  const cell = (c: number, r: number) => page.locator('td[data-c="' + c + '"][data-r="' + r + '"]');
  await cell(0, 0).click(); await fx.fill('Stan'); await fx.press('Enter');
  await fx.fill('Struja'); await fx.press('Enter');
  await fx.fill('Ukupno'); await fx.press('Enter');
  await cell(1, 0).click(); await fx.fill('850'); await fx.press('Enter');
  await fx.fill('62,5'); await fx.press('Enter');
  await page.getByTestId('autosum').click();
  await expect(cell(1, 2)).toHaveText('912.5');
  await cell(2, 0).click(); await fx.fill('=B1*12'); await fx.press('Enter');
  await fx.fill('=AVERAGE(B1:B2)'); await fx.press('Enter');
  await expect(cell(2, 0)).toHaveText('10200');
  await expect(cell(2, 1)).toHaveText('456.25');
  // live recalculation
  await cell(1, 0).click(); await fx.fill('900'); await fx.press('Enter');
  await expect(cell(1, 2)).toHaveText('962.5');
  await expect(cell(2, 0)).toHaveText('10800');
  // insert a row above row 2 -> formulas shift
  await cell(0, 1).click(); await page.getByTestId('add-row').click();
  await expect(cell(1, 3)).toHaveText('962.5');
  await cell(1, 3).click();
  await expect(fx).toHaveValue('=SUM(B1:B3)');
  await page.screenshot({ path: SHOTS + '03-excel.png' });
  await page.getByTestId('add-sheet').click();
  await cell(0, 0).click(); await fx.fill('=List1!B4*2'); await fx.press('Enter');
  await expect(cell(0, 0)).toHaveText('1925');
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /Excel \(\.xlsx\)/ }).click();
  const x = await download(page);
  const wb = XLSX.read(x, { type: 'buffer', cellFormula: true });
  expect(wb.SheetNames).toEqual(['List1', 'List2']);
  expect(wb.Sheets.List1.B4.f).toBe('SUM(B1:B3)');
  expect(wb.Sheets.List1.B4.v).toBe(962.5);
  expect(wb.Sheets.List2.A1.v).toBe(1925);
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /CSV/ }).click();
  const csv = (await download(page)).toString('utf8');
  expect(csv).toContain('1925');
});

test('powerpoint editor: slides, text, background, present, export', async ({ page }) => {
  await setup(page);
  await page.getByTestId('new-pptx').click();
  await expect(page.getByTestId('stage')).toBeVisible();
  // edit title text
  const title = page.getByTestId('stage').locator('.el.text').first();
  await title.click();
  await title.click();
  await page.getByTestId('text-edit').waitFor();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Godišnji plan 2027');
  await page.locator('.ppt-main').click({ position: { x: 5, y: 5 } });
  await page.getByTestId('add-slide').click();
  await page.getByRole('button', { name: 'Naslov i tekst' }).click();
  await page.getByTestId('add-text').click();
  await page.getByRole('button', { name: 'Veći font' }).click();
  await page.getByRole('button', { name: 'Završi' }).click();
  // background color
  await page.locator('input[type=color]').first().evaluate((el: HTMLInputElement) => { el.value = '#fde68a'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await expect(page.getByTestId('thumbs').locator('.thumb')).toHaveCount(3); // 2 slides + add button
  await page.screenshot({ path: SHOTS + '04-powerpoint.png' });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.getByTestId('play').click();
  await expect(page.getByTestId('present')).toBeVisible();
  await page.getByTestId('present').click({ position: { x: 700, y: 200 } });
  await expect(page.getByTestId('present')).toContainText('2 / 2');
  await page.screenshot({ path: SHOTS + '05-present.png' });
  await page.getByRole('button', { name: 'Zatvori prikaz' }).click();
  await expect(page.getByTestId('present')).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 664 });
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /PowerPoint \(\.pptx\)/ }).click();
  const bytes = await download(page);
  const pres = await pptxToPres(bytes);
  expect(pres.slides.length).toBe(2);
  expect(pres.slides[0].elements.map(e => e.text)).toContain('Godišnji plan 2027');
  expect(pres.slides[1].bg.toLowerCase()).toBe('#fde68a');
  expect(pres.slides[1].elements.map(e => e.text)).toContain('Novi tekst');
  // import the exported pptx again through the UI
  await page.getByTestId('back').click();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
  await fc.setFiles({ name: 'uvoz.pptx', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: bytes });
  await expect(page.getByTestId('stage')).toContainText('Godišnji plan 2027');
});

test('pdf editor: form, annotations, signature, pages, merge, export', async ({ page }) => {
  // build a 3-page PDF with a form
  const d = await PDFDocument.create();
  for (let i = 0; i < 3; i++) { const p = d.addPage([595, 842]); p.drawText('Stranica ' + (i + 1), { x: 60, y: 780, size: 24 }); }
  const f = d.getForm();
  const t = f.createTextField('ime_prezime'); t.addToPage(d.getPage(0), { x: 60, y: 700, width: 250, height: 26 });
  const c = f.createCheckBox('saglasan'); c.addToPage(d.getPage(0), { x: 60, y: 650, width: 18, height: 18 });
  const pdfBytes = Buffer.from(await d.save());
  const d2 = await PDFDocument.create(); d2.addPage([595, 842]).drawText('Dodatak', { x: 60, y: 780, size: 24 });
  const pdf2 = Buffer.from(await d2.save());

  await setup(page);
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
  await fc.setFiles({ name: 'formular.pdf', mimeType: 'application/pdf', buffer: pdfBytes });
  await expect(page.locator('.pdf-page')).toHaveCount(3);
  // form
  await page.getByTestId('form-btn').click();
  const panel = page.getByTestId('form-panel');
  await panel.locator('input[type=text]').fill('Dario Perić');
  await panel.locator('input[type=checkbox]').first().check();
  await page.getByTestId('form-apply').click();
  await expect(page.locator('.pdf-page')).toHaveCount(3);
  const p1 = page.locator('.pdf-page').first();
  const box = (await p1.boundingBox())!;
  // ink
  await page.getByTestId('tool-ink').click();
  await page.mouse.move(box.x + 60, box.y + 260); await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + 60 + i * 12, box.y + 260 + (i % 2 ? 14 : -6));
  await page.mouse.up();
  // highlight
  await page.getByTestId('tool-highlight').click();
  await page.mouse.move(box.x + 30, box.y + 30); await page.mouse.down(); await page.mouse.move(box.x + 160, box.y + 42); await page.mouse.up();
  // text
  await page.getByTestId('tool-text').click();
  await p1.click({ position: { x: 40, y: 330 } });
  await page.locator('.modal textarea').fill('Stuttgart, 16.12.2026');
  await page.getByRole('button', { name: 'Dodaj' }).click();
  // signature
  await page.getByTestId('tool-sign').click();
  const pad = page.getByTestId('sig-pad');
  const pb = (await pad.boundingBox())!;
  await page.mouse.move(pb.x + 30, pb.y + 120); await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(pb.x + 30 + i * 12, pb.y + 120 - Math.sin(i / 2) * 40);
  await page.mouse.up();
  await page.getByTestId('sig-use').click();
  await p1.click({ position: { x: 250, y: 400 } });
  await expect(p1.locator('svg image')).toHaveCount(1);
  await expect(p1.locator('svg path')).toHaveCount(1);
  await page.screenshot({ path: SHOTS + '06-pdf-annotated.png' });
  // pages: rotate page 1, delete page 2, merge another PDF
  await page.getByTestId('pages-btn').click();
  await page.getByTestId('rot-0').click();
  await page.getByTestId('del-page-1').click();
  await page.getByRole('button', { name: 'Obriši', exact: true }).click();
  const [fc2] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('merge').click()]);
  await fc2.setFiles({ name: 'dodatak.pdf', mimeType: 'application/pdf', buffer: pdf2 });
  await expect(page.getByTestId('pages-grid').locator('.page-card')).toHaveCount(3);
  await page.waitForTimeout(500);
  await page.screenshot({ path: SHOTS + '07-pdf-pages.png' });
  await page.getByRole('button', { name: 'Gotovo', exact: true }).click();
  await expect(page.locator('.pdf-page')).toHaveCount(3);
  await page.getByTestId('export').click();
  const out = await download(page);
  const res = await PDFDocument.load(out);
  expect(res.getPageCount()).toBe(3);
  expect(res.getPage(0).getRotation().angle).toBe(90);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(out) }).promise;
  const texts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) texts.push((await (await doc.getPage(i)).getTextContent()).items.map((x: any) => x.str).join(' '));
  expect(texts[0]).toContain('Stranica 1');
  expect(texts[0]).toContain('Dario Perić'); // flattened on merge
  expect(texts[0]).toContain('Stuttgart, 16.12.2026');
  expect(texts[1]).toContain('Stranica 3');
  expect(texts[2]).toContain('Dodatak');
});

test.afterAll(() => {
  const real = errors.filter(e => !/favicon|Failed to load resource.*(404)|net::ERR_INTERNET_DISCONNECTED/.test(e));
  if (real.length) console.log('Browser errors:\n' + real.join('\n'));
});
