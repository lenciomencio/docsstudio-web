import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
const URL = 'http://localhost:4174/index.html';
test.use({ viewport: { width: 360, height: 780 } });
test('android: AI reply markdown renders cleanly, confirms external send, and translate offers 21 languages', async ({ page }) => {
  const b64 = readFileSync('/workspace/pixelpad/app/src/test/resources/textpos_sample.pdf').toString('base64');
  await page.addInitScript((file) => {
    localStorage.setItem('ds_ai_settings_v1', JSON.stringify({ provider: 'gemini', model: 'gemini-3.5-flash-lite', apiKeys: { gemini: 'AIzaTest' } }));
    (window as any).DocsAndroid = { getLang: () => 'sr', getLaunch: () => JSON.stringify({ mode: 'open', name: 'sample', ext: 'pdf' }),
      readLaunchFile: () => file, saveFile: () => {}, onSaved: () => {}, pendingDeletes: () => '[]', close: () => {}, copyText: () => {}, shareText: () => {} };
  }, b64);
  const md = '### Pregled\n**Ključne tačke:**\n* **Povećanje cijene struje:** 10 €\n- `IBAN` <img src=x onerror="window.__xss=1">';
  await page.route('**/generativelanguage.googleapis.com/**', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ candidates: [{ content: { parts: [{ text: md }] } }] }) }));
  await page.goto(URL);
  await page.getByTestId('ai-panel-btn').click({ timeout: 60_000 });
  await expect(page.getByTestId('ai-lang').locator('option')).toHaveCount(21);
  await page.getByTestId('ai-summarize').click();
  await expect(page.getByTestId('ai-confirm-modal')).toBeVisible();
  await page.getByTestId('ai-confirm-once').click();
  const msg = page.locator('.ai-msg-assistant .ai-msg-text').last();
  await expect(msg).toContainText('• Povećanje cijene struje: 10 €');
  expect(await msg.textContent()).not.toContain('*');
  await expect(msg.locator('strong')).toHaveCount(2);
  await expect(msg.locator('.ai-md-h3')).toHaveText('Pregled');
  await expect(msg.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
});
