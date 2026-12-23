import { test, expect } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// Gemini and DeepSeek both have a (fake) key. DeepSeek is chosen in the dialog and fails in the second batch.
for (const [name, fail, msg] of [
  ['402', { status: 402, body: JSON.stringify({ error: { message: 'Insufficient Balance' } }) }, 'DeepSeek: Insufficient Balance'],
  ['unfinished answer', { status: 200, body: '\n\n' }, 'DeepSeek: Veza je prekinuta'],
] as const) test('PDF translation shows the DeepSeek error and never calls Gemini: ' + name, async ({ page }) => {
  const calls: string[] = [];
  await page.addInitScript(() => localStorage.setItem('ds_translate_engine_v1', 'ai:deepseek'));
  await page.route(/googleapis\.com|groq\.com|deepseek\.com/, async r => {
    const host = new URL(r.request().url()).host;
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
    calls.push(host);
    const headers = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };
    if (host !== 'api.deepseek.com') return r.abort('namenotresolved');
    if (calls.length > 1) return r.fulfill({ ...fail, headers });
    const text = JSON.parse(r.request().postData()!).messages[1].content as string;
    return r.fulfill({ status: 200, headers, body: JSON.stringify({ choices: [{ message: { content: [...text.matchAll(/^\[\[(\d+)\]\]/gm)].map(m => '[[' + m[1] + ']] Unos').join('\n') } }] }) });
  });
  await page.goto('/');
  await page.evaluate(k => localStorage.setItem(k, JSON.stringify({ provider: 'gemini', model: '', models: { deepseek: 'deepseek-flash' }, apiKeys: { gemini: 'fake-g', groq: 'fake-q', deepseek: 'fake-d' } })), 'ds_ai_settings_v1');
  await page.reload();
  const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < 3; p++) { const pg = d.addPage([595, 842]); for (let i = 0; i < 35; i++) pg.drawText('Eintrag Nummer ' + (p * 35 + i), { x: 50, y: 800 - i * 22, size: 9, font: f }); }
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
  await fc.setFiles({ name: 'Handbuch.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await d.save()) });
  await page.getByTestId('pdf-translate-btn').click();
  await expect(page.getByTestId('pdftr-engine')).toHaveValue('ai:deepseek');
  await page.getByTestId('pdftr-start').click();
  await page.getByTestId('ai-confirm-once').click();
  await expect(page.getByTestId('pdftr-status')).toContainText(msg, { timeout: 30_000 });
  expect(calls).toEqual(['api.deepseek.com', 'api.deepseek.com']);
});
