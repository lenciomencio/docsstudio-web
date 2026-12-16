import { test, expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';

// Android v4.3: a PDF opened in the app lands in the pdf.js viewer, whose text layer is selectable
// right away (long-press -> system Copy / Share). Fake bridge records clipboard / share calls.
const URL = 'http://localhost:4174/index.html';

async function bootPdf(page: Page, bytes: Buffer, lang = 'en') {
  const b64 = bytes.toString('base64');
  await page.addInitScript(([file, lang]) => {
    const w = window as any;
    w.__calls = [];
    w.DocsAndroid = {
      getLang: () => lang,
      getLaunch: () => JSON.stringify({ mode: 'open', name: 'sample', ext: 'pdf' }),
      readLaunchFile: () => file,
      saveFile: () => {},
      onSaved: (id: string, name: string, type: string) => w.__calls.push({ fn: 'onSaved', id, type }),
      pendingDeletes: () => '[]',
      close: () => {},
      copyText: (t: string) => w.__calls.push({ fn: 'copyText', text: t }),
      shareText: (t: string) => w.__calls.push({ fn: 'shareText', text: t }),
    };
  }, [b64, lang] as const);
  await page.goto(URL);
}
const calls = (page: Page) => page.evaluate(() => (window as any).__calls as any[]);

test('android: opened PDF is selectable by default and Copy page / Share text use the Android bridge', async ({ page }) => {
  await bootPdf(page, readFileSync('/workspace/pixelpad/app/src/test/resources/textpos_sample.pdf'), 'sr');
  const span = page.locator('.pdf-page').first().locator('.textLayer span').filter({ hasText: 'Hello world' }).first();
  await span.waitFor({ timeout: 60_000 });
  // default tool is view: text layer receives touches and is selectable, no mode to switch on
  await expect(page.locator('.pdf-editor, body')).not.toHaveClass(/drawing/);
  const css = await span.evaluate((e) => { const s = getComputedStyle(e); return { us: s.userSelect, pe: getComputedStyle(e.parentElement!).pointerEvents }; });
  expect(css.us).toBe('text');
  expect(css.pe).not.toBe('none');
  // selecting text (what a long-press does) shows the selection bar with Copy and Share
  await page.evaluate(() => {
    const s = [...document.querySelectorAll('.textLayer span')].find(e => e.textContent!.includes('Hello world'))!;
    const r = document.createRange(); r.selectNodeContents(s);
    const sel = getSelection()!; sel.removeAllRanges(); sel.addRange(r);
  });
  await expect(page.getByTestId('sel-bar')).toBeVisible();
  await page.getByTestId('mk-copy').click();
  await expect.poll(async () => (await calls(page)).filter(c => c.fn === 'copyText').map(c => c.text).join('|')).toContain('Hello world');
  await page.getByTestId('mk-share').click();
  await expect.poll(async () => (await calls(page)).filter(c => c.fn === 'shareText').map(c => c.text).join('|')).toContain('Hello world');
  // "Copy page" button copies the current page through the Android clipboard
  await page.evaluate(() => getSelection()!.removeAllRanges());
  await page.getByTestId('copy-page-now').click();
  await expect.poll(async () => (await calls(page)).filter(c => c.fn === 'copyText').length).toBe(2);
  expect((await calls(page)).filter(c => c.fn === 'copyText')[1].text).toContain('Hello world from DocsStudio');
  await page.screenshot({ path: '/workspace/docsstudio-web-screens/v43-android-pdf-copy.png' });
});

test('android: scanned page without text offers OCR', async ({ page }) => {
  const d = await PDFDocument.create();
  d.addPage([595, 842]);
  await bootPdf(page, Buffer.from(await d.save()));
  await page.locator('.pdf-page').first().waitFor({ timeout: 60_000 });
  await page.getByTestId('copy-page-now').click();
  await expect(page.getByTestId('no-text-ocr')).toBeVisible();
  await expect(page.getByTestId('no-text-ocr-btn')).toBeVisible();
});
