import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { runPdfPreflight } from '../src/utils/convertCenter';
import { stripPdfMetadata } from '../src/core/cleanmeta';

async function makePdf() {
  const d = await PDFDocument.create();
  d.addPage([595, 842]);
  d.setTitle('T'); d.setAuthor('A'); d.setSubject('S'); d.setCreator('C'); d.setProducer('P');
  return d.save();
}

describe('PDF preflight metadata', () => {
  it('detects metadata on a PDF with Title/Author/Creator/Producer/Subject', async () => {
    const r = await runPdfPreflight(await makePdf());
    expect(r.hasMetadata).toBe(true);
    expect(r.metadataFields.length).toBeGreaterThanOrEqual(5);
  });
  it('reports no metadata after stripPdfMetadata (no false positive)', async () => {
    const cleaned = await stripPdfMetadata(await makePdf());
    const r = await runPdfPreflight(cleaned);
    expect(r.hasMetadata).toBe(false);
    expect(r.metadataFields).toEqual([]);
    expect(r.issues.some((i: any) => i.fix === 'clean_meta' || i.id === 'clean_meta' || JSON.stringify(i).includes('clean_meta'))).toBe(false);
    const d = await PDFDocument.load(cleaned, { updateMetadata: false });
    expect(d.getCreator()).toBeFalsy(); expect(d.getProducer()).toBeFalsy(); expect(d.getTitle()).toBeFalsy();
  });
});
