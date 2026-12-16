import { test, expect } from '@playwright/test';
import * as XLSX from 'xlsx';
import { readFileSync } from 'node:fs';
const BASE = 'https://lenciomencio.github.io/docsstudio-web/';
const SHOTS = '/workspace/docsstudio-web-screens/';

test('live: manifest, SW, editors, offline', async ({ page, context, request }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const failed: string[] = [];
  page.on('response', r => { if (r.status() >= 400) failed.push(r.status() + ' ' + r.url()); });

  const m = await request.get(BASE + 'manifest.webmanifest');
  expect(m.status()).toBe(200);
  expect(m.headers()['content-type']).toContain('manifest');
  const mj = await m.json();
  expect(mj.name).toBe('DocsStudio'); expect(mj.start_url).toBe('./'); expect(mj.display).toBe('standalone');
  const html = await (await request.get(BASE)).text();
  expect(html).toContain('rel="manifest"'); expect(html).toContain('apple-touch-icon'); expect(html).toContain('apple-mobile-web-app-capable');
  expect((await request.get(BASE + 'sw.js')).status()).toBe(200);

  await page.goto(BASE);
  await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
  const sw = await page.evaluate(async () => { const r = await navigator.serviceWorker.ready; return { scope: r.scope, active: !!r.active }; });
  console.log('SW', JSON.stringify(sw));
  expect(sw.scope).toBe(BASE); expect(sw.active).toBe(true);
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.screenshot({ path: SHOTS + 'live-01-home.png' });

  // Excel editor online, compute, export
  await page.getByTestId('new-xlsx').click();
  const fx = page.getByTestId('fx');
  const cell = (c: number, r: number) => page.locator('td[data-c="' + c + '"][data-r="' + r + '"]');
  await cell(0, 0).click(); await fx.fill('10'); await fx.press('Enter');
  await fx.fill('20,5'); await fx.press('Enter');
  await page.getByTestId('autosum').click();
  await expect(cell(0, 2)).toHaveText('30.5');
  await page.screenshot({ path: SHOTS + 'live-02-excel.png' });
  await page.getByTestId('export').click();
  await page.getByRole('button', { name: /Excel \(\.xlsx\)/ }).click();
  await page.getByTestId('download').waitFor();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download').click()]);
  const wb = XLSX.read(readFileSync((await dl.path())!), { type: 'buffer', cellFormula: true });
  expect(wb.Sheets.List1.A3.f).toBe('SUM(A1:A2)'); expect(wb.Sheets.List1.A3.v).toBe(30.5);
  await page.getByTestId('back').click();

  // other editors load (chunks lazily loaded)
  for (const [t, sel] of [['docx', '[data-testid=doc-editor]'], ['pptx', '[data-testid=stage]'], ['pdf', '.pdf-scroll']] as const) {
    await page.getByTestId('new-' + t).click();
    await expect(page.locator(sel)).toBeVisible();
    if (t === 'pdf') await expect(page.locator('.pdf-page canvas')).toBeVisible();
    await page.screenshot({ path: SHOTS + 'live-03-' + t + '.png' });
    await page.getByTestId('back').click();
    await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
  }

  // offline: reload, open each editor, create new files
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
  await expect(page.locator('.recent')).toHaveCount(4);
  for (const [t, sel] of [['xlsx', '[data-testid=fx]'], ['docx', '[data-testid=doc-editor]'], ['pptx', '[data-testid=stage]'], ['pdf', '.pdf-scroll']] as const) {
    await page.getByTestId('new-' + t).click();
    await expect(page.locator(sel)).toBeVisible();
    await page.getByTestId('back').click();
  }
  await page.screenshot({ path: SHOTS + 'live-04-offline-home.png' });
  await context.setOffline(false);

  console.log('HTTP >=400:', JSON.stringify(failed));
  console.log('Console errors:', JSON.stringify(errors));
  expect(failed).toEqual([]);
  expect(errors.filter(e => !/favicon|Loading aborted/.test(e))).toEqual([]);
});
