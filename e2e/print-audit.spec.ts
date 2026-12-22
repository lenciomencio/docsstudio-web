import { test, expect } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';

async function makeSamplePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('DocsStudio Print Audit Test', { x: 50, y: 780, size: 16, font });
  return Buffer.from(await doc.save());
}

test.describe('Toolbar Print & @media print Audit (v7.1.1)', () => {
  test('PDF top toolbar Print button prints real PDF via DocsAndroid.saveFile(..., "print") on Android', async ({ page }) => {
    const pdfB64 = (await makeSamplePdf()).toString('base64');
    await page.addInitScript((b64) => {
      (window as any).__saveCalls = [];
      (window as any).__printPageCalls = [];
      (window as any).DocsAndroid = {
        getLang: () => 'sr',
        getLaunch: () => JSON.stringify({ mode: 'open', name: 'Presuda_Test', ext: 'pdf' }),
        readLaunchFile: () => b64,
        pendingDeletes: () => '[]',
        onSaved: () => {},
        close: () => {},
        saveFile: (name: string, mime: string, data: string, action: string) => {
          (window as any).__saveCalls.push({ name, mime, b64Head: data.slice(0, 16), action });
        },
        printCurrentPage: (jobName: string) => {
          (window as any).__printPageCalls.push(jobName);
        },
      };
    }, pdfB64);

    await page.goto('http://localhost:4174/');
    await expect(page.getByTestId('pdf-print-btn')).toBeAttached({ timeout: 20_000 });
    await page.getByTestId('pdf-print-btn').click();

    await expect.poll(async () => page.evaluate(() => (window as any).__saveCalls.length), { timeout: 15_000 }).toBe(1);

    const { saveCalls, printPageCalls } = await page.evaluate(() => ({
      saveCalls: (window as any).__saveCalls,
      printPageCalls: (window as any).__printPageCalls,
    }));
    expect(saveCalls[0].name).toBe('Presuda_Test.pdf');
    expect(saveCalls[0].mime).toBe('application/pdf');
    expect(saveCalls[0].action).toBe('print');
    expect(Buffer.from(saveCalls[0].b64Head, 'base64').toString('ascii')).toContain('%PDF-');
    expect(printPageCalls).toHaveLength(0);
  });

  test('PDF top toolbar Print button creates hidden PDF print-frame on Desktop Web (same as PDF alati -> Printaj)', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    });
    const page = await context.newPage();
    await page.goto('http://localhost:4173/');
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
    await fc.setFiles({ name: 'Web_Print.pdf', mimeType: 'application/pdf', buffer: await makeSamplePdf() });
    await expect(page.getByTestId('pdf-print-btn')).toBeVisible({ timeout: 20_000 });

    await page.getByTestId('pdf-print-btn').click();
    const frame = page.getByTestId('print-frame');
    await expect(frame).toBeAttached({ timeout: 15_000 });
    const src = await frame.getAttribute('src');
    expect(src).toMatch(/^blob:/);
    await context.close();
  });

  test('Word and Excel hide app chrome under @media print; PowerPoint has pptx-print-btn', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('new-docx').click();
    await expect(page.getByTestId('docx-print-btn')).toBeAttached({ timeout: 15_000 });
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.topbar')).toBeHidden();
    await expect(page.locator('.toolbar')).toBeHidden();
    await expect(page.locator('.doc-page')).toBeVisible();
    await page.emulateMedia({ media: 'screen' });

    await page.getByTestId('back').click();
    await page.getByTestId('new-xlsx').click();
    await expect(page.getByTestId('xlsx-print-btn')).toBeAttached({ timeout: 15_000 });
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.topbar')).toBeHidden();
    await expect(page.locator('.fx-bar')).toBeHidden();
    await expect(page.locator('.sheet-tabs')).toBeHidden();
    await expect(page.locator('table.grid')).toBeVisible();
    await page.emulateMedia({ media: 'screen' });

    await page.getByTestId('back').click();
    await page.getByTestId('new-pptx').click();
    await expect(page.getByTestId('pptx-print-btn')).toBeAttached({ timeout: 15_000 });
  });
});
