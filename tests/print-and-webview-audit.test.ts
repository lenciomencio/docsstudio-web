import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { copyTextToClipboard } from '../src/android';
import { download, printPdfBytes } from '../src/share';
import { printPdf } from '../src/editors/pdftools-ui';

const origWindow = (globalThis as any).window;

afterEach(() => {
  if (origWindow === undefined) delete (globalThis as any).window;
  else (globalThis as any).window = origWindow;
  vi.restoreAllMocks();
});

describe('DocsStudio v7.1.1 Print & Android WebView audit regressions', () => {
  it('printPdfBytes on Android uses DocsAndroid.saveFile(..., "print") and NEVER printCurrentPage', async () => {
    const saveFile = vi.fn();
    const printCurrentPage = vi.fn();
    (globalThis as any).window = { DocsAndroid: { saveFile, printCurrentPage }, print: vi.fn() };

    const samplePdf = new TextEncoder().encode('%PDF-1.7\n%%EOF');
    await printPdfBytes(samplePdf, 'Ugovor');

    expect(saveFile).toHaveBeenCalledTimes(1);
    const [name, mime, b64, action] = saveFile.mock.calls[0];
    expect(name).toBe('Ugovor.pdf');
    expect(mime).toBe('application/pdf');
    expect(atob(b64)).toContain('%PDF-1.7');
    expect(action).toBe('print');
    expect(printCurrentPage).not.toHaveBeenCalled();
    expect((globalThis as any).window.print).not.toHaveBeenCalled();
  });

  it('printPdf(ctx) bakes the real PDF and dispatches to native PDF print on Android', async () => {
    const saveFile = vi.fn();
    const printCurrentPage = vi.fn();
    (globalThis as any).window = { DocsAndroid: { saveFile, printCurrentPage } };

    const fakePdf = new TextEncoder().encode('%PDF-1.4\n%test');
    const bakeAll = vi.fn(async () => fakePdf);
    await printPdf({ name: () => 'Presuda', bakeAll } as any);

    expect(bakeAll).toHaveBeenCalledTimes(1);
    expect(saveFile).toHaveBeenCalledTimes(1);
    expect(saveFile.mock.calls[0][0]).toBe('Presuda.pdf');
    expect(saveFile.mock.calls[0][3]).toBe('print');
    expect(printCurrentPage).not.toHaveBeenCalled();
  });

  it('download() on Android WebView routes through DocsAndroid.saveFile(..., "downloads")', async () => {
    const saveFile = vi.fn();
    (globalThis as any).window = { DocsAndroid: { saveFile } };

    download(new Blob(['hello,csv'], { type: 'text/csv' }), 'Fristen.csv');
    await new Promise(r => setTimeout(r, 20));

    expect(saveFile).toHaveBeenCalledTimes(1);
    expect(saveFile.mock.calls[0][0]).toBe('Fristen.csv');
    expect(saveFile.mock.calls[0][1]).toContain('text/csv');
    expect(atob(saveFile.mock.calls[0][2])).toBe('hello,csv');
    expect(saveFile.mock.calls[0][3]).toBe('downloads');
  });

  it('copyTextToClipboard prefers native DocsAndroid.copyText on Android WebView', async () => {
    const copyText = vi.fn();
    (globalThis as any).window = { DocsAndroid: { copyText } };

    const ok = await copyTextToClipboard('DE89370400440532013000');
    expect(ok).toBe(true);
    expect(copyText).toHaveBeenCalledWith('DE89370400440532013000');
  });

  it('PDF editor never calls printDocument() (WebView UI screenshot print) and style.css has @media print', () => {
    const pdfSrc = readFileSync(new URL('../src/editors/pdf.ts', import.meta.url), 'utf8');
    expect(pdfSrc).not.toContain('printDocument(');
    expect(pdfSrc).toContain('printPdf(ctx)');

    const proUiSrc = readFileSync(new URL('../src/utils/proUi.ts', import.meta.url), 'utf8');
    expect(proUiSrc).not.toContain('printDocument(');
    expect(proUiSrc).toContain('printPdfBytes(');

    const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
    expect(css).toContain('@media print');
    expect(css).toContain('.topbar');
    expect(css).toContain('.toolbar');
    expect(css).toContain('.fx-bar');
    expect(css).toContain('.sheet-tabs');
  });
});
