import { test, expect } from '@playwright/test';

test('android: the native start screen opens a part of the workspace; a new app language does not close the screen', async ({ page }) => {
  const boot = async (launch: object, lang = 'sr') => {
    await page.addInitScript(([l, g]) => {
      const w = window as any; w.__closed = 0;
      w.DocsAndroid = { getLang: () => g, getLaunch: () => l, readLaunchFile: () => '', onSaved: () => {}, saveFile: () => {}, pendingDeletes: () => '[]', close: () => { w.__closed++; } };
    }, [JSON.stringify(launch), lang] as const);
    await page.goto('http://localhost:4174/index.html');
  };
  await boot({ mode: 'home', type: 'calendar' }, 'de');
  await expect(page.getByTestId('view-calendar')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__closed)).toBe(0);
  await boot({ mode: 'home', type: 'scan' });
  await expect(page.getByTestId('scan-camera')).toBeVisible();
  await boot({ mode: 'home', type: 'ai' });
  await expect(page.locator('.ai-panel')).toBeVisible();
  await boot({ mode: 'home', type: 'settings' });
  await expect(page.getByTestId('home-settings')).toBeVisible();
});
