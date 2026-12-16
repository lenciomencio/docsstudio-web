import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import mammoth from 'mammoth';
import { pptxToPres, presToPptx } from '../src/core/pptmodel';

describe('import files made by other software (python-pptx / python-docx)', () => {
  it('pptx with layout placeholders, picture, textbox, background', async () => {
    const p = await pptxToPres(readFileSync('tests/fixtures/python-pptx.pptx'));
    expect(p.w).toBeCloseTo(10); expect(p.h).toBeCloseTo(7.5);
    expect(p.slides).toHaveLength(2);
    const [s1, s2] = p.slides;
    const title = s1.elements.find(e => e.text === 'Ponuda 2027')!;
    expect(title.role).toBe('title');
    expect(title.y).toBeGreaterThan(1); // position taken from the slide layout
    expect(s1.elements.map(e => e.text)).toContain('Stuttgart');
    expect(s2.elements.map(e => e.text)).toEqual(expect.arrayContaining(['Stavke', 'Prva stavka\nDruga stavka', 'Napomena']));
    const note = s2.elements.find(e => e.text === 'Napomena')!;
    expect(note.fontSize).toBe(14); expect(note.bold).toBe(true); expect(note.color?.toUpperCase()).toBe('#C01010');
    expect(s2.bg.toUpperCase()).toBe('#EEF2FF');
    const pic = s2.elements.find(e => e.type === 'image')!;
    expect(pic.x).toBeCloseTo(6); expect(pic.w).toBeCloseTo(2);
    // re-export keeps everything
    const again = await pptxToPres(await presToPptx(p));
    expect(again.slides[1].elements.filter(e => e.type === 'image')).toHaveLength(1);
    expect(again.slides[1].elements.map(e => e.text)).toContain('Napomena');
  });
  it('docx with heading, bold, lists, table, image', async () => {
    const { value } = await mammoth.convertToHtml({ buffer: readFileSync('tests/fixtures/python-docx.docx') }, { styleMap: ['u => u'] });
    expect(value).toContain('<h1>Ugovor o najmu</h1>');
    expect(value).toContain('<strong>Dario Perić</strong>');
    expect(value).toMatch(/<ul><li>Stavka jedan<\/li><\/ul>/);
    expect(value).toMatch(/<ol><li>Stavka dva<\/li><\/ol>/);
    expect(value).toContain('850 €');
    expect(value).toMatch(/<img src="data:image\/png;base64,/);
  });
});
