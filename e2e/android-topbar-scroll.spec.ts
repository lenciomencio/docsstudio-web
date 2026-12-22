import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
const URL = 'http://localhost:4174/index.html';
test.use({ viewport: { width: 360, height: 760 } });
test('android: PDF top bar scrolls horizontally, Back stays fixed, last icon reachable', async ({ page }) => {
  const b64 = readFileSync('/workspace/pixelpad/app/src/test/resources/textpos_sample.pdf').toString('base64');
  await page.addInitScript((file) => {
    (window as any).DocsAndroid = { getLang: () => 'sr', getLaunch: () => JSON.stringify({ mode: 'open', name: 'sample', ext: 'pdf' }),
      readLaunchFile: () => file, saveFile: () => {}, onSaved: () => {}, pendingDeletes: () => '[]', close: () => {}, copyText: () => {}, shareText: () => {} };
  }, b64);
  await page.goto(URL);
  const bar = page.getByTestId('topbar-actions');
  await bar.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(500);
  const r = await bar.evaluate((el) => { el.scrollLeft = el.scrollWidth; const last = el.lastElementChild!.getBoundingClientRect();
    return { sw: el.scrollWidth, cw: el.clientWidth, right: last.right, vw: innerWidth, ox: getComputedStyle(el).overflowX }; });
  expect(r.ox).toBe('auto');
  expect(r.right).toBeLessThanOrEqual(r.vw);
  const back = await page.getByTestId('back').boundingBox();
  expect(back!.x).toBeGreaterThanOrEqual(0);
  expect(back!.x).toBeLessThan(20);
});
