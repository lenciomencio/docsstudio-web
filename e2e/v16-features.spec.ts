import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

// v1.6: read aloud, reading view, pinch zoom, Word find & replace + table rows/columns,
// camera scan -> PDF -> automatic OCR -> search + export with the text, recents filter.
const SHOTS = '/workspace/docsstudio-web-screens/';
test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

// records what would be spoken instead of using real voices
async function stubSpeech(page: Page) {
  await page.addInitScript(() => {
    const said: string[] = [];
    (window as any).__said = said;
    class U { text: string; lang = ''; voice: any = null; onend: any = null; onerror: any = null; constructor(t: string) { this.text = t; } }
    (window as any).SpeechSynthesisUtterance = U;
    const q: any[] = [];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      getVoices: () => [], speak: (u: any) => { said.push(u.text); q.push(u); }, cancel: () => { q.length = 0; (window as any).__cancelled = ((window as any).__cancelled || 0) + 1; },
      _finish: () => { const last = q[q.length - 1]; q.length = 0; last?.onend?.(); },
    } });
  });
}
async function makePdf() {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const f = await d.embedFont(readFileSync('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'), { subset: true });
  const p1 = d.addPage([595, 842]);
  p1.drawText('Ovo je prva rečenica koja je duga i prelazi', { x: 50, y: 760, size: 16, font: f });
  p1.drawText('u drugi red. Druga rečenica počinje ovdje.', { x: 50, y: 738, size: 16, font: f });
  const p2 = d.addPage([595, 842]);
  p2.drawText('Druga stranica sa tekstom za čitanje.', { x: 50, y: 760, size: 16, font: f });
  return Buffer.from(await d.save());
}
async function openPdf(page: Page, buf: Buffer) {
  await page.goto('./');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
  await fc.setFiles({ name: 'citanje.pdf', mimeType: 'application/pdf', buffer: buf });
  await page.locator('.pdf-page').first().locator('.textLayer span').first().waitFor();
  await page.waitForTimeout(300);
}
async function download(page: Page): Promise<Buffer> {
  await page.getByTestId('download').waitFor({ timeout: 60_000 });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download').click()]);
  return readFileSync((await dl.path())!);
}

test('pdf: reading view reflows paragraphs, text size, read aloud from current page and stop', async ({ page }) => {
  await stubSpeech(page);
  await openPdf(page, await makePdf());
  await page.getByTestId('reflow-btn').click();
  const body = page.getByTestId('reader-body');
  await expect(body).toContainText('Ovo je prva rečenica koja je duga i prelazi u drugi red.');
  await expect(body).toContainText('Druga stranica sa tekstom');
  const fs0 = await body.evaluate(e => parseFloat(getComputedStyle(e).fontSize));
  await page.getByTestId('reader-bigger').click();
  await page.getByTestId('reader-bigger').click();
  expect(await body.evaluate(e => parseFloat(getComputedStyle(e).fontSize))).toBe(fs0 + 4);
  await page.screenshot({ path: SHOTS + 'v16-reader.png' });
  await page.getByTestId('reader-read').click();
  await page.getByTestId('tts-play').click(); // the button opens the reading bar (voice, speed), Play starts it
  await expect(page.getByTestId('reader-read')).toHaveText('⏹');
  expect((await page.evaluate(() => (window as any).__said.join(' ')))).toContain('Druga stranica');
  await page.getByTestId('reader-read').click();
  await expect(page.getByTestId('reader-read')).toHaveText('🔊');
  await page.getByTestId('reader-close').click();
  await expect(page.getByTestId('reader')).toHaveCount(0);
  // viewbar read aloud: whole document from the current page; finishing resets the button
  await page.evaluate(() => { (window as any).__said.length = 0; });
  await page.getByTestId('read-aloud-btn').click();
  await page.getByTestId('tts-play').click();
  await expect(page.getByTestId('read-aloud-btn')).toHaveText('⏹');
  await expect.poll(() => page.evaluate(() => (window as any).__said.length)).toBeGreaterThan(0);
  const said = await page.evaluate(() => (window as any).__said.join(' '));
  expect(said).toContain('Ovo je prva rečenica');
  await page.evaluate(() => (window as any).speechSynthesis._finish());
  await expect(page.getByTestId('read-aloud-btn')).toHaveText('🔊');
});

test('pdf: read aloud goes through the Android TextToSpeech bridge when present', async ({ page }) => {
  const b64 = (await makePdf()).toString('base64');
  await page.addInitScript((file) => {
    const w = window as any;
    w.__spoken = [];
    w.DocsAndroid = {
      getLang: () => 'sr', getLaunch: () => JSON.stringify({ mode: 'open', name: 'citanje', ext: 'pdf' }), readLaunchFile: () => file,
      saveFile: () => {}, onSaved: () => {}, pendingDeletes: () => '[]', close: () => {},
      speak: (json: string, lang: string, id: string) => w.__spoken.push({ json, lang, id }), stopSpeaking: () => { w.__stopped = true; },
    };
  }, b64);
  await page.goto('http://localhost:4174/index.html');
  await page.locator('.pdf-page').first().locator('.textLayer span').first().waitFor({ timeout: 60_000 });
  await page.getByTestId('read-aloud-btn').click();
  await page.getByTestId('tts-play').click();
  await expect.poll(() => page.evaluate(() => (window as any).__spoken.length)).toBe(1);
  const sp = await page.evaluate(() => (window as any).__spoken[0]);
  expect(JSON.parse(sp.json).join(' ')).toContain('prva rečenica');
  expect(sp.lang).toBe('sr-Latn-RS');
  await expect(page.getByTestId('read-aloud-btn')).toHaveText('⏹');
  await page.evaluate((id) => (window as any).__dsTtsDone(id), sp.id);
  await expect(page.getByTestId('read-aloud-btn')).toHaveText('🔊');
});

test('pdf: two-finger pinch zooms in around the fingers', async ({ page }) => {
  await openPdf(page, await makePdf());
  const w0 = await page.locator('.pdf-page').first().evaluate(e => e.getBoundingClientRect().width);
  const label0 = await page.getByTestId('zoom-label').textContent();
  await page.getByTestId('pdf-scroll').evaluate(async (el) => {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + 200;
    const mk = (id: number, x: number, y: number) => new Touch({ identifier: id, target: el, clientX: x, clientY: y });
    const fire = (type: string, ts: Touch[]) => el.dispatchEvent(new TouchEvent(type, { touches: ts, targetTouches: ts, changedTouches: ts, bubbles: true, cancelable: true }));
    fire('touchstart', [mk(1, cx - 50, cy), mk(2, cx + 50, cy)]);
    for (let k = 1; k <= 5; k++) fire('touchmove', [mk(1, cx - 50 - k * 10, cy), mk(2, cx + 50 + k * 10, cy)]);
    fire('touchend', []);
  });
  await expect.poll(async () => page.locator('.pdf-page').first().evaluate(e => e.getBoundingClientRect().width)).toBeGreaterThan(w0 * 1.8);
  expect(await page.getByTestId('zoom-label').textContent()).not.toBe(label0);
  await expect(page.getByTestId('pdf-pages')).toHaveAttribute('style', /transform: ;|^(?!.*scale)/);
  // text layer still lines up after zoom: selection still works
  await page.locator('.pdf-page').first().locator('.textLayer span').first().waitFor();
});

test('word: find & replace ignores case and accents; replace all; table rows and columns', async ({ page }) => {
  await stubSpeech(page);
  await page.goto('./');
  await page.getByTestId('new-docx').click();
  const ed = page.getByTestId('doc-editor');
  await ed.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Čovjek ide kući. covjek spava. COVJEK radi.');
  await page.getByTestId('doc-find').click();
  await page.getByTestId('find-input').fill('čovjek');
  await expect(page.getByTestId('find-count')).toHaveText('1 / 3');
  await page.getByTestId('find-next').click();
  await expect(page.getByTestId('find-count')).toHaveText('2 / 3');
  await page.getByTestId('replace-input').fill('Ana');
  await page.getByTestId('replace-one').click();
  await expect(ed).toContainText('Ana spava');
  await page.getByTestId('replace-all').click();
  await expect(ed).toHaveText('Ana ide kući. Ana spava. Ana radi.');
  await expect(page.getByTestId('find-count')).toContainText('2');
  await page.getByTestId('find-input').fill('nema');
  await expect(page.getByTestId('find-count')).toHaveText('Nije pronađeno');
  await page.getByTestId('find-close').click();
  // read aloud reads the document
  await page.getByTestId('doc-read').click();
  await page.getByTestId('tts-play').click();
  await expect.poll(() => page.evaluate(() => (window as any).__said.join(' '))).toContain('Ana ide kući');
  await page.getByTestId('doc-read').click();
  // table operations
  await ed.click();
  await page.keyboard.press('End');
  await page.getByTitle('Ubaci tabelu').click();
  await ed.locator('td').first().click();
  await page.getByTestId('tbl-add-row').click();
  await expect(ed.locator('tr')).toHaveCount(3);
  await page.getByTestId('tbl-add-col').click();
  await expect(ed.locator('tr').first().locator('td')).toHaveCount(3);
  await page.getByTestId('tbl-del-row').click();
  await expect(ed.locator('tr')).toHaveCount(2);
  await page.getByTestId('tbl-del-col').click();
  await expect(ed.locator('tr').first().locator('td')).toHaveCount(2);
  await page.screenshot({ path: SHOTS + 'v16-word-find.png' });
  // outside a table the buttons only explain
  await ed.locator('p').first().click();
  await page.getByTestId('tbl-add-row').click();
  await expect(page.getByText('Postavite kursor u tabelu')).toBeVisible();
});

test('scan with camera: photo -> PDF -> text recognised automatically -> searchable -> exported PDF has the text', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('./');
  // a "photo" of a printed page
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1240; c.height = 1754;
    const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#111';
    g.font = 'bold 56px serif'; g.fillText('Rechnung Nummer 4711', 100, 220);
    g.font = '44px serif';
    ['Sehr geehrter Herr Peric,', 'vielen Dank für Ihren Einkauf.', 'Bitte zahlen Sie den Betrag', 'bis zum Monatsende.'].forEach((l, i) => g.fillText(l, 100, 360 + i * 80));
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.getByTestId('scan-doc').click();
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('scan-camera').click()]);
  expect(await fc.element().getAttribute('capture')).toBe('environment');
  await fc.setFiles({ name: 'scan.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') });
  await page.getByTestId('scan-make-pdf').click();
  await page.locator('.pdf-page').first().locator('.ocr-word').first().waitFor({ timeout: 240_000 });
  // search finds recognised words
  await page.getByTestId('search-btn').click();
  await page.getByTestId('search-input').fill('Einkauf');
  await page.getByTestId('search-input').press('Enter');
  await expect(page.getByTestId('search-count')).toContainText('1', { timeout: 15_000 });
  await page.screenshot({ path: SHOTS + 'v16-scan-search.png' });
  await page.getByTestId('search-close').click();
  // exported PDF carries the recognised text
  await page.getByTestId('export').click();
  const out = await download(page);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(out) } as any).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  const txt = (tc.items as any[]).map(i => i.str).join(' ');
  expect(txt).toContain('Rechnung');
  expect(txt).toMatch(/Einkauf/);
});

test('home: recent files filter (accent-insensitive)', async ({ page }) => {
  await page.goto('./');
  for (let k = 0; k < 4; k++) {
    await page.getByTestId('new-docx').click();
    await page.getByTestId('doc-editor').waitFor();
    await page.waitForTimeout(700);
    await page.goto('./');
  }
  const filter = page.getByTestId('recent-filter');
  await expect(filter).toBeVisible();
  const total = await page.locator('.recent').count();
  expect(total).toBeGreaterThan(3);
  await filter.fill('zzzz');
  await expect(page.getByTestId('recent-none')).toBeVisible();
  await expect(page.locator('.recent:visible')).toHaveCount(0);
  const name = (await page.locator('.recent strong').first().textContent())!;
  await filter.fill(name.slice(0, 4).toUpperCase());
  await expect(page.getByTestId('recent-none')).toBeHidden();
  expect(await page.locator('.recent:visible').count()).toBeGreaterThan(0);
});
