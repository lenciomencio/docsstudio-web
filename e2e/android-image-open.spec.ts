import { test, expect, Page } from '@playwright/test';

const URL = 'http://localhost:4174/index.html';

// Valid 1x1 red PNG (67 bytes)
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Valid 1x1 JPEG
const TINY_JPG_B64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

async function boot(page: Page, launch: object, opts: { lang?: string; file?: string } = {}) {
  await page.addInitScript(([launch, lang, file]) => {
    const w = window as any;
    w.__calls = [];
    w.DocsAndroid = {
      getLang: () => lang,
      getLaunch: () => JSON.stringify(launch),
      readLaunchFile: () => file,
      saveFile: (name: string, mime: string, b64: string, action: string) => w.__calls.push({ fn: 'saveFile', name, mime, b64, action }),
      onSaved: (id: string, name: string, type: string) => w.__calls.push({ fn: 'onSaved', id, name, type }),
      pendingDeletes: () => '[]',
      close: () => w.__calls.push({ fn: 'close' }),
    };
  }, [launch, opts.lang ?? 'sr', opts.file ?? ''] as const);
  await page.goto(URL);
}

const calls = (page: Page) => page.evaluate(() => (window as any).__calls as any[]);

test('android: open PNG with ext + mime opens as PDF, never spreadsheet', async ({ page }) => {
  await boot(page, { mode: 'open', name: 'Slika', ext: 'png', mime: 'image/png' }, { file: TINY_PNG_B64 });
  await expect(page.locator('#pdf-pages, [data-testid="pdf-pages"], .pdf-page').first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect.poll(async () => (await calls(page)).some(c => c.fn === 'onSaved' && c.type === 'pdf')).toBe(true);
});

test('android: open PNG with empty ext and no mime (content URI) opens as PDF via magic bytes', async ({ page }) => {
  await boot(page, { mode: 'open', name: 'content_image_42', ext: '' }, { file: TINY_PNG_B64 });
  await expect(page.locator('#pdf-pages, [data-testid="pdf-pages"], .pdf-page').first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect.poll(async () => (await calls(page)).some(c => c.fn === 'onSaved' && c.type === 'pdf')).toBe(true);
});

test('android: open JPEG with mime only opens as PDF', async ({ page }) => {
  await boot(page, { mode: 'open', name: 'Foto', ext: '', mime: 'image/jpeg' }, { file: TINY_JPG_B64 });
  await expect(page.locator('#pdf-pages, [data-testid="pdf-pages"], .pdf-page').first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect.poll(async () => (await calls(page)).some(c => c.fn === 'onSaved' && c.type === 'pdf')).toBe(true);
});

test('android: open unsupported binary with no ext shows unsupported error, never spreadsheet', async ({ page }) => {
  const randomB64 = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).toString('base64');
  await boot(page, { mode: 'open', name: 'unknown_blob', ext: '' }, { file: randomB64 });
  const toastEl = page.locator('.toast').first();
  await expect(toastEl).toBeVisible({ timeout: 10000 });
  await expect(toastEl).not.toContainText(/not a spreadsheet/i);
});
