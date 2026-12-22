import { test, expect, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
const URL = 'http://localhost:4174/index.html';
test.use({ viewport: { width: 412, height: 915 } });

/** Page 1: text lines in the middle, a blue stain over the last line and one at the bottom edge. Page 2: plain text. */
async function samplePdf(extra = ''): Promise<string> {
  const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica);
  const p = d.addPage([595, 842]);
  p.drawEllipse({ x: 380, y: 470, xScale: 60, yScale: 40, color: rgb(0.3, 0.5, 0.95) });
  p.drawEllipse({ x: 60, y: 40, xScale: 40, yScale: 25, color: rgb(0.7, 0.8, 1) });
  for (let i = 0; i < 12; i++) p.drawText('Kontoauszug Zeile ' + (i + 1) + ' Betrag 12,50 EUR ' + extra, { x: 150, y: 690 - i * 20, size: 12, font: f });
  d.addPage([595, 842]).drawText('Druga stranica', { x: 100, y: 700, size: 14, font: f });
  return Buffer.from(await d.save()).toString('base64');
}
async function open(page: Page, b64: string, key = true) {
  await page.addInitScript(([file, k]) => {
    if (k) localStorage.setItem('ds_ai_settings_v1', JSON.stringify({ provider: 'gemini', model: 'gemini-3.5-flash-lite', apiKeys: { gemini: 'AIzaTest' } }));
    (window as any).__saves = [];
    (window as any).DocsAndroid = { getLang: () => 'sr', getLaunch: () => JSON.stringify({ mode: 'open', name: 'izvod', ext: 'pdf' }), readLaunchFile: () => file,
      saveFile: (_n: string, _m: string, data: string, action: string) => (window as any).__saves.push({ data, action }), onSaved: () => {}, pendingDeletes: () => '[]', close: () => {}, copyText: () => {}, shareText: () => {} };
  }, [b64, key ? '1' : ''] as const);
  await page.goto(URL);
  await expect(page.locator('.pdf-page').first().locator('canvas')).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => look(page).then(l => l.dark), { timeout: 20_000 }).toBeGreaterThan(50);
}
/** What the viewer really shows on page 1. */
const look = (page: Page) => page.evaluate(() => {
  const el = document.querySelector('.pdf-page') as HTMLElement, c = el.querySelector('canvas')!;
  const d = c.width ? c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data : new Uint8ClampedArray();
  let blue = 0, dark = 0;
  for (let i = 0; i < d.length; i += 4) { if (d[i + 2] - d[i] > 30) blue++; if (d[i] + d[i + 1] + d[i + 2] < 200 && d[i + 3] > 0) dark++; }
  return { blue, dark, ratio: +(el.clientHeight / el.clientWidth).toFixed(2), pages: document.querySelectorAll('.pdf-page').length, text: (el.querySelector('.textLayer')?.textContent ?? '').replace(/\s+/g, ' ') };
});
const mockAi = async (page: Page, replies: string[], seen: any[]) => page.route('**/generativelanguage.googleapis.com/**', r => {
  seen.push(r.request().postDataJSON());
  return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ candidates: [{ content: { parts: [{ text: replies.shift() ?? '{"reply":"?","actions":[]}' }] } }] }) });
});
const say = async (page: Page, t: string) => { await page.getByTestId('ai-input').fill(t); await page.getByTestId('ai-send').click(); };
const printed = async (page: Page) => {
  const n = await page.evaluate(() => (window as any).__saves.length);
  await page.getByTestId('pdf-print-btn').evaluate((b: HTMLElement) => b.click());
  await expect.poll(() => page.evaluate(() => (window as any).__saves.length), { timeout: 20_000 }).toBe(n + 1);
  return PDFDocument.load(Buffer.from(await page.evaluate(() => (window as any).__saves.at(-1).data), 'base64'));
};

test('AI executive mode: a mocked AI answer edits the real PDF and Undo restores it', async ({ page }) => {
  const seen: any[] = [], errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await mockAi(page, [
    '```json\n{"reply":"Uklanjam mrlju kod potpisa i isijecam izvod.","actions":[{"action":"crop_page","page":1,"auto":true},{"action":"remove_stain","page":1,"color":"blue"},{"action":"enhance_for_print","page":1}]}\n```',
    '{"reply":"Iznos je 12,50 EUR.","actions":[]}',
    '{"reply":"Brišem.","actions":[{"action":"delete_pages","pages":[7]}]}',
  ], seen);
  await open(page, await samplePdf());
  const before = await look(page);
  expect(before.blue).toBeGreaterThan(500);
  await page.getByTestId('ai-panel-btn').click();
  await expect(page.getByTestId('ai-exec-toggle')).toBeChecked();
  await say(page, 'Sredi mi ovaj bankovni izvod da izgleda uredno');
  // the picture is announced before anything leaves the device
  await expect(page.getByTestId('ai-confirm-modal')).toContainText('slika trenutne strane');
  await expect(page.getByTestId('ai-send-image-toggle')).toBeChecked();
  await page.getByTestId('ai-confirm-session').click();
  const card = page.getByTestId('ai-exec-card').last();
  await expect(card).toContainText('Uklonjena boja: plava (strana 1)', { timeout: 30_000 });
  await expect(card).toContainText('Isječeno oko sadržaja (strana 1)');
  await page.screenshot({ path: 'test-results/ai-exec-card.png' });
  expect(seen[0].contents.at(-1).parts[1].inline_data.mime_type).toBe('image/jpeg');
  expect(Buffer.from(seen[0].contents.at(-1).parts[1].inline_data.data, 'base64').subarray(0, 2).toString('hex')).toBe('ffd8');
  expect(seen[0].system_instruction.parts[0].text).toContain('Colour blue');

  await expect.poll(() => look(page).then(l => l.dark), { timeout: 20_000 }).toBeGreaterThan(50);
  const after = await look(page);
  expect(after.blue).toBe(0);
  expect(after.ratio).toBeLessThan(1.1);
  expect(after.pages).toBe(2);
  await expect.poll(() => look(page).then(l => l.text)).toContain('Kontoauszug Zeile 12');  // still selectable
  const out = await printed(page);
  expect(out.getPage(0).getCropBox().height).toBeLessThan(330);
  expect(out.getPage(1).getCropBox().height).toBe(842);
  await page.getByTestId('ai-exec-view').click();
  await expect(page.getByTestId('ai-panel')).toBeHidden();
  await page.screenshot({ path: 'test-results/ai-exec-after.png' });
  await page.getByTestId('ai-panel-btn').click();

  // questions stay ordinary answers, impossible actions change nothing
  await say(page, 'Koliki je iznos?');
  await expect(page.locator('.ai-msg-assistant').last()).toContainText('Iznos je 12,50 EUR.');
  await say(page, 'Izbaci sedmu stranu molim te lijepo hvala');
  await expect(page.locator('.ai-msg-assistant').last()).toContainText('ništa nije promijenjeno');
  await expect(page.getByTestId('ai-exec-card')).toHaveCount(1);

  await page.getByTestId('ai-exec-undo').click();
  await expect(page.getByTestId('ai-exec-undone')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('ai-exec-undo')).toHaveCount(0);
  await expect.poll(() => look(page).then(l => ({ blue: l.blue, dark: l.dark, ratio: l.ratio, pages: l.pages })), { timeout: 20_000 }).toEqual({ blue: before.blue, dark: before.dark, ratio: before.ratio, pages: 2 });
  expect((await printed(page)).getPage(0).getCropBox().height).toBe(842);
  expect(errors).toEqual([]);
});

test('AI executive mode: common commands run on the device, without a key or network', async ({ page }) => {
  let calls = 0;
  await page.route(/googleapis|x\.ai|groq/, r => { calls++; return r.abort(); });
  await open(page, await samplePdf(), false);
  await page.getByTestId('ai-panel-btn').click();
  await page.getByTestId('ai-settings-btn').click();   // without a key the settings open first
  await say(page, 'isijeci oko teksta, ukloni plavu mrlju i prebaci u crno bijelo za štampu');
  await expect(page.getByTestId('ai-exec-undo')).toBeEnabled({ timeout: 30_000 });
  await expect.poll(() => look(page).then(l => [l.blue, l.ratio < 1.1, l.dark > 50]), { timeout: 20_000 }).toEqual([0, true, true]);
  const upright = (await look(page)).ratio;
  expect(Math.abs(upright - 1)).toBeGreaterThan(0.03);
  await say(page, 'rotiraj stranicu');
  await expect(page.getByTestId('ai-exec-undo')).toHaveCount(2, { timeout: 20_000 });
  await expect.poll(() => look(page).then(l => l.ratio)).toBeCloseTo(1 / upright, 1);
  await say(page, 'izdvoji stranicu 1');
  await expect(page.locator('.pdf-page')).toHaveCount(1);
  await say(page, 'ukloni zeleni pečat gore desno');
  await expect(page.locator('.ai-msg-assistant').last()).toContainText('ne razumijem bez online AI');
  await expect(page.locator('.pdf-page')).toHaveCount(1);
  // undoing the first change also takes back the ones made on top of it
  await expect(page.getByTestId('ai-exec-undo').first()).toBeEnabled();
  await page.getByTestId('ai-exec-undo').first().click();
  await expect(page.getByTestId('ai-exec-undone')).toHaveCount(3, { timeout: 20_000 });
  await expect(page.locator('.pdf-page')).toHaveCount(2);
  await expect.poll(() => look(page).then(l => [l.blue > 500, l.ratio > 1.4]), { timeout: 20_000 }).toEqual([true, true]);
  // and the regular Undo brings the state from before that tap back
  await page.getByTestId('undo').evaluate((b: HTMLElement) => b.click());
  await expect(page.locator('.pdf-page')).toHaveCount(1);
  expect(calls).toBe(0);
});

test('AI executive mode: pictures with personal data are not sent by default, annotations survive, toggle turns it off', async ({ page }) => {
  const seen: any[] = [];
  await mockAi(page, ['{"reply":"Dodajem.","actions":[{"action":"add_text","page":1,"x":0.1,"y":0.05,"size":14,"text":"PLAĆENO šđž"},{"action":"rotate_page","page":2,"degrees":180}]}', 'Obican odgovor'], seen);
  await open(page, await samplePdf('IBAN DE89370400440532013000'));
  await page.getByTestId('ai-panel-btn').click();
  await say(page, 'Dopiši gore lijevo PLAĆENO');
  await expect(page.getByTestId('ai-pii-summary')).toBeVisible();
  await expect(page.getByTestId('ai-send-image-toggle')).not.toBeChecked();
  await page.getByTestId('ai-confirm-session').click();
  await expect(page.getByTestId('ai-exec-card')).toContainText('Dodan tekst', { timeout: 20_000 });
  expect(seen[0].contents.at(-1).parts).toHaveLength(1);
  expect(JSON.stringify(seen[0])).not.toContain('DE89370400440532013000');
  await expect(page.locator('.pdf-page').first().locator('svg text')).toHaveText('PLAĆENO šđž');
  expect((await printed(page)).getPage(1).getRotation().angle).toBe(180);
  await say(page, 'crno bijelo');                 // the added text becomes part of the cleaned page
  await expect(page.getByTestId('ai-exec-card')).toHaveCount(2, { timeout: 20_000 });
  await expect.poll(() => look(page).then(l => [l.blue, l.dark > 50]), { timeout: 20_000 }).toEqual([0, true]);
  await expect(page.getByTestId('ai-exec-undo')).toHaveCount(2);
  await expect(page.getByTestId('ai-exec-undo').last()).toBeEnabled();
  await page.getByTestId('ai-exec-undo').last().click();
  await expect(page.locator('.pdf-page').first().locator('svg text')).toHaveText('PLAĆENO šđž');
  await page.getByTestId('ai-exec-toggle').uncheck();
  await say(page, 'rotiraj stranicu');
  await expect(page.locator('.ai-msg-assistant').last()).toContainText('Obican odgovor');
  expect(seen[1].system_instruction.parts[0].text).not.toContain('EXECUTIVE MODE');
  expect(seen[1].generationConfig.responseMimeType).toBeUndefined();
});

test('AI executive mode: PDF translation prompt opens pdftr-modal pre-filled with hr and triggers translation', async ({ page }) => {
  // Configure a mocked AI provider so we verify pdftr-modal prefill + auto-start + privacy confirmation without hitting network
  await mockAi(page, ['[[1]] Izvod racuna red 12'], []);
  await open(page, await samplePdf());
  await page.getByTestId('ai-panel-btn').click();
  await expect(page.getByTestId('ai-exec-toggle')).toBeChecked();
  await say(page, 'Možeš li ovaj PDF file editivati da je sve na hrvatskom jeziku');
  // Confirmation card appears in AI chat and pdftr-modal opens pre-filled with Croatian (hr)
  await expect(page.getByTestId('ai-exec-card').last()).toContainText('HR');
  await expect(page.getByTestId('pdftr-modal')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('pdftr-lang')).toHaveValue('hr');
  // Auto-start triggers external AI confirmation modal cleanly (never refuses)
  await expect(page.getByTestId('ai-confirm-modal')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('ai-confirm-once').click();
  // Translation completes and opens the newly created translated PDF
  await expect(page.getByTestId('pdftr-modal')).toBeHidden({ timeout: 30_000 });
});
