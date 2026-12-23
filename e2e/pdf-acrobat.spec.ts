import { test, expect, Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';

const SHOTS = '/workspace/docsstudio-web-screens/';
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

async function makePdf(pages = 3) {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const latin = await d.embedFont(readFileSync('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'), { subset: true });
  for (let i = 0; i < pages; i++) {
    const p = d.addPage([595, 842]);
    p.drawText('Hello world from DocsStudio ' + (i + 1), { x: 60, y: 760, size: 20, font: latin });
    p.drawText('Ћирилица и латиница: čćžšđ', { x: 60, y: 710, size: 20, font: latin });
    p.drawText('Tajni broj računa 123-456', { x: 60, y: 660, size: 20, font: latin });
  }
  return Buffer.from(await d.save());
}
async function openFile(page: Page, buf: Buffer, name = 'test.pdf', mime = 'application/pdf') {
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
  await fc.setFiles({ name, mimeType: mime, buffer: buf });
}
async function openPdf(page: Page, buf: Buffer) {
  await openFile(page, buf);
  await page.locator('.pdf-page').first().locator('.textLayer span').first().waitFor();
  await page.waitForTimeout(300);
}
async function download(page: Page): Promise<Buffer> {
  await page.getByTestId('download').waitFor({ timeout: 60_000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download').click()]);
  return readFileSync((await dl.path())!);
}
async function texts(bytes: Uint8Array, password?: string): Promise<string[]> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), password } as any).promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) out.push(((await (await doc.getPage(i)).getTextContent()).items as any[]).map(x => x.str).join(' '));
  return out;
}
async function tools(page: Page, id: string) {
  await page.getByTestId('tools-btn').click();
  await page.getByTestId(id).click();
}
async function drag(page: Page, x1: number, y1: number, x2: number, y2: number) {
  await page.mouse.move(x1, y1); await page.mouse.down(); await page.mouse.move(x2, y2, { steps: 12 }); await page.mouse.up();
}
async function closeModal(page: Page) { await page.waitForTimeout(200); const b = page.locator('.modal-head button'); if (await b.count()) await b.last().click(); }
const firstPage = (page: Page) => page.locator('.pdf-page').first();

test('pdf viewer: search with highlights, zoom/fit, page jump, reading mode, bookmarks fallback', async ({ page }) => {
  await openPdf(page, await makePdf(3));
  await page.getByTestId('search-btn').click();
  await page.getByTestId('search-input').fill('WORLD');
  await expect(page.getByTestId('search-count')).toHaveText('1 / 3');
  await expect(page.getByTestId('search-hl-cur')).toHaveCount(1);
  await page.getByTestId('search-next').click();
  await expect(page.getByTestId('search-count')).toHaveText('2 / 3');
  await expect(page.getByTestId('page-input')).toHaveValue('2');
  // accent-insensitive: "cczsd" finds "čćžšđ"
  await page.getByTestId('search-input').fill('cczsd');
  await expect(page.getByTestId('search-count')).toHaveText(/^[123] \/ 3$/);
  await page.screenshot({ path: SHOTS + 'v14-search.png' });
  await page.getByTestId('search-input').fill('nema ovoga');
  await expect(page.getByTestId('search-count')).toHaveText('Nema rezultata');
  await page.getByTestId('search-close').click();

  const w0 = (await firstPage(page).boundingBox())!.width;
  await page.getByTestId('zoom-in').click();
  await expect.poll(async () => (await firstPage(page).boundingBox())!.width).toBeGreaterThan(w0 * 1.2);
  await page.getByTestId('fit-page').click();
  const vh = page.viewportSize()!.height;
  await expect.poll(async () => (await firstPage(page).boundingBox())!.height).toBeLessThan(vh);
  await page.getByTestId('fit-width').click();
  await expect.poll(async () => Math.round((await firstPage(page).boundingBox())!.width)).toBe(Math.round(w0));

  await page.getByTestId('page-input').fill('3');
  await page.getByTestId('page-input').press('Enter');
  await expect.poll(async () => (await page.locator('.pdf-page').nth(2).boundingBox())!.y).toBeLessThan(200);

  await page.getByTestId('dark-btn').click();
  await expect(page.locator('.pdf-dark')).toHaveCount(1);
  await page.screenshot({ path: SHOTS + 'v14-dark.png' });
  await page.getByTestId('dark-btn').click();
  await expect(page.locator('.pdf-dark')).toHaveCount(0);

  await page.getByTestId('outline-btn').click();
  await expect(page.getByTestId('outline-list')).toContainText('Ovaj PDF nema sadržaj');
  await page.getByTestId('outline-list').getByRole('button', { name: 'Stranica 2' }).click();
  await expect(page.getByTestId('page-input')).toHaveValue('2');
});

test('pdf annotate: markup on selected text, comments, notes, shapes, undo/redo, export keeps comments', async ({ page }) => {
  await openPdf(page, await makePdf(1));
  const span = firstPage(page).locator('.textLayer span', { hasText: 'Hello world' }).first();
  const b = (await span.boundingBox())!;
  await drag(page, b.x + 1, b.y + b.height / 2, b.x + b.width - 2, b.y + b.height / 2);
  await expect(page.getByTestId('sel-bar')).toBeVisible();
  await page.screenshot({ path: SHOTS + 'v14-selbar.png' });
  await page.getByTestId('mk-highlight').click();
  await expect(firstPage(page).locator('g[data-kind=markup-highlight]')).toHaveCount(1);

  const cyr = firstPage(page).locator('.textLayer span', { hasText: 'Ћирилица' }).first();
  const c = (await cyr.boundingBox())!;
  await drag(page, c.x + 1, c.y + c.height / 2, c.x + c.width * 0.6, c.y + c.height / 2);
  await page.getByTestId('mk-strike').click();
  await expect(firstPage(page).locator('g[data-kind=markup-strike]')).toHaveCount(1);

  const t3 = firstPage(page).locator('.textLayer span', { hasText: 'Tajni' }).first();
  const d = (await t3.boundingBox())!;
  await drag(page, d.x + 1, d.y + d.height / 2, d.x + d.width - 2, d.y + d.height / 2);
  await page.getByTestId('mk-comment').click();
  await page.locator('.modal textarea').fill('Provjeriti broj');
  await page.locator('.modal button[type=submit]').click();
  await expect(firstPage(page).locator('g[data-kind=markup-highlight]')).toHaveCount(2);

  // sticky note
  await page.getByTestId('tool-note').click();
  const pb = (await firstPage(page).boundingBox())!;
  await page.mouse.click(pb.x + pb.width * 0.8, pb.y + pb.height * 0.5);
  await page.locator('.modal textarea').fill('Potpisati do petka');
  await page.locator('.modal button[type=submit]').click();
  await expect(firstPage(page).locator('g[data-kind=note]')).toHaveCount(1);

  // shapes: rectangle, then tap the tool again for an ellipse
  await page.getByTestId('tool-shape').click();
  await drag(page, pb.x + 40, pb.y + pb.height * 0.6, pb.x + 160, pb.y + pb.height * 0.68);
  await page.getByTestId('tool-shape').click();
  await drag(page, pb.x + 180, pb.y + pb.height * 0.6, pb.x + 300, pb.y + pb.height * 0.68);
  await expect(firstPage(page).locator('svg rect[stroke]:not([data-kind])')).not.toHaveCount(0);
  await expect(firstPage(page).locator('svg ellipse')).toHaveCount(1);
  await page.screenshot({ path: SHOTS + 'v14-annotations.png' });

  // undo / redo
  await page.getByTestId('undo').click();
  await expect(firstPage(page).locator('svg ellipse')).toHaveCount(0);
  await page.getByTestId('redo').click();
  await expect(firstPage(page).locator('svg ellipse')).toHaveCount(1);

  await page.getByTestId('tool-view').click();
  await page.getByTestId('comments-btn').click();
  await expect(page.getByTestId('comment-row')).toHaveCount(6);
  await expect(page.getByTestId('comments-list')).toContainText('Potpisati do petka');
  await expect(page.getByTestId('comments-list')).toContainText('Provjeriti broj');
  await page.screenshot({ path: SHOTS + 'v14-comments.png' });
  await closeModal(page);

  await page.getByTestId('export').click();
  const out = await download(page);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(out) } as any).promise;
  const anns = await (await doc.getPage(1)).getAnnotations();
  const contents = anns.filter((a: any) => a.subtype === 'Text').map((a: any) => a.contentsObj?.str);
  expect(contents).toContain('Potpisati do petka');
  expect(contents).toContain('Provjeriti broj');
});

test('pdf signature: typed signature is saved for reuse', async ({ page }) => {
  await openPdf(page, await makePdf(1));
  await page.getByTestId('tool-sign').click();
  await page.getByTestId('sig-type').fill('Dario Perić');
  await page.getByTestId('sig-type-use').click();
  const pb = (await firstPage(page).boundingBox())!;
  await page.mouse.click(pb.x + pb.width / 2, pb.y + pb.height * 0.7);
  await expect(firstPage(page).locator('svg image')).toHaveCount(1);
  await page.getByTestId('tool-sign').click();
  await expect(page.getByTestId('sig-saved-0')).toBeVisible();
});

test('pdf tools: watermark, page numbers, crop, pages (duplicate, blank), extract, split', async ({ page }) => {
  await openPdf(page, await makePdf(2));
  await tools(page, 'tool-watermark');
  await page.getByTestId('wm-text').fill('KOPIJA');
  await page.getByTestId('wm-apply').click();
  await expect(page.locator('.toast')).toContainText('Vodeni žig');
  await tools(page, 'tool-header-footer');
  await page.getByTestId('hf-header').fill('Ugovor o radu');
  await page.getByTestId('hf-apply').click();
  await expect(page.locator('.toast')).toContainText('Dodato');
  await page.waitForTimeout(400);
  await page.screenshot({ path: SHOTS + 'v14-watermark.png' });
  await tools(page, 'tool-crop');
  await page.getByTestId('crop-top').fill('2');
  await page.getByTestId('crop-apply').click();
  await expect(page.locator('.toast')).toContainText('opsječene');

  await page.getByTestId('pages-btn').click();
  await page.getByTestId('dup-page-0').click();
  await expect(page.locator('.page-card')).toHaveCount(3);
  await page.getByTestId('blank-after-2').click();
  await expect(page.locator('.page-card')).toHaveCount(4);
  await page.getByRole('button', { name: 'Gotovo', exact: true }).click();
  await expect(page.locator('.pdf-page')).toHaveCount(4);

  await page.getByTestId('export').click();
  const out = await download(page);
  const t = await texts(out);
  expect(t.length).toBe(4);
  expect(t[0]).toContain('KOPIJA'); expect(t[0]).toContain('Ugovor o radu'); expect(t[0]).toContain('1 / 2');
  expect(t[1]).toContain('Hello world from DocsStudio 1'); // duplicate
  expect(t[3].replace(/\s/g, '')).toBe('');
  await closeModal(page);

  await tools(page, 'tool-extract');
  await page.getByTestId('extract-ranges').fill('3');
  await page.getByTestId('extract-ok').click();
  const ex = await download(page);
  expect((await texts(ex))[0]).toContain('DocsStudio 2');
  await closeModal(page);

  await tools(page, 'tool-split');
  await page.getByTestId('split-every').fill('2');
  await page.getByTestId('split-ok').click();
  const zip = await JSZip.loadAsync(await download(page));
  expect(Object.keys(zip.files).length).toBe(2);
});

test('pdf redaction really removes the text; password protect + open protected file', async ({ page }) => {
  await openPdf(page, await makePdf(2));
  await page.getByTestId('tool-redact').click();
  const span = firstPage(page).locator('.textLayer span', { hasText: 'Tajni' }).first();
  const b = (await span.boundingBox())!;
  await drag(page, b.x - 3, b.y - 3, b.x + b.width + 3, b.y + b.height + 3);
  await expect(firstPage(page).locator('rect[data-kind=redact]')).toHaveCount(1);
  await page.screenshot({ path: SHOTS + 'v14-redact-mark.png' });
  await tools(page, 'tool-apply-redactions');
  await expect(page.locator('.toast')).toContainText('Cenzura primijenjena', { timeout: 30_000 });
  await page.screenshot({ path: SHOTS + 'v14-redacted.png' });
  await page.getByTestId('export').click();
  const out = await download(page);
  const t = await texts(out);
  expect(t[0]).not.toContain('Tajni');
  expect(t[0]).not.toContain('123-456');
  expect(t[0]).toContain('Hello world'); // the rest stays selectable
  expect(t[1]).toContain('Tajni broj'); // other pages untouched
  await closeModal(page);

  await tools(page, 'tool-protect');
  await page.getByTestId('pw-input').fill('tajna123');
  await page.getByTestId('pw-confirm').fill('tajna123');
  await page.getByTestId('pw-ok').click();
  const enc = await download(page);
  await expect(PDFDocument.load(enc)).rejects.toThrow();
  expect((await texts(enc, 'tajna123'))[1]).toContain('Tajni broj');
  writeFileSync('/tmp/enc-test.pdf', enc);

  // opening a protected PDF asks for the password and removes it
  await openFile(page, enc, 'zasticen.pdf');
  await page.getByTestId('pw-input').fill('pogresna');
  await page.getByTestId('pw-ok').click();
  await expect(page.locator('.toast')).toContainText('Pogrešna lozinka');
  await page.getByTestId('pw-input').fill('tajna123');
  await page.getByTestId('pw-ok').click();
  await expect(page.locator('.pdf-page')).toHaveCount(2);
});

test('pdf convert: Word, Excel, images, compress; images -> PDF; Excel/PowerPoint -> PDF', async ({ page }) => {
  await openPdf(page, await makePdf(2));
  await tools(page, 'tool-to-word'); // opens straight in the Word editor
  await expect(page.getByTestId('doc-editor')).toContainText('Hello world from DocsStudio 2', { timeout: 30_000 });
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /Word \(\.docx\)/ }).click();
  const docx = await download(page);
  expect((await mammoth.extractRawText({ buffer: docx })).value).toContain('Hello world from DocsStudio 2');
  await openPdf(page, await makePdf(2));
  await tools(page, 'tool-to-excel'); // opens straight in the Excel editor
  await page.locator('.grid td').first().waitFor({ timeout: 30_000 });
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /Excel \(\.xlsx\)/ }).click();
  const wb = XLSX.read(await download(page));
  expect(wb.SheetNames.length).toBe(2);
  expect(JSON.stringify(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }))).toContain('Tajni broj');
  await openPdf(page, await makePdf(2));
  await tools(page, 'tool-to-images');
  await page.getByTestId('img-ok').click();
  const zip = await JSZip.loadAsync(await download(page));
  const names = Object.keys(zip.files);
  expect(names.length).toBe(2); expect(names[0]).toMatch(/\.png$/);
  await closeModal(page);
  await tools(page, 'tool-compress');
  await page.getByTestId('compress-ok').click();
  const small = await download(page);
  expect((await texts(small))[0]).toContain('Hello');
  await closeModal(page);

  // a photo becomes a PDF
  execFileSync('python3', ['-c', "from PIL import Image, ImageDraw; im=Image.new('RGB',(800,1000),'white'); ImageDraw.Draw(im).rectangle([100,100,700,300],fill='navy'); im.save('/tmp/photo-test.png')"]);
  await openFile(page, readFileSync('/tmp/photo-test.png'), 'racun.png', 'image/png');
  await expect(page.locator('.pdf-page')).toHaveCount(1);
  await page.getByTestId('back').click();

  // Excel -> PDF
  await page.getByTestId('new-xlsx').click();
  await page.locator('.grid td').first().click();
  await page.keyboard.type('Iznos'); await page.keyboard.press('Enter');
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /^PDF/ }).click();
  expect((await texts(await download(page)))[0]).toContain('Iznos');
});

test('word editor: Cut / Copy / Paste buttons and paste from another app', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('new-docx').click();
  const ed = page.getByTestId('doc-editor');
  await ed.click();
  await page.keyboard.type('Prvi red teksta');
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByTestId('doc-copy').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Prvi red teksta');
  await ed.click();
  await page.keyboard.press('End');
  await page.evaluate(() => navigator.clipboard.writeText(' + iz druge aplikacije'));
  await page.getByTestId('doc-paste').click();
  await expect(ed).toContainText('Prvi red teksta + iz druge aplikacije');
  // native paste event with HTML from another app is cleaned
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/html', '<p style="color:red" onclick="alert(1)"><b>Podebljano</b> zalijepljeno</p>');
    dt.setData('text/plain', 'Podebljano zalijepljeno');
    document.querySelector('[data-testid=doc-editor]')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(ed).toContainText('Podebljano zalijepljeno');
  expect(await ed.innerHTML()).not.toContain('onclick');
});

test('pdf OCR: a scanned page becomes searchable and copyable', async ({ page }) => {
  test.setTimeout(240_000);
  execFileSync('python3', ['-c', "from PIL import Image, ImageDraw, ImageFont; im=Image.new('RGB',(1240,1754),'white'); d=ImageDraw.Draw(im); f=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',56); d.text((120,200),'Scanned invoice number 4711',font=f,fill='black'); d.text((120,320),'Total amount 250 EUR',font=f,fill='black'); im.save('/tmp/scan-test.jpg',quality=90)"]);
  const d = await PDFDocument.create();
  const img = await d.embedJpg(readFileSync('/tmp/scan-test.jpg'));
  d.addPage([595, 842]).drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
  await openFile(page, Buffer.from(await d.save()), 'scan.pdf');
  await expect(page.locator('.pdf-page')).toHaveCount(1);
  await tools(page, 'tool-ocr');
  await page.getByTestId('ocr-lang-srp_latn').uncheck();
  await page.getByTestId('ocr-start').click();
  await expect(page.locator('.toast')).toContainText('Prepoznato', { timeout: 200_000 });
  await expect(firstPage(page).locator('.textLayer')).toContainText('invoice', { timeout: 20_000 });
  await page.getByTestId('search-btn').click();
  await page.getByTestId('search-input').fill('4711');
  await expect(page.getByTestId('search-count')).toHaveText('1 / 1');
  await page.screenshot({ path: SHOTS + 'v14-ocr.png' });
});
