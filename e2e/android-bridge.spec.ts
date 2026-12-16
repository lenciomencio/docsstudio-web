import { test, expect, Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { pptxToPres } from '../src/core/pptmodel';

// Runs the Android WebView build (dist-android, served on :4174) with a fake window.DocsAndroid bridge.
const URL = 'http://localhost:4174/index.html';
const SHOTS = '/workspace/docsstudio-web-screens/';

async function boot(page: Page, launch: object, opts: { lang?: string; file?: string; deletes?: string[] } = {}) {
  await page.addInitScript(([launch, lang, file, deletes]) => {
    const w = window as any;
    w.__calls = [];
    w.DocsAndroid = {
      getLang: () => lang,
      getLaunch: () => JSON.stringify(launch),
      readLaunchFile: () => file,
      saveFile: (name: string, mime: string, b64: string, action: string) => w.__calls.push({ fn: 'saveFile', name, mime, b64, action }),
      onSaved: (id: string, name: string, type: string) => w.__calls.push({ fn: 'onSaved', id, name, type }),
      pendingDeletes: () => JSON.stringify(deletes),
      close: () => w.__calls.push({ fn: 'close' }),
    };
  }, [launch, opts.lang ?? 'en', opts.file ?? '', opts.deletes ?? []] as const);
  await page.goto(URL);
}
const calls = (page: Page) => page.evaluate(() => (window as any).__calls as any[]);

test('android: new spreadsheet in sr-Cyrl, formulas, export to Downloads, back closes', async ({ page }) => {
  await boot(page, { mode: 'new', type: 'xlsx' }, { lang: 'sr-Cyrl' });
  const fx = page.getByTestId('fx');
  await expect(fx).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('sr-Cyrl');
  await expect(page.getByTestId('lang-select')).toBeHidden();
  const cell = (c: number, r: number) => page.locator('td[data-c="' + c + '"][data-r="' + r + '"]');
  await cell(0, 0).click(); await fx.fill('2,5'); await fx.press('Enter');
  await fx.fill('4'); await fx.press('Enter');
  await fx.fill('=SUM(A1:A2)'); await fx.press('Enter');
  await expect(cell(0, 2)).toHaveText('6.5');
  await page.screenshot({ path: SHOTS + 'android-webview-xlsx-sr-Cyrl.png' });
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /Excel \(\.xlsx\)/ }).click();
  await page.getByTestId('download').click();
  const save = (await calls(page)).find(c => c.fn === 'saveFile');
  expect(save.action).toBe('downloads');
  expect(save.name).toMatch(/\.xlsx$/);
  const wb = XLSX.read(Buffer.from(save.b64, 'base64'), { type: 'buffer', cellFormula: true });
  expect(wb.Sheets[wb.SheetNames[0]].A3.f).toBe('SUM(A1:A2)');
  const saved = (await calls(page)).filter(c => c.fn === 'onSaved');
  expect(saved.length).toBeGreaterThan(0);
  expect(saved[0].type).toBe('xlsx');
  // native back button
  await page.evaluate(() => (window as any).__dsBack());
  await expect.poll(async () => (await calls(page)).some(c => c.fn === 'close')).toBe(true);
  // resume the same document later
  const id = saved[0].id;
  await page.evaluate(() => { (window as any).__calls = []; });
  await page.evaluate((id) => { (window as any).DocsAndroid.getLaunch = () => JSON.stringify({ mode: 'resume', id }); }, id);
  await page.reload();
});

test('android: import pptx, edit, share', async ({ page }) => {
  const { presToPptx, newPres } = await import('../src/core/pptmodel');
  const bytes = await presToPptx(newPres({ title: 'Uvoz', subtitle: 'x', heading: 'h', body: 'b' }));
  await boot(page, { mode: 'open', name: 'prezentacija', ext: 'pptx' }, { lang: 'ar', file: Buffer.from(bytes).toString('base64') });
  await expect(page.getByTestId('stage')).toContainText('Uvoz');
  expect(await page.evaluate(() => document.documentElement.dir)).toBe('rtl');
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /PowerPoint \(\.pptx\)/ }).click();
  await page.getByTestId('android-share').click();
  const save = (await calls(page)).find(c => c.fn === 'saveFile');
  expect(save.action).toBe('share');
  const pres = await pptxToPres(Buffer.from(save.b64, 'base64'));
  expect(pres.slides[0].elements.map(e => e.text)).toContain('Uvoz');
});

test('android: resume by id and pending deletes', async ({ page }) => {
  await boot(page, { mode: 'new', type: 'pptx' }, { lang: 'hr' });
  await expect(page.getByTestId('stage')).toBeVisible();
  await expect.poll(async () => (await calls(page)).some(c => c.fn === 'onSaved')).toBe(true);
  const id = (await calls(page)).find(c => c.fn === 'onSaved').id;
  const ctx = page.context();
  const p2 = await ctx.newPage();
  await boot(p2, { mode: 'resume', id }, { lang: 'hr' });
  await expect(p2.getByTestId('stage')).toBeVisible();
  const p3 = await ctx.newPage();
  await boot(p3, { mode: 'resume', id }, { lang: 'hr', deletes: [id] });
  await expect(p3.getByText('Datoteka nije pronađena')).toBeVisible();
  await expect.poll(async () => (await calls(p3)).some(c => c.fn === 'close'), { timeout: 5000 }).toBe(true);
});
