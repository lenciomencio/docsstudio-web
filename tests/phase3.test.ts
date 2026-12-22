import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { stripPdfMetadata } from '../src/core/cleanmeta';
import { diffTexts } from '../src/core/diff';
import { FORMS_STORAGE_KEY, loadFormsProfile, saveFormsProfile, clearFormsProfile, todayDDMMYYYY } from '../src/core/forms';
import { clusterPdfItemsToGrid, pdfPagesToHtml } from '../src/core/pdfconvert';
import { suggestScanMeta, hashPin, setupVaultPin, verifyVaultPin, disableVaultPin, toggleDocLock, isDocLocked, VAULT_STORAGE_KEY } from '../src/core/vault';
import { buildLetterDeadlinePrompt } from '../src/ai/ai';

describe('Phase 3: Metadata stripping ("Podijeli čisto")', () => {
  it('strips Title, Author, Subject, Creator, Producer from a PDF', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    doc.setTitle('Tajni Ugovor');
    doc.setAuthor('Dario Peric');
    doc.setSubject('Privatno');
    doc.setCreator('Word');
    doc.setProducer('Acrobat');
    const dirty = await doc.save();

    const clean = await stripPdfMetadata(dirty);
    const loaded = await PDFDocument.load(clean, { updateMetadata: false });
    expect(loaded.getTitle() || '').toBe('');
    expect(loaded.getAuthor() || '').toBe('');
    expect(loaded.getSubject() || '').toBe('');
    expect(loaded.getCreator() || '').toBe('');
    expect(loaded.getProducer() || '').toBe('');
  });
});

describe('Phase 3: Document Diff Engine', () => {
  it('computes additions, deletions, and unchanged lines accurately', () => {
    const res = diffTexts('Član 1\nCijena: 100 EUR\nPotpis', 'Član 1\nCijena: 150 EUR\nRok: 14 dana\nPotpis');
    expect(res.unchanged).toBe(2);
    expect(res.removed).toBe(1);
    expect(res.added).toBe(2);
    expect(res.ops.some(o => o.type === 'del' && o.text.includes('100 EUR'))).toBe(true);
    expect(res.ops.some(o => o.type === 'add' && o.text.includes('150 EUR'))).toBe(true);
  });
});

describe('Phase 3: Instant Forms (local-only profile)', () => {
  it('saves and clears Instant Forms profile strictly in localStorage', () => {
    const store = new Map<string, string>();
    const fake = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    saveFormsProfile({
      fullName: 'Dario Peric', street: 'Musterstr. 1', city: '70188 Stuttgart',
      dob: '01.01.1980', phone: '+49170', email: 'd@example.com', taxId: '123456', iban: 'DE001234',
    }, fake);
    expect(store.has(FORMS_STORAGE_KEY)).toBe(true);
    expect(loadFormsProfile(fake).fullName).toBe('Dario Peric');
    expect(todayDDMMYYYY(new Date(2026, 11, 22))).toBe('22.12.2026');
    clearFormsProfile(fake);
    expect(loadFormsProfile(fake).fullName).toBe('');
  });
});

describe('Phase 3: PDF -> Excel & PDF -> Word conversion', () => {
  it('clusters PDF text items by Y/X coordinates into Excel rows & columns', () => {
    const sheet = clusterPdfItemsToGrid([
      { str: 'Stavka', x: 40, y: 100, w: 40, h: 12 },
      { str: 'Iznos', x: 200, y: 100, w: 35, h: 12 },
      { str: 'Struja', x: 40, y: 120, w: 35, h: 12 },
      { str: '85.50', x: 200, y: 120, w: 30, h: 12 },
    ]);
    expect(sheet.cells.A1).toBe('Stavka');
    expect(sheet.cells.B1).toBe('Iznos');
    expect(sheet.cells.A2).toBe('Struja');
    expect(sheet.cells.B2).toBe('85.50');
    expect(sheet.colWidths?.[0]).toBeGreaterThanOrEqual(84);
  });

  it('converts PDF items into Word HTML headings and paragraphs', () => {
    const html = pdfPagesToHtml([[
      { str: 'NASLOV', x: 40, y: 50, w: 80, h: 20 },
      { str: 'Ovo je pasus teksta.', x: 40, y: 90, w: 120, h: 11 },
    ]]);
    expect(html).toContain('<h2>NASLOV</h2>');
    expect(html).toContain('<p>Ovo je pasus teksta.</p>');
  });
});

describe('Phase 3: Smart Scan Rename & Local SHA-256 PIN Vault', () => {
  it('proposes smart filename and category tag from scanned text', () => {
    const s = suggestScanMeta('Telekom Rechnung vom 22.12.2026 Gesamtbetrag 49,90 € IBAN DE00');
    expect(s.tag).toBe('Faktura');
    expect(s.vendor).toBe('Telekom');
    expect(s.amount).toBe('49.90');
    expect(s.filename).toBe('2026-12-22_Faktura_Telekom_49.90.pdf');
  });

  it('hashes PIN with SHA-256 + salt, verifies PIN, and locks/unlocks docs locally', async () => {
    const store = new Map<string, string>();
    const fake = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    const h1 = await hashPin('1234', 's1');
    const h2 = await hashPin('1234', 's2');
    expect(h1).not.toBe(h2);
    expect(h1).not.toContain('1234');

    await setupVaultPin('4321', fake);
    expect(store.has(VAULT_STORAGE_KEY)).toBe(true);
    expect(await verifyVaultPin('4321', fake)).toBe(true);
    expect(await verifyVaultPin('0000', fake)).toBe(false);

    expect(toggleDocLock('doc-secret', fake)).toBe(true);
    expect(isDocLocked('doc-secret', fake)).toBe(true);
    expect(toggleDocLock('doc-secret', fake)).toBe(false);
    expect(isDocLocked('doc-secret', fake)).toBe(false);

    disableVaultPin(fake);
    expect(store.has(VAULT_STORAGE_KEY)).toBe(false);
  });
});

describe('Phase 3: AI Official Letter & Deadlines Prompt', () => {
  it('builds structured Serbian prompt for official letters with deadlines and amounts', () => {
    const p = buildLetterDeadlinePrompt('Finanzamt Stuttgart: Bitte zahlen Sie 120 EUR bis 15.01.2027.');
    expect(p).toContain('Rokovi');
    expect(p).toContain('IBAN');
    expect(p).toContain('120 EUR');
  });
});
