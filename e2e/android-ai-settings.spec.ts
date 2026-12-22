import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
const URL = 'http://localhost:4174/index.html';
test.use({ viewport: { width: 360, height: 780 } });
test('android: AI panel with no key shows full settings, gear toggles back to chat', async ({ page }) => {
  const b64 = readFileSync('/workspace/pixelpad/app/src/test/resources/textpos_sample.pdf').toString('base64');
  await page.addInitScript((file) => {
    (window as any).DocsAndroid = { getLang: () => 'sr', getLaunch: () => JSON.stringify({ mode: 'open', name: 'sample', ext: 'pdf' }),
      readLaunchFile: () => file, saveFile: () => {}, onSaved: () => {}, pendingDeletes: () => '[]', close: () => {}, copyText: () => {}, shareText: () => {} };
  }, b64);
  await page.goto(URL);
  const btn = page.getByTestId('ai-panel-btn');
  await btn.waitFor({ timeout: 60_000 });
  await btn.click();
  const box = page.locator('.ai-settings');
  await expect(box).toBeVisible();
  expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(250);
  for (const id of ['ai-provider', 'ai-model', 'ai-key', 'ai-test-btn', 'ai-save-settings']) {
    const el = page.getByTestId(id);
    await el.scrollIntoViewIfNeeded();
    await expect(el).toBeInViewport();
  }
  await expect(page.getByTestId('ai-chat')).toBeHidden();
  await page.getByTestId('ai-settings-btn').click();
  await expect(box).toBeHidden();
  await expect(page.getByTestId('ai-chat')).toBeVisible();
  await expect(page.getByTestId('ai-summarize')).toBeVisible();
  await expect(page.getByTestId('ai-input')).toBeVisible();
  await page.getByTestId('ai-settings-btn').click();
  await expect(box).toBeVisible();
  await expect(page.getByTestId('ai-input')).toBeHidden();
});
