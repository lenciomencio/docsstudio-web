import { test, expect } from '@playwright/test';
// iOS Safari engine (WebKit): copy / cut / paste inside the Word editor must work.
test('word editor clipboard in WebKit (iPhone Safari engine)', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('new-docx').click();
  const ed = page.getByTestId('doc-editor');
  await ed.click();
  await page.keyboard.type('Prvi red teksta');
  // text can be selected (no user-select:none / blocked events)
  const us = await ed.evaluate((e) => getComputedStyle(e).webkitUserSelect || getComputedStyle(e).userSelect);
  expect(us).not.toBe('none');
  await page.keyboard.press('ControlOrMeta+a');
  const sel = await page.evaluate(() => String(getSelection()));
  expect(sel).toContain('Prvi red teksta');
  // keyboard copy + paste (what the iOS callout Copy/Paste triggers)
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('End');
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(async () => ((await ed.innerText()).match(/Prvi red teksta/g) || []).length).toBe(2);
  // the toolbar buttons do not throw and paste falls back gracefully
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByTestId('doc-copy').click();
  await page.getByTestId('doc-paste').click();
  await page.getByTestId('doc-cut').click();
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
  // native paste event from another app (iOS paste) is accepted and cleaned
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/html', '<p onclick="alert(1)"><b>Iz Safarija</b> zalijepljeno</p>');
    dt.setData('text/plain', 'Iz Safarija zalijepljeno');
    document.querySelector('[data-testid=doc-editor]')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(ed).toContainText('Iz Safarija zalijepljeno');
  expect(await ed.innerHTML()).not.toContain('onclick');
});
