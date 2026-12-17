import { test, expect } from '@playwright/test';

// iPhone Safari engine: Word find & replace and table rows (v1.6)
test('webkit: word find & replace and table row', async ({ page }) => {
  await page.goto('./');
  await page.getByTestId('new-docx').click();
  const ed = page.getByTestId('doc-editor');
  await ed.click();
  await page.keyboard.press('Meta+a');
  await page.keyboard.type('Čovjek ide. covjek spava.');
  await page.getByTestId('doc-find').click();
  await page.getByTestId('find-input').fill('covjek');
  await expect(page.getByTestId('find-count')).toHaveText('1 / 2');
  await page.getByTestId('replace-input').fill('Ana');
  await page.getByTestId('replace-all').click();
  await expect(ed).toContainText('Ana ide. Ana spava.');
  await page.getByTestId('find-close').click();
  await ed.click();
  await page.keyboard.press('End');
  await page.getByTitle('Ubaci tabelu').click();
  await ed.locator('td').first().click();
  await page.getByTestId('tbl-add-row').click();
  await expect(ed.locator('tr')).toHaveCount(3);
});
