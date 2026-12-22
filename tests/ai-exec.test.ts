import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  parseAiActionReply, normalizeActions, normBox, parseLocalCommand, looksLikeEdit, removeStain, enhanceForPrint, toGrayscale, contentBox, describeLayout,
  executePdfActions, execSystemPrompt, pageList, MAX_RASTER_PAGES, type NBox, type PdfAction, type PdfExecHost, type Raster,
} from '../src/ai/pdfActions';
import { buildAiRequest, modelSeesImages } from '../src/ai/ai';
import { cropPageBoxes, extractPages } from '../src/core/pdftools';
import { DICTS71 } from '../src/i18n71';

const S = { total: 5, current: 2 };
const F = '```';

// ---------- synthetic page pictures ----------
const paper = (w = 400, h = 560, v: [number, number, number] = [255, 255, 255]): Raster => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = v[0]; data[i + 1] = v[1]; data[i + 2] = v[2]; data[i + 3] = 255; }
  return { data, width: w, height: h };
};
const rect = (r: Raster, x: number, y: number, w: number, h: number, c: [number, number, number]) => { for (let b = y; b < y + h; b++) for (let a = x; a < x + w; a++) { const i = (b * r.width + a) * 4; r.data[i] = c[0]; r.data[i + 1] = c[1]; r.data[i + 2] = c[2]; } };
const px = (r: Raster, x: number, y: number) => Array.from(r.data.slice((y * r.width + x) * 4, (y * r.width + x) * 4 + 3));
const BLACK: [number, number, number] = [15, 15, 18], BLUE: [number, number, number] = [70, 120, 225];
/** Text lines from (100,120) to (300,330), a blue stain over the last line and a second one near the bottom edge. */
const stained = () => {
  const r = paper();
  rect(r, 250, 300, 80, 60, BLUE);
  for (let y = 120; y <= 320; y += 20) rect(r, 100, y, 200, 10, BLACK);
  rect(r, 20, 500, 60, 40, [190, 210, 250]);
  return r;
};

describe('AI reply parsing', () => {
  it('reads plain JSON, fenced JSON and JSON inside prose', () => {
    const j = '{"reply":"Gotovo {ok}","actions":[{"action":"rotate_page","page":1,"degrees":90}]}';
    for (const t of [j, F + 'json\n' + j + '\n' + F, F + '\n' + j + '\n' + F, 'Evo:\n' + F + 'json\n' + j + '\n' + F + '\nPozdrav', '\uFEFF ' + j]) {
      const p = parseAiActionReply(t);
      expect(p.reply).toBe('Gotovo {ok}');
      expect(p.actions).toHaveLength(1);
    }
  });
  it('accepts trailing commas, a bare action list and a single action', () => {
    expect(parseAiActionReply('{"reply":"x","actions":[{"action":"print_pdf",},],}').actions).toHaveLength(1);
    expect(parseAiActionReply('[{"action":"grayscale","page":1}]').actions).toHaveLength(1);
    expect(parseAiActionReply('OK {"action":"grayscale"}')).toEqual({ reply: 'OK', actions: [{ action: 'grayscale' }] });
  });
  it('keeps ordinary answers as text and reports a broken block without running it', () => {
    expect(parseAiActionReply('Iznos je [50] €, vidi {član 3}.')).toEqual({ reply: 'Iznos je [50] €, vidi {član 3}.', actions: [] });
    expect(parseAiActionReply('{"reply":"Iznos je 50 €","actions":[]}')).toEqual({ reply: 'Iznos je 50 €', actions: [] });
    expect(parseAiActionReply('{"reply":"Radim","actions":[{"action":"crop_page","x":0.')).toEqual({ reply: 'Radim', actions: [], broken: true });
    expect(parseAiActionReply('')).toEqual({ reply: '', actions: [] });
  });
});

describe('action validation', () => {
  const N = (...a: unknown[]) => normalizeActions(a, S);
  it('clamps boxes into the page and understands percent and 0..1000 grids', () => {
    expect(normBox({ x: -0.2, y: 0.5, w: 0.7, h: 0.9 })).toEqual({ x: 0, y: 0.5, w: 0.49999999999999994, h: 0.5 });
    expect(normBox({ x: 10, y: 20, w: 50, h: 40 })!.w).toBeCloseTo(0.5);
    expect(normBox({ x: 100, y: 200, w: 500, h: 400 })!.h).toBeCloseTo(0.4);
    for (const bad of [{ x: 0, y: 0, w: 0, h: 1 }, { x: 'a', y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 5000, h: 1 }, { x: 1.2, y: 0, w: 0.1, h: 0.1 }, null, {}]) expect(normBox(bad)).toBeNull();
  });
  it('defaults to the current page and resolves all, ranges and lists', () => {
    expect(N({ action: 'crop_page', auto: true }).actions).toEqual([{ action: 'crop_page', pages: [2] }]);
    expect(N({ action: 'grayscale', page: 'all' }).actions).toEqual([{ action: 'grayscale', pages: [1, 2, 3, 4, 5] }]);
    expect(N({ action: 'extract_pages', pages: '1-2, 4' }).actions).toEqual([{ action: 'extract_pages', pages: [1, 2, 4] }]);
    expect(N({ action: 'rotate_page', page: 3, degrees: -90 }).actions).toEqual([{ action: 'rotate_page', pages: [3], degrees: 270 }]);
  });
  it('rejects what it cannot run exactly instead of guessing', () => {
    const r = N({ action: 'delete_pages', pages: [9] }, { action: 'delete_pages' }, { action: 'delete_pages', pages: [1, 2, 3, 4, 5] }, { action: 'rotate_page', degrees: 45 },
      { action: 'format_disk' }, { action: 'add_text', text: 'x' }, { action: 'crop_page', x: 0.5, y: 0.5, w: 0.001, h: 0.2 }, { action: 'remove_stain', color: 'plaid' }, null, 'rotate');
    expect(r).toEqual({ actions: [], rejected: 10 });
  });
});

describe('commands understood without AI', () => {
  const P = (t: string, s = S) => parseLocalCommand(t, s);
  it('runs the full Serbian example', () => {
    expect(P('isijeci oko teksta, ukloni plavu mrlju i prebaci u crno bijelo za štampu')).toEqual([
      { action: 'crop_page', pages: [2] }, { action: 'remove_stain', pages: [2], color: 'blue' }, { action: 'enhance_for_print', pages: [2] }]);
  });
  it('understands the common commands in several languages and scripts', () => {
    const cases: [string, PdfAction[]][] = [
      ['rotiraj stranicu', [{ action: 'rotate_page', pages: [2], degrees: 90 }]],
      ['Okreni stranicu 3 ulijevo.', [{ action: 'rotate_page', pages: [3], degrees: 270 }]],
      ['rotiraj stranicu 1 za 180 stepeni', [{ action: 'rotate_page', pages: [1], degrees: 180 }]],
      ['ротирај страницу 4', [{ action: 'rotate_page', pages: [4], degrees: 90 }]],
      ['Seite 2 um 90 Grad drehen', [{ action: 'rotate_page', pages: [2], degrees: 90 }]],
      ['izdvoji stranicu 1', [{ action: 'extract_pages', pages: [1] }]],
      ['izdvoji stranice 1, 3 i 5', [{ action: 'extract_pages', pages: [1, 3, 5] }]],
      ['zadrži samo stranice 2 do 4', [{ action: 'extract_pages', pages: [2, 3, 4] }]],
      ['obriši zadnju stranicu', [{ action: 'delete_pages', pages: [5] }]],
      ['pripremi za štampu', [{ action: 'enhance_for_print', pages: [1, 2, 3, 4, 5] }]],
      ['pripremi ovu stranu za štampu', [{ action: 'enhance_for_print', pages: [2] }]],
      ['ukloni crvenu mrlju sa stranice 3', [{ action: 'remove_stain', pages: [3], color: 'red' }]],
      ['black and white', [{ action: 'grayscale', pages: [2] }]],
      ['Crop around the text and remove the blue stain', [{ action: 'crop_page', pages: [2] }, { action: 'remove_stain', pages: [2], color: 'blue' }]],
      ['blauen Fleck entfernen', [{ action: 'remove_stain', pages: [2], color: 'blue' }]],
      ['isijeci stranicu 3 i odštampaj', [{ action: 'crop_page', pages: [3] }, { action: 'print_pdf' }]],
      ['očisti stranicu 2', [{ action: 'enhance_for_print', pages: [2] }]],
    ];
    for (const [t, want] of cases) expect(P(t), t).toEqual(want);
  });
  it('never acts on questions, negations, unknown words or impossible pages', () => {
    for (const t of ['kako da rotiram stranicu?', 'Šta piše na strani 2', 'ne rotiraj stranicu', 'ukloni sve osim plave mrlje', 'obriši dokument', 'obriši stranicu 9', 'rotiraj za 45 stepeni',
      'ukloni tekst', 'izdvoji najvažnije podatke', 'ukloni plavi pečat', 'sažmi dokument', 'dodaj tekst Plaćeno', 'obriši sve stranice', '', 'stranica 2']) expect(P(t), t).toBeNull();
    expect(P('obriši stranicu 1', { total: 1, current: 1 })).toBeNull();
    expect(looksLikeEdit('ukloni plavi pečat')).toBe(true);
    expect(looksLikeEdit('Koliki je iznos računa?')).toBe(false);
  });
});

describe('pixel work', () => {
  it('removes a blue stain and keeps the dark text under it', () => {
    const r = stained();
    expect(removeStain(r, { color: 'blue' })).toBeGreaterThan(4000);
    expect(px(r, 320, 350)).toEqual([255, 255, 255]);   // strong stain
    expect(px(r, 40, 520)).toEqual([255, 255, 255]);    // pale stain
    expect(Math.max(...px(r, 280, 325))).toBeLessThan(40); // text inside the stain
    expect(px(r, 150, 125)).toEqual([...BLACK]);
  });
  it('touches only the asked colour and only the asked area', () => {
    const r = stained(); rect(r, 20, 20, 30, 30, [220, 40, 40]);
    removeStain(r, { color: 'blue', box: { x: 0, y: 0.85, w: 1, h: 0.15 } });
    expect(px(r, 30, 30)).toEqual([220, 40, 40]);
    expect(px(r, 320, 350)).toEqual([...BLUE]);
    expect(px(r, 40, 520)).toEqual([255, 255, 255]);
    expect(removeStain(paper(), { color: 'any' })).toBe(0);
  });
  it('whitens an area without colour, and blanks it only with cover', () => {
    const r = stained(), box = { x: 0.6, y: 0.5, w: 0.3, h: 0.2 };
    removeStain(r, { box });
    expect(px(r, 320, 350)).toEqual([255, 255, 255]);
    expect(Math.max(...px(r, 280, 325))).toBeLessThan(40);
    removeStain(r, { box, cover: true });
    expect(px(r, 280, 325)).toEqual([255, 255, 255]);
  });
  it('prepares a shadowed scan for printing: white paper, dark text, no colour', () => {
    const r = paper(400, 560);
    for (let y = 0; y < 560; y++) for (let x = 0; x < 400; x++) { const v = 235 - x * 0.25, i = (y * 400 + x) * 4; r.data[i] = v; r.data[i + 1] = v - 4; r.data[i + 2] = v - 18; }
    for (let y = 100; y < 400; y += 24) rect(r, 60, y, 280, 8, [70, 66, 60]);
    enhanceForPrint(r);
    for (const [x, y] of [[5, 5], [395, 550], [200, 90], [390, 300]]) expect(Math.min(...px(r, x, y)), x + ',' + y).toBeGreaterThan(250);
    for (const [x, y] of [[70, 103], [330, 340]]) expect(Math.max(...px(r, x, y)), x + ',' + y).toBeLessThan(30);
  });
  it('grayscale keeps brightness and drops colour', () => {
    const r = stained(); toGrayscale(r);
    const [a, b, c] = px(r, 320, 350);
    expect(a).toBe(b); expect(b).toBe(c); expect(a).toBeGreaterThan(90); expect(a).toBeLessThan(160);
  });
  it('finds the content box, ignoring specks and dark scanner edges', () => {
    const r = paper(); for (let y = 120; y <= 320; y += 20) rect(r, 100, y, 200, 10, BLACK);
    rect(r, 0, 0, 5, 560, [30, 30, 30]); rect(r, 380, 540, 1, 1, BLACK);
    const b = contentBox(r)!;
    expect(b.x).toBeCloseTo(0.225, 2); expect(b.y).toBeCloseTo((120 - 10) / 560, 2);
    expect(b.x + b.w).toBeCloseTo(0.775, 2); expect(b.y + b.h).toBeCloseTo((330 + 10) / 560, 2);
    expect(contentBox(paper())).toBeNull();
    const facts = describeLayout(stained());
    expect(facts).toContain('Colour blue'); expect(facts).not.toContain('Colour red');
  });
});

// ---------- executor on a real PDF ----------
async function makePdf(n: number): Promise<Uint8Array> {
  const d = await PDFDocument.create(), f = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= n; i++) d.addPage([400, 560 + i]).drawText('Page ' + i, { x: 100, y: 400, font: f });
  return d.save();
}
function bytesHost(start: Uint8Array, count: number, pictures: Raster[]) {
  const h = {
    bytes: start, rot: new Map<number, number>(), texts: [] as unknown[], log: [] as string[],
    pageCount: () => count,
    raster: async (i: number) => { h.log.push('raster' + i); return pictures[i]; },
    setRaster: async (i: number, r: Raster) => { h.log.push('set' + i); pictures[i] = r; },
    flushRasters: async () => { h.log.push('flush'); },
    crop: async (b: Map<number, NBox>) => { h.log.push('crop'); h.bytes = await cropPageBoxes(h.bytes, b); },
    rotate: async (i: number, d: 90 | 180 | 270) => { h.log.push('rotate'); h.rot.set(i, d); },
    addText: async (...a: unknown[]) => { h.log.push('text'); h.texts.push(a); },
    keepPages: async (ix: number[]) => { h.log.push('keep'); h.bytes = await extractPages(h.bytes, ix); },
  };
  return h as typeof h & PdfExecHost;
}
const sizes = async (b: Uint8Array) => (await PDFDocument.load(b)).getPages().map(p => { const c = p.getCropBox(); return [Math.round(c.width), Math.round(c.height)]; });

describe('executor', () => {
  it('cleans first and then crops around the text only, whatever order was asked', async () => {
    const src = await makePdf(1), copy = src.slice(), h = bytesHost(src, 1, [stained()]);
    const acts = parseLocalCommand('isijeci oko teksta, ukloni plavu mrlju i prebaci u crno bijelo za štampu', { total: 1, current: 1 })!;
    const r = await executePdfActions(acts, h);
    expect(h.log).toEqual(['raster0', 'set0', 'flush', 'crop']);
    expect(r.changed).toBe(true); expect(r.print).toBe(false);
    expect(r.steps.map(s => s.action)).toEqual(['remove_stain', 'enhance_for_print', 'crop_page']);
    const [[w, hh]] = await sizes(h.bytes);
    expect(w).toBeGreaterThan(210); expect(w).toBeLessThan(230);   // 200 + margins, the corner stain is outside
    expect(hh).toBeGreaterThan(220); expect(hh).toBeLessThan(242);
    expect(src).toEqual(copy);                                       // undo relies on the old bytes staying untouched
  });
  it('crops manually, per page, relative to the displayed page', async () => {
    const h = bytesHost(await makePdf(3), 3, []);
    await executePdfActions([{ action: 'crop_page', pages: [2], box: { x: 0.25, y: 0.1, w: 0.5, h: 0.5 } }], h);
    expect(await sizes(h.bytes)).toEqual([[400, 561], [200, 281], [400, 563]]);
  });
  it('rotates, deletes and extracts using the original page numbers', async () => {
    const h = bytesHost(await makePdf(4), 4, []);
    const r = await executePdfActions([{ action: 'delete_pages', pages: [1] }, { action: 'rotate_page', pages: [1, 3], degrees: 90 }], h);
    expect(h.rot).toEqual(new Map([[2, 90]]));
    expect((await sizes(h.bytes)).map(s => s[1])).toEqual([562, 563, 564]);
    expect(r.steps.map(s => s.action)).toEqual(['rotate_page', 'delete_pages']);
    const e = bytesHost(await makePdf(4), 4, []);
    await executePdfActions([{ action: 'extract_pages', pages: [2, 4] }], e);
    expect((await sizes(e.bytes)).map(s => s[1])).toEqual([562, 564]);
    await expect(executePdfActions([{ action: 'extract_pages', pages: [2] }, { action: 'delete_pages', pages: [2] }], e)).rejects.toMatchObject({ code: 'needPage' });
  });
  it('changes nothing when there is nothing to do, and refuses oversized jobs before starting', async () => {
    const h = bytesHost(await makePdf(1), 1, [paper()]);
    const r = await executePdfActions([{ action: 'remove_stain', pages: [1], color: 'blue' }, { action: 'crop_page', pages: [1] }], h);
    expect(r.changed).toBe(false); expect(r.steps.every(s => s.none)).toBe(true); expect(h.log).toEqual(['raster0']);
    const big = bytesHost(new Uint8Array(), 200, []);
    await expect(executePdfActions([{ action: 'grayscale', pages: Array.from({ length: MAX_RASTER_PAGES + 1 }, (_, i) => i + 1) }], big)).rejects.toMatchObject({ code: 'tooMany' });
    expect(big.log).toEqual([]);
    expect((await executePdfActions([{ action: 'print_pdf' }], h)).print).toBe(true);
  });
  it('places text before cropping and leaves it out of the picture work', async () => {
    const h = bytesHost(await makePdf(1), 1, [stained()]);
    await executePdfActions([{ action: 'crop_page', pages: [1] }, { action: 'grayscale', pages: [1] }, { action: 'add_text', pages: [1], x: 0.1, y: 0.1, size: 12, text: 'OK' }], h);
    expect(h.log).toEqual(['raster0', 'set0', 'flush', 'text', 'raster0', 'crop']);
    expect(h.texts).toEqual([[0, 0.1, 0.1, 12, 'OK']]);
  });
});

describe('request building', () => {
  it('attaches the picture only to the last message and only when given', () => {
    const msgs = [{ role: 'user' as const, content: 'a' }, { role: 'assistant' as const, content: 'b' }, { role: 'user' as const, content: 'c' }];
    const g = JSON.parse(buildAiRequest('gemini', 'k', 'gemini-3.5-flash-lite', msgs, 'doc', undefined, { imageJpg: 'QUJD', json: true, system: execSystemPrompt(S, 'L', true) }).init.body as string);
    expect(g.contents[2].parts[1].inline_data).toEqual({ mime_type: 'image/jpeg', data: 'QUJD' });
    expect(g.contents[0].parts).toHaveLength(1);
    expect(g.generationConfig.responseMimeType).toBe('application/json');
    expect(g.system_instruction.parts[0].text).toContain('Current page: 2 of 5');
    const x = JSON.parse(buildAiRequest('xai', 'k', 'grok-4', msgs, undefined, undefined, { imageJpg: 'QUJD' }).init.body as string);
    expect(x.messages[3].content[1].image_url.url).toBe('data:image/jpeg;base64,QUJD');
    const plain = JSON.parse(buildAiRequest('gemini', 'k', 'gemini-3.5-flash-lite', msgs, 'doc').init.body as string);
    expect(plain.contents[2].parts).toEqual([{ text: 'c' }]); expect(plain.generationConfig).toEqual({ temperature: 0.3 });
  });
  it('knows which default models see pictures', () => {
    expect(modelSeesImages('gemini', '')).toBe(true); expect(modelSeesImages('groq', '')).toBe(false); expect(modelSeesImages('xai', 'grok-3-mini')).toBe(false); expect(modelSeesImages('xai', 'grok-4')).toBe(true);
  });
});

it('new Serbian texts use no dashes, and page lists read well', () => {
  for (const [k, v] of Object.entries(DICTS71.sr)) if (/^ex[A-Zc_]/.test(k) && k !== 'exSummary') expect(v, k).not.toMatch(/[-–—]/);
  expect(pageList([1, 2, 3, 5])).toBe('1–3, 5'); expect(pageList([1, 2])).toBe('1, 2');
});

describe('translate_pdf executive mode', () => {
  it('parses natural PDF translation requests locally across languages', () => {
    expect(parseLocalCommand('Možeš li ovaj PDF file editivati da je sve na hrvatskom jeziku', S))
      .toEqual([{ action: 'translate_pdf', lang: 'hr' }]);
    expect(parseLocalCommand('Prevedi ovaj PDF na srpski', S))
      .toEqual([{ action: 'translate_pdf', lang: 'sr' }]);
    expect(parseLocalCommand('prevedi dokument u hrvatski', S))
      .toEqual([{ action: 'translate_pdf', lang: 'hr' }]);
    expect(parseLocalCommand('prebaci ovaj PDF na njemački', S))
      .toEqual([{ action: 'translate_pdf', lang: 'de' }]);
    expect(parseLocalCommand('edituj pdf na engleski', S))
      .toEqual([{ action: 'translate_pdf', lang: 'en' }]);
    expect(parseLocalCommand('Prevedi stranice 2 do 5 na njemački dvojezično', S))
      .toEqual([{ action: 'translate_pdf', lang: 'de', mode: 'bilingual', pages: '2-5' }]);
    expect(parseLocalCommand('translate pages 1-5 to English', S))
      .toEqual([{ action: 'translate_pdf', lang: 'en', pages: '1-5' }]);
    expect(parseLocalCommand('prevedi ovu stranicu na hrvatski dvojezično', S))
      .toEqual([{ action: 'translate_pdf', lang: 'hr', mode: 'bilingual', pages: 'current' }]);
  });

  it('does not falsely trigger translate_pdf on Q&A or summary prompts', () => {
    expect(parseLocalCommand('Objasni mi ovaj ugovor na hrvatskom', S)).toBeNull();
    expect(parseLocalCommand('Sažmi na hrvatskom', S)).toBeNull();
    expect(parseLocalCommand('Objasni mi ovu rečenicu na hrvatskom', S)).toBeNull();
    expect(parseLocalCommand('Prevedi ovu rečenicu na hrvatski', S)).toBeNull();
  });

  it('normalizes translate_pdf from AI JSON and documents it in system prompt', () => {
    const r = normalizeActions([
      { action: 'translate_pdf', lang: 'hr', mode: 'bilingual', pages: '2-5' },
      { type: 'translate_pdf', lang: 'German', pages: 'current' },
      { action: 'translate_pdf', lang: 'unknownlang' },
    ], S);
    expect(r.actions).toEqual([
      { action: 'translate_pdf', lang: 'hr', mode: 'bilingual', pages: '2-5' },
      { action: 'translate_pdf', lang: 'de', pages: 'current' },
    ]);
    expect(r.rejected).toBe(1);
    const sys = execSystemPrompt(S, 'L', true);
    expect(sys).toContain('translate_pdf');
    expect(sys).toContain('NEVER claim a PDF cannot be translated');
  });

  it('executes translate_pdf without mutating document bytes', async () => {
    const h = bytesHost(await makePdf(3), 3, []);
    const res = await executePdfActions([{ action: 'translate_pdf', lang: 'hr', pages: '2-3' }], h);
    expect(res.changed).toBe(false);
    expect(res.translate).toEqual({ lang: 'hr', mode: undefined, pages: '2-3' });
    expect(res.steps).toEqual([{ action: 'translate_pdf', pages: [], lang: 'hr', mode: undefined, pageSpec: '2-3' }]);
  });
});
