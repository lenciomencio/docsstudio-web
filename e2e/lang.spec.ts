import { test, expect, Page } from '@playwright/test';

const SHOTS = '/workspace/docsstudio-web-screens/';
const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
});
test.afterEach(() => { expect(errors).toEqual([]); });

async function html(page: Page) {
  return page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir, stored: localStorage.getItem('docsstudio-lang') }));
}

const cases = [
  { locale: 'en-US', lang: 'en', dir: 'ltr', htmlLang: 'en', open: 'Open file', shot: 'lang-en' },
  { locale: 'de-DE', lang: 'de', dir: 'ltr', htmlLang: 'de', open: 'Datei öffnen', shot: 'lang-de' },
  { locale: 'ar-MA', lang: 'ar', dir: 'rtl', htmlLang: 'ar', open: 'فتح ملف', shot: 'lang-ar' },
  { locale: 'sr-Latn-RS', lang: 'sr', dir: 'ltr', htmlLang: 'sr-Latn', open: 'Otvori fajl', shot: '' },
  { locale: 'sr-Cyrl-RS', lang: 'sr-Cyrl', dir: 'ltr', htmlLang: 'sr-Cyrl', open: 'Отвори фајл', shot: 'lang-sr-Cyrl' },
  { locale: 'hr-HR', lang: 'hr', dir: 'ltr', htmlLang: 'hr', open: 'Otvori datoteku', shot: 'lang-hr' },
  { locale: 'bs-BA', lang: 'bs', dir: 'ltr', htmlLang: 'bs', open: 'Otvori datoteku', shot: '' },
  { locale: 'fr-FR', lang: 'fr', dir: 'ltr', htmlLang: 'fr', open: 'Ouvrir un fichier', shot: 'lang-fr' },
  { locale: 'es-ES', lang: 'es', dir: 'ltr', htmlLang: 'es', open: 'Abrir archivo', shot: '' },
  { locale: 'it-IT', lang: 'it', dir: 'ltr', htmlLang: 'it', open: 'Apri file', shot: '' },
  { locale: 'ja-JP', lang: 'en', dir: 'ltr', htmlLang: 'en', open: 'Open file', shot: '' },
];

for (const c of cases) {
  test.describe(c.locale, () => {
    test.use({ locale: c.locale });
    test('auto-detects ' + c.lang + ', editors accept text, picker persists', async ({ page }) => {
      await page.goto('./');
      await expect(page.getByRole('heading', { name: 'DocsStudio' })).toBeVisible();
      const h = await html(page);
      expect(h.lang).toBe(c.htmlLang);
      expect(h.dir).toBe(c.dir);
      await expect(page.getByTestId('open-file')).toContainText(c.open);
      const opts = await page.getByTestId('lang-select').locator('option').allTextContents();
      expect(opts).toEqual(['Srpski (latinica)', 'Српски (ћирилица)', 'Bosanski', 'Hrvatski', 'English', 'Deutsch', 'Français', 'Español', 'Italiano', 'العربية']);
      await expect(page.getByTestId('lang-select')).toHaveValue(c.lang);
      if (c.dir === 'rtl') {
        // back button / header mirrored: language picker sits on the left side in RTL
        const sel = (await page.getByTestId('lang-select').boundingBox())!;
        const title = (await page.getByRole('heading', { name: 'DocsStudio' }).boundingBox())!;
        expect(sel.x).toBeLessThan(title.x);
      }
      if (c.shot) await page.screenshot({ path: SHOTS + c.shot + '-home.png' });

      // Word: type Arabic + Latin, switch language, content survives
      await page.getByTestId('new-docx').click();
      const ed = page.getByTestId('doc-editor');
      await ed.click();
      await page.keyboard.type('مرحبا بالعالم Dario');
      await expect(ed).toContainText('مرحبا بالعالم');
      if (c.shot) await page.screenshot({ path: SHOTS + c.shot + '-word.png' });
      await page.getByTestId('lang-select').selectOption(c.lang === 'sr' ? 'en' : 'sr');
      await expect(page.getByTestId('doc-editor')).toContainText('مرحبا بالعالم Dario');
      await page.getByTestId('lang-select').selectOption(c.lang);
      await expect(page.getByTestId('doc-editor')).toContainText('مرحبا بالعالم');
      await page.getByTestId('back').click();

      // Excel: Arabic text + decimal comma + English function names
      await page.getByTestId('new-xlsx').click();
      const fx = page.getByTestId('fx');
      const cell = (col: number, r: number) => page.locator('td[data-c="' + col + '"][data-r="' + r + '"]');
      await cell(0, 0).click(); await fx.fill('مرحبا'); await fx.press('Enter');
      await cell(1, 0).click(); await fx.fill('2,5'); await fx.press('Enter');
      await cell(1, 1).click(); await fx.fill('4'); await fx.press('Enter');
      await cell(1, 2).click(); await fx.fill('=SUM(B1:B2)'); await fx.press('Enter');
      await expect(cell(0, 0)).toHaveText('مرحبا');
      await expect(cell(1, 2)).toHaveText('6.5');
      // spreadsheet columns stay physical: A left of B
      const a = (await cell(0, 0).boundingBox())!, b = (await cell(1, 0).boundingBox())!;
      expect(a.x).toBeLessThan(b.x);
      if (c.shot) await page.screenshot({ path: SHOTS + c.shot + '-excel.png' });
      await page.getByTestId('back').click();

      // PowerPoint text
      await page.getByTestId('new-pptx').click();
      const title = page.getByTestId('stage').locator('.el.text').first();
      await title.click(); await title.click();
      await page.getByTestId('text-edit').waitFor();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('عرض تقديمي');
      await page.locator('.ppt-main').click({ position: { x: 5, y: 5 } });
      await expect(page.getByTestId('stage')).toContainText('عرض تقديمي');
      if (c.shot) await page.screenshot({ path: SHOTS + c.shot + '-ppt.png' });
      await page.getByTestId('back').click();

      // persisted choice
      await page.getByTestId('lang-select').selectOption('de');
      await page.reload();
      expect((await html(page)).stored).toBe('de');
      expect((await html(page)).lang).toBe('de');
    });
  });
}
