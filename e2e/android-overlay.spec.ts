import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

// v1.6.1: on Dario's phone the PDF viewer (Zeugnis) was dimmed and the top bar / view bar
// ("Podijeli tekst", "Kopiraj stranicu", icons) did not react, while the bottom bar worked.
// Cause: the "Podijeli tekst" dialog stayed open, and the Android back button left the document
// without closing it. Dialogs live on <body>, and on Android leaving a document does not clear
// the page, so the dimmed backdrop stayed over the viewer the next time a document was opened.
const URL = 'http://localhost:4174/index.html';
test.use({ viewport: { width: 411, height: 860 }, deviceScaleFactor: 2.625, hasTouch: true, isMobile: true });

async function bootPdf(page: Page, bytes: Buffer) {
  const b64 = bytes.toString('base64');
  await page.addInitScript((file) => {
    const w = window as any;
    w.__calls = [];
    w.__file = file;
    w.DocsAndroid = {
      getLang: () => 'sr',
      getLaunch: () => JSON.stringify({ mode: 'open', name: 'AMK Zeugnis_compressed', ext: 'pdf' }),
      readLaunchFile: () => w.__file,
      saveFile: (n: string, m: string, b: string, a: string) => w.__calls.push({ fn: 'saveFile', a }),
      onSaved: () => {}, pendingDeletes: () => '[]',
      close: () => w.__calls.push({ fn: 'close' }),
      copyText: (t: string) => w.__calls.push({ fn: 'copyText', text: t }),
      shareText: (t: string) => w.__calls.push({ fn: 'shareText', text: t }),
      speak: () => {}, stopSpeaking: () => {},
    };
  }, b64);
  await page.goto(URL);
}
const calls = (page: Page) => page.evaluate(() => (window as any).__calls as { fn: string; text?: string }[]);
async function tapId(page: Page, id: string) {
  const e = page.getByTestId(id);
  await e.scrollIntoViewIfNeeded();
  await e.tap({ timeout: 8000 });
  await page.waitForTimeout(400);
}
async function hits(page: Page) {
  return page.evaluate(() => {
    const hit = (sel: string) => { const e = document.querySelector(sel) as HTMLElement | null; if (!e) return 'missing'; e.scrollIntoView({ inline: 'nearest', block: 'nearest' }); const r = e.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return t && (t === e || e.contains(t)) ? 'ok' : 'blocked'; };
    return { backdrops: document.querySelectorAll('.backdrop').length, readers: document.querySelectorAll('.reader').length,
      share: hit('[data-testid=share-text-btn]'), copy: hit('[data-testid=copy-page-now]'), pages: hit('[data-testid=pages-btn]'), tools: hit('[data-testid=tools-btn]'), back: hit('[data-testid=back]'), save: hit('[data-testid=export]'), bottom: hit('[data-testid=tool-view]') };
  });
}
const allOk = { backdrops: 0, readers: 0, share: 'ok', copy: 'ok', pages: 'ok', tools: 'ok', back: 'ok', save: 'ok', bottom: 'ok' };
async function waitOcr(page: Page) {
  await page.locator('.pdf-page').first().locator('.textLayer').waitFor({ timeout: 60_000 });
  await page.locator('.pdf-page').first().locator('.ocr-word').first().waitFor({ timeout: 240_000 });
  await expect(page.getByTestId('ocr-progress')).toBeHidden({ timeout: 240_000 });
}

test('android back closes the share dialog instead of leaving it over the viewer; copy page and share text work after OCR', async ({ page }) => {
  test.setTimeout(400_000);
  await bootPdf(page, readFileSync('/workspace/amk-zeugnis/amk.pdf'));
  await waitOcr(page);
  expect(await hits(page)).toEqual(allOk);

  // "Kopiraj stranicu" copies the recognised text through the Android clipboard
  await tapId(page, 'copy-page-now');
  let c = await calls(page);
  const copied = c.filter(x => x.fn === 'copyText').pop();
  expect(copied && (copied.text!.match(/\p{L}/gu) || []).length).toBeGreaterThan(400);

  // "Podijeli tekst" opens the chooser, which shows its panel
  await tapId(page, 'share-text-btn');
  await expect(page.locator('.backdrop .modal')).toBeVisible();
  await expect(page.getByText('Cijeli dokument')).toBeVisible();
  // system back: closes the dialog only, stays in the document
  await page.evaluate(() => (window as any).__dsBack());
  await page.waitForTimeout(400);
  expect(await hits(page)).toEqual(allOk);
  expect((await calls(page)).some(x => x.fn === 'close')).toBe(false);
  await expect(page.locator('.pdf-page').first()).toBeVisible();

  // share again and pick "Ova stranica": the Android share sheet gets the page text
  await tapId(page, 'share-text-btn');
  await page.getByText(/^Ova stranica/).tap();
  await page.waitForTimeout(500);
  c = await calls(page);
  const shared = c.filter(x => x.fn === 'shareText').pop();
  expect(shared && (shared.text!.match(/\p{L}/gu) || []).length).toBeGreaterThan(400);
  expect(await hits(page)).toEqual(allOk);

  // whole document
  await tapId(page, 'share-text-btn');
  await page.getByText('Cijeli dokument').tap();
  await page.waitForTimeout(800);
  const sharedAll = (await calls(page)).filter(x => x.fn === 'shareText').pop();
  expect(sharedAll!.text!.length).toBeGreaterThan(shared!.text!.length);

  // tapping the dimmed area outside the dialog closes it
  await tapId(page, 'share-text-btn');
  await page.touchscreen.tap(200, 250);
  await page.waitForTimeout(400);
  expect(await hits(page)).toEqual(allOk);

  // back with no dialog leaves the document (native close)
  await page.evaluate(() => (window as any).__dsBack());
  await page.waitForTimeout(600);
  expect((await calls(page)).some(x => x.fn === 'close')).toBe(true);
  expect(await page.locator('.backdrop').count()).toBe(0);
});

test('a dialog left open never stays over the next document, and an invisible dialog panel cannot block taps', async ({ page }) => {
  test.setTimeout(400_000);
  await bootPdf(page, readFileSync('/workspace/amk-zeugnis/amk.pdf'));
  await waitOcr(page);

  // leave the document (top bar back) while the tools dialog is open
  await tapId(page, 'tools-btn');
  await expect(page.locator('.backdrop')).toHaveCount(1);
  await page.evaluate(() => { location.hash = '#/'; });
  await page.waitForTimeout(800);
  expect(await page.locator('.backdrop').count()).toBe(0);

  // reading view is closed by back as well
  await bootPdf(page, readFileSync('/workspace/amk-zeugnis/amk.pdf'));
  await waitOcr(page);
  await tapId(page, 'reflow-btn');
  await expect(page.getByTestId('reader')).toBeVisible();
  await page.evaluate(() => (window as any).__dsBack());
  await page.waitForTimeout(400);
  expect(await hits(page)).toEqual(allOk);

  // sequences: selection, pinch, reading view, read aloud
  await page.evaluate(() => { const l = document.querySelector('.pdf-page .textLayer')!; const r = document.createRange(); r.selectNodeContents(l); const s = getSelection()!; s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new Event('selectionchange')); });
  await page.getByTestId('pdf-scroll').evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + 200;
    const mk = (id: number, x: number, y: number) => new Touch({ identifier: id, target: el, clientX: x, clientY: y });
    const fire = (type: string, ts: Touch[]) => el.dispatchEvent(new TouchEvent(type, { touches: ts, targetTouches: ts, changedTouches: ts, bubbles: true, cancelable: true }));
    fire('touchstart', [mk(1, cx - 50, cy), mk(2, cx + 50, cy)]);
    for (let k = 1; k <= 5; k++) fire('touchmove', [mk(1, cx - 50 - k * 10, cy), mk(2, cx + 50 + k * 10, cy)]);
    fire('touchend', []);
  });
  await page.waitForTimeout(800);
  await tapId(page, 'reflow-btn');
  await page.getByTestId('reader-close').tap();
  await tapId(page, 'read-aloud-btn');
  await tapId(page, 'read-aloud-btn');
  expect(await hits(page)).toEqual(allOk);

  // a backdrop whose panel is pushed off the screen (e.g. viewport offset) is closed automatically
  await tapId(page, 'share-text-btn');
  await expect(page.locator('.backdrop')).toHaveCount(1);
  await page.evaluate(() => { const m = document.querySelector('.modal') as HTMLElement; m.style.transform = 'translateY(2000px)'; m.style.animation = 'none'; });
  await expect(page.locator('.backdrop')).toHaveCount(0, { timeout: 5000 });
  expect(await hits(page)).toEqual(allOk);
  // a backdrop without a panel at all is removed
  await page.evaluate(() => { const b = document.createElement('div'); b.className = 'backdrop'; document.body.appendChild(b); });
  await page.touchscreen.tap(200, 300);
  await expect(page.locator('.backdrop')).toHaveCount(0, { timeout: 5000 });
  expect(await hits(page)).toEqual(allOk);
  await tapId(page, 'copy-page-now');
  expect((await calls(page)).some(x => x.fn === 'copyText')).toBe(true);
});
