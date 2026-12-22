// The 🧰 PDF tools panel: document-wide operations (watermark, page numbers, crop, compress, password,
// OCR, redaction, conversions, print). Everything runs on the device.
import { t as tr, getLang } from '../i18n';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { h, modal, toast, pickFile, readAsDataURL, loadImageScaled, fmtSize } from '../ui';
import { exportFile, safeName } from '../share';
import { bridge, bytesToBase64 } from '../android';
import type { PdfCtx, PRef } from './pdf';
import { docOpts } from './pdf';
import { dataUrlBytes } from '../core/pdfops';
import type { OcrWord, TItem } from '../core/pdftools';
import { newId } from '../store';
import { stripPdfMetadata } from '../core/cleanmeta';
import { clusterPdfItemsToGrid, pdfPagesToHtml } from '../core/pdfconvert';
import { openDiffModal } from '../core/diff';

const fontsP = () => import('../fonts').then(m => m.loadFonts());

function field(label: string, input: HTMLElement) { return h('label', { class: 'field' }, h('span', {}, label), input); }
function select(opts: [string, string][], value: string, testid?: string) {
  const s = h('select', { class: 'input', 'data-testid': testid }, opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l))) as HTMLSelectElement;
  return s;
}
function num(value: number, min: number, max: number, testid?: string) { return h('input', { class: 'input', type: 'number', value: String(value), min: String(min), max: String(max), inputmode: 'decimal', 'data-testid': testid }) as HTMLInputElement; }
function text(value: string, testid?: string, placeholder = '') { const i = h('input', { class: 'input', type: 'text', placeholder, 'data-testid': testid }) as HTMLInputElement; i.value = value; i.dir = 'auto'; return i; }
function check(label: string, on: boolean, testid?: string) { const i = h('input', { type: 'checkbox', checked: on, 'data-testid': testid }) as HTMLInputElement; return { el: h('label', { class: 'row' }, i, label), input: i }; }

/** A small modal form; ok() returns false to keep it open. */
function formModal(title: string, body: HTMLElement[], okLabel: string, ok: (m: { close: () => void; status: HTMLElement }) => Promise<boolean | void>, testid?: string) {
  const status = h('p', { class: 'muted', 'data-testid': 'tool-status' });
  const okBtn = h('button', { class: 'btn primary', 'data-testid': testid ?? 'tool-ok' }, okLabel) as HTMLButtonElement;
  const m = modal(title, h('div', { class: 'stack' }, ...body, status, h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => m.close() }, tr('cancel')), okBtn)), { wide: true });
  okBtn.onclick = async () => {
    okBtn.disabled = true;
    try { const r = await ok({ close: m.close, status }); if (r !== false) m.close(); }
    catch (e) { console.error(e); status.textContent = tr('toolFailed', { msg: (e as Error).message }); }
    finally { okBtn.disabled = false; }
  };
  return m;
}
function progress(title: string) {
  const msg = h('p', { 'data-testid': 'progress-msg' }, tr('working'));
  const bar = h('progress', { max: 100, value: 0, style: { width: '100%' } }) as HTMLProgressElement;
  let cancelled = false;
  const m = modal(title, h('div', { class: 'stack' }, msg, bar, h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => { cancelled = true; m.close(); } }, tr('cancel')))), { onClose: () => { cancelled = true; } });
  return { set: (t: string, p?: number) => { msg.textContent = t; if (p != null) bar.value = p; }, close: () => { cancelled = false; m.wrap.remove(); }, get cancelled() { return cancelled; } };
}

// ---------- password ----------
function askPassword(title: string, confirm = false): Promise<string | null> {
  return new Promise(resolve => {
    let done = false;
    const a = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', 'data-testid': 'pw-input', placeholder: tr('password') }) as HTMLInputElement;
    const b = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', 'data-testid': 'pw-confirm', placeholder: tr('repeatPassword') }) as HTMLInputElement;
    const err = h('p', { class: 'error', style: { margin: '0' } });
    const finish = (v: string | null) => { if (done) return; done = true; m.close(); resolve(v); };
    const m = modal(title, h('form', { class: 'stack', onsubmit: (e: Event) => {
      e.preventDefault();
      if (!a.value) { err.textContent = tr('passwordEmpty'); return; }
      if (confirm && a.value !== b.value) { err.textContent = tr('passwordMismatch'); return; }
      finish(a.value);
    } }, a, confirm ? b : null, err,
      h('div', { class: 'row end' }, h('button', { type: 'button', class: 'btn', onclick: () => finish(null) }, tr('cancel')), h('button', { type: 'submit', class: 'btn primary', 'data-testid': 'pw-ok' }, tr('ok')))),
      { onClose: () => { if (!done) { done = true; resolve(null); } } });
    setTimeout(() => a.focus(), 50);
  });
}
/** Opens password-protected PDFs: asks for the password and removes it (AES/RC4 via QPDF). null = user cancelled. */
export async function unlockPdf(b: Uint8Array, name = ''): Promise<Uint8Array | null> {
  const q = await import('../core/qpdf');
  if (await q.needsPassword(b)) {
    for (;;) {
      const pw = await askPassword(tr('pdfPasswordPrompt', { name }));
      if (pw === null) return null;
      try { const d = await q.decryptPdf(b, pw); toast(tr('passwordRemoved')); return d; } catch { toast(tr('wrongPassword')); }
    }
  }
  return (await q.stripOwnerPassword(b)) ?? b;
}

// ---------- shared helpers ----------
async function tempDoc(bytes: Uint8Array) { const t = pdfjs.getDocument(docOpts(bytes)); return { doc: await t.promise, destroy: () => t.destroy() }; }
/** Text items of a page in display coordinates (top-left origin, points), horizontal text only. */
async function pageItems(doc: pdfjs.PDFDocumentProxy, pageNo: number, rotation = 0): Promise<{ items: TItem[]; dw: number; dh: number }> {
  const page = await doc.getPage(pageNo);
  const vp = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
  const tc = await page.getTextContent();
  const items: TItem[] = [];
  for (const it of tc.items as any[]) {
    if (typeof it.str !== 'string' || !it.str.trim()) continue;
    const tx = pdfjs.Util.transform(vp.transform, it.transform);
    const fh = Math.hypot(tx[2], tx[3]);
    if (Math.abs(tx[1]) > 0.01 * fh || Math.abs(tx[2]) > 0.01 * fh) continue; // not horizontal on screen
    items.push({ str: it.str.replace(/[\u0000-\u001F]/g, ''), x: tx[4], y: tx[5] - fh, w: it.width || it.str.length * fh * 0.5, h: fh });
  }
  return { items, dw: vp.width, dh: vp.height };
}
const canvasBytes = (c: HTMLCanvasElement, type: 'image/jpeg' | 'image/png', q = 0.9) => new Promise<Uint8Array>((res, rej) => c.toBlob(b => b ? b.arrayBuffer().then(a => res(new Uint8Array(a))) : rej(new Error('canvas')), type, q));
async function zip(files: { name: string; data: Uint8Array }[]): Promise<Blob> {
  const JSZip = (await import('jszip')).default;
  const z = new JSZip();
  for (const f of files) z.file(f.name, f.data);
  return z.generateAsync({ type: 'blob', mimeType: 'application/zip' });
}
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ---------- panel ----------
export function openToolsPanel(ctx: PdfCtx) {
  const item = (icon: string, label: string, hint: string, testid: string, fn: () => void) =>
    h('button', { class: 'btn list-btn tool-item', 'data-testid': testid, onclick: () => { m.close(); fn(); } }, h('strong', {}, icon + '  ' + label), h('small', {}, hint));
  const group = (title: string, ...items: HTMLElement[]) => h('div', { class: 'stack tool-group' }, h('h3', { class: 'tool-group-title' }, title), ...items);
  const n = ctx.pendingRedactions();
  const m = modal(tr('pdfTools'), h('div', { class: 'stack', 'data-testid': 'tools-panel' },
    group(tr('grpProtect'),
      item('⬛', tr('applyRedactions') + (n ? ' (' + n + ')' : ''), tr('applyRedactionsHint'), 'tool-apply-redactions', () => applyRedactions(ctx)),
      item('🧹', 'Podijeli čisto (bez metapodataka)', 'Trajno briše autora, naslov, datume i XMP metapodatke prije slanja', 'tool-clean-share', async () => {
        if (ctx.pendingRedactions() && !(await applyRedactions(ctx))) return;
        exportFile(ctx.name() + '-cisto', 'pdf', async () => {
          const clean = await stripPdfMetadata(await ctx.bakeAll());
          toast('Metapodaci uklonjeni ✓ Fajl je spreman za čisto dijeljenje.', 3500);
          return clean;
        });
      }),
      item('🔒', tr('protectPassword'), tr('protectPasswordHint'), 'tool-protect', () => protect(ctx)),
      item('🔓', tr('removePassword'), tr('removePasswordHint'), 'tool-unprotect', () => removePassword(ctx))),
    group(tr('grpEdit'),
      item('🔠', tr('ocr'), tr('ocrHint'), 'tool-ocr', () => ocrDialog(ctx)),
      item('💧', tr('watermark'), tr('watermarkHint'), 'tool-watermark', () => watermarkDialog(ctx)),
      item('#️⃣', tr('headerFooter'), tr('headerFooterHint'), 'tool-header-footer', () => headerFooterDialog(ctx)),
      item('✂️', tr('cropPages'), tr('cropPagesHint'), 'tool-crop', () => cropDialog(ctx))),
    group(tr('grpPages'),
      item('🖼', tr('insertImagesAsPages'), tr('insertImagesAsPagesHint'), 'tool-images-pages', async () => { if (await insertImagePages(ctx, ctx.currentPage() + 1)) await ctx.relayout(); }),
      item('📤', tr('extractPages'), tr('extractPagesHint'), 'tool-extract', () => extractDialog(ctx)),
      item('🪓', tr('splitPdf'), tr('splitPdfHint'), 'tool-split', () => splitDialog(ctx))),
    group(tr('grpConvert'),
      item('📝', 'Pretvori u Word (.docx)', 'Izvlači pasuse i naslove i otvara direktno u Word editoru', 'tool-to-word', () => toWordDirect(ctx)),
      item('📊', 'Izvuci tabelu u Excel (.xlsx)', 'Grupira redove i kolone i otvara direktno u Excel editoru', 'tool-to-excel', () => toExcelDirect(ctx)),
      item('⚖️', 'Uporedi dokumente (Diff)', 'Vizuelno poređenje izmjena između dva dokumenta', 'tool-diff', () => openDiffModal()),
      item('🖼', tr('toImages'), tr('toImagesHint'), 'tool-to-images', () => toImagesDialog(ctx)),
      item('🗜', tr('compress'), tr('compressHint'), 'tool-compress', () => compressDialog(ctx)),
      item('🖨', tr('print'), tr('printHint'), 'tool-print', () => printPdf(ctx)),
      item('📋', tr('copyText'), tr('copyTextHint'), 'tool-copy', () => ctx.openCopyText()))), { wide: true });
}

// ---------- redaction: rasterize affected pages so the covered content is really gone ----------
export async function applyRedactions(ctx: PdfCtx): Promise<boolean> {
  const st = ctx.state, docs = ctx.docs();
  const targets = st.pages.map((p, i) => ({ p, i, marks: (st.annots[p.key] ?? []).filter(a => a.kind === 'redact') as { x: number; y: number; w: number; h: number }[] })).filter(t => t.marks.length);
  if (!targets.length) { toast(tr('noRedactions'), 3500); return false; }
  const pr = progress(tr('applyRedactions'));
  try {
    const fonts = await fontsP();
    const out: { jpg: Uint8Array; dw: number; dh: number; words: OcrWord[]; imgW: number; imgH: number }[] = [];
    for (let k = 0; k < targets.length; k++) {
      if (pr.cancelled) return false;
      const t = targets[k];
      pr.set(tr('pageOf', { n: t.i + 1, total: st.pages.length }), (k / targets.length) * 100);
      const { dw, dh } = await ctx.pageDims(t.i);
      const scale = Math.min(200 / 72, Math.sqrt(9_000_000 / (dw * dh)));
      const c = await ctx.renderToCanvas(docs[t.p.src], t.p.index + 1, scale, t.p.rot);
      const x = c.getContext('2d')!;
      x.fillStyle = '#000';
      for (const r of t.marks) x.fillRect(Math.floor(r.x * scale) - 1, Math.floor(r.y * scale) - 1, Math.ceil(r.w * scale) + 2, Math.ceil(r.h * scale) + 2);
      // keep the text outside the boxes selectable/searchable; any text item touching a box is dropped entirely
      const { items } = await pageItems(docs[t.p.src], t.p.index + 1, t.p.rot);
      const hit = (it: TItem) => t.marks.some(r => it.x < r.x + r.w && it.x + it.w > r.x && it.y < r.y + r.h && it.y + it.h * 1.2 > r.y);
      const words: OcrWord[] = items.filter(it => !hit(it)).map(it => ({ text: it.str, x0: it.x, y0: it.y, x1: it.x + it.w, y1: it.y + it.h * 1.15 }));
      out.push({ jpg: await canvasBytes(c, 'image/jpeg', 0.92), dw, dh, words, imgW: dw, imgH: dh });
    }
    const { rasterPagesPdf } = await import('../core/pdftools');
    const bytes = await rasterPagesPdf(out, { regular: fonts.regular, arabic: fonts.arabic });
    ctx.snap();
    const si = await ctx.addSrc(bytes);
    targets.forEach((t, k) => { t.p.src = si; t.p.index = k; t.p.rot = 0; st.annots[t.p.key] = (st.annots[t.p.key] ?? []).filter(a => a.kind !== 'redact'); });
    ctx.gcSrcs();
    await ctx.reload(); ctx.save();
    pr.close();
    toast(tr('redactionsApplied', { n: targets.reduce((s, t) => s + t.marks.length, 0) }), 3500);
    return true;
  } catch (e) { pr.close(); console.error(e); toast(tr('toolFailed', { msg: (e as Error).message }), 4000); return false; }
}

// ---------- password ----------
async function protect(ctx: PdfCtx) {
  const pw = await askPassword(tr('protectPassword'), true);
  if (!pw) return;
  if (ctx.pendingRedactions() && !(await applyRedactions(ctx))) return;
  exportFile(ctx.name(), 'pdf', async () => { const { encryptPdf } = await import('../core/qpdf'); return encryptPdf(await ctx.bakeAll(), { userPassword: pw }); });
  toast(tr('protectedInfo'), 4000);
}
async function removePassword(ctx: PdfCtx) {
  toast(tr('removePasswordInfo'), 4500);
  exportFile(ctx.name(), 'pdf', () => ctx.bakeAll());
}

// ---------- watermark / header-footer / crop ----------
function watermarkDialog(ctx: PdfCtx) {
  const txt = text(tr('watermarkDefault'), 'wm-text');
  const op = select([['0.15', '15%'], ['0.3', '30%'], ['0.5', '50%']], '0.3');
  const size = select([['s', tr('sizeSmall')], ['m', tr('sizeMedium')], ['l', tr('sizeLarge')]], 'm');
  const angle = select([['45', tr('diagonal')], ['0', tr('horizontal')]], '45');
  const col = select([['#9ca3af', tr('colorGray')], ['#dc2626', tr('colorRed')], ['#1d4ed8', tr('colorBlue')]], '#9ca3af');
  formModal(tr('watermark'), [field(tr('text'), txt), field(tr('opacity'), op), field(tr('size'), size), field(tr('direction'), angle), field(tr('color'), col)], tr('apply'), async ({ status }) => {
    if (!txt.value.trim()) return false;
    status.textContent = tr('working');
    const { addWatermark } = await import('../core/pdftools');
    const f = await fontsP();
    const { dw, dh } = await ctx.pageDims(0);
    const base = Math.min(dw, dh) / 9;
    const bytes = await addWatermark(await ctx.bakeAll(false), { text: txt.value.trim(), opacity: +op.value, size: base * ({ s: 0.6, m: 1, l: 1.5 } as any)[size.value], angle: +angle.value, color: col.value }, { regular: f.regular, arabic: f.arabic });
    await ctx.replaceDoc(bytes);
    toast(tr('watermarkAdded'));
  }, 'wm-apply');
}
function headerFooterDialog(ctx: PdfCtx) {
  const numbers = check(tr('addPageNumbers'), true, 'hf-numbers');
  const pos = select([['bc', tr('posBottomCenter')], ['br', tr('posBottomRight')], ['bl', tr('posBottomLeft')], ['tc', tr('posTopCenter')], ['tr', tr('posTopRight')], ['tl', tr('posTopLeft')]], 'bc', 'hf-pos');
  const fmt = select([['{n}', '1, 2, 3'], ['{n} / {total}', '1 / 9'], [tr('pageNumFormat'), tr('pageNumFormat').replace('{n}', '1').replace('{total}', '9')]], '{n} / {total}', 'hf-format');
  const start = num(1, 1, 9999, 'hf-start');
  const header = text('', 'hf-header', tr('headerText'));
  const footer = text('', 'hf-footer', tr('footerText'));
  const skip = check(tr('skipFirstPage'), false);
  formModal(tr('headerFooter'), [numbers.el, field(tr('position'), pos), field(tr('format'), fmt), field(tr('startAt'), start), field(tr('header'), header), field(tr('footerLabel'), footer), skip.el], tr('apply'), async ({ status }) => {
    if (!numbers.input.checked && !header.value.trim() && !footer.value.trim()) return false;
    status.textContent = tr('working');
    const { addHeaderFooter } = await import('../core/pdftools');
    const f = await fontsP();
    const bytes = await addHeaderFooter(await ctx.bakeAll(false), { numbers: numbers.input.checked, numberPos: pos.value as any, format: fmt.value, start: Math.max(1, +start.value || 1), header: header.value.trim(), footer: footer.value.trim(), skipFirst: skip.input.checked }, { regular: f.regular, arabic: f.arabic });
    await ctx.replaceDoc(bytes);
    toast(tr('headerFooterAdded'));
  }, 'hf-apply');
}
function cropDialog(ctx: PdfCtx) {
  const top = num(0, 0, 45, 'crop-top'), right = num(0, 0, 45, 'crop-right'), bottom = num(0, 0, 45, 'crop-bottom'), left = num(0, 0, 45, 'crop-left');
  const scope = select([['all', tr('allPages')], ['cur', tr('currentPage')]], 'all', 'crop-scope');
  formModal(tr('cropPages'), [h('p', { class: 'muted' }, tr('cropInfo')), field(tr('top') + ' %', top), field(tr('bottom') + ' %', bottom), field(tr('left') + ' %', left), field(tr('right') + ' %', right), field(tr('applyTo'), scope)], tr('apply'), async ({ status }) => {
    const clamp = (i: HTMLInputElement) => Math.max(0, Math.min(45, +i.value || 0)) / 100;
    const m = { top: clamp(top), right: clamp(right), bottom: clamp(bottom), left: clamp(left) };
    if (m.top + m.bottom > 0.9 || m.left + m.right > 0.9) { status.textContent = tr('cropTooMuch'); return false; }
    status.textContent = tr('working');
    const cur = ctx.currentPage();
    const pages = scope.value === 'cur' ? [cur] : ctx.state.pages.map((_, i) => i);
    const dims = await Promise.all(ctx.state.pages.map((_, i) => ctx.pageDims(i)));
    const { cropPages } = await import('../core/pdftools');
    const bytes = await cropPages(await ctx.bakeAll(false), m, pages);
    await ctx.replaceDoc(bytes, (_k, i) => pages.includes(i) ? [-m.left * dims[i].dw, -m.top * dims[i].dh] : null);
    toast(tr('cropped'));
  }, 'crop-apply');
}

// ---------- pages ----------
export async function insertImagePages(ctx: PdfCtx, at: number): Promise<boolean> {
  const files = await pickFile('image/*', true);
  if (!files.length) return false;
  const { imagesToPdf } = await import('../core/pdftools');
  const imgs = [];
  for (const f of files) {
    try { const { url, w, h: hh } = await loadImageScaled(await readAsDataURL(f), 2400); const { bytes, mime } = dataUrlBytes(url); imgs.push({ bytes, mime, w, h: hh }); }
    catch { toast(tr('cannotOpenNamed', { name: f.name })); }
  }
  if (!imgs.length) return false;
  const bytes = await imagesToPdf(imgs, 'a4');
  ctx.snap();
  const si = await ctx.addSrc(bytes);
  const refs: PRef[] = imgs.map((_, k) => ({ src: si, index: k, rot: 0, key: newId() }));
  ctx.state.pages.splice(Math.min(at, ctx.state.pages.length), 0, ...refs);
  ctx.save();
  toast(tr('imagesInserted', { n: imgs.length }));
  return true;
}
export function extractDialog(ctx: PdfCtx) {
  const total = ctx.state.pages.length;
  const r = text('1-' + Math.min(total, 2), 'extract-ranges', '1-3, 5');
  formModal(tr('extractPages'), [h('p', { class: 'muted' }, tr('rangesHelp', { total })), field(tr('pages'), r)], tr('extract'), async ({ status }) => {
    const { parseRanges, extractPages } = await import('../core/pdftools');
    const idx = parseRanges(r.value, total);
    if (!idx.length) { status.textContent = tr('rangesInvalid'); return false; }
    exportFile(ctx.name() + ' (' + r.value.replace(/\s+/g, '') + ')', 'pdf', async () => extractPages(await ctx.bakeAll(), idx));
  }, 'extract-ok');
}
export function splitDialog(ctx: PdfCtx) {
  const every = num(1, 1, 999, 'split-every');
  formModal(tr('splitPdf'), [field(tr('splitEvery'), every)], tr('split'), async () => {
    const n = Math.max(1, Math.round(+every.value || 1));
    exportFile(ctx.name(), 'zip', async () => {
      const { splitPdf } = await import('../core/pdftools');
      const parts = await splitPdf(await ctx.bakeAll(), n);
      return zip(parts.map((d, i) => ({ name: safeName(ctx.name() + ' ' + (i + 1), 'pdf'), data: d })));
    });
  }, 'split-ok');
}

// ---------- conversions ----------
async function allItems(ctx: PdfCtx) {
  const t = await tempDoc(await ctx.bakeAll());
  const pages: TItem[][] = [];
  for (let i = 1; i <= t.doc.numPages; i++) pages.push((await pageItems(t.doc, i)).items);
  t.destroy();
  return pages;
}
async function toWord(ctx: PdfCtx) {
  exportFile(ctx.name(), 'docx', async () => {
    const pages = await allItems(ctx);
    if (!pages.some(p => p.length)) throw new Error(tr('noTextUseOcr'));
    const { itemsToParagraphs } = await import('../core/pdftools');
    const { blocksToDocx } = await import('../core/docmodel');
    const blocks: any[] = [];
    pages.forEach((items, i) => {
      if (i > 0) blocks.push({ kind: 'p', runs: [{ text: '' }] });
      for (const p of itemsToParagraphs(items)) blocks.push({ kind: 'p', runs: [{ text: p }], rtl: /[\u0590-\u08FF]/.test(p) || undefined });
    });
    return blocksToDocx(blocks, ctx.name());
  });
}
async function toExcel(ctx: PdfCtx) {
  exportFile(ctx.name(), 'xlsx', async () => {
    const pages = await allItems(ctx);
    if (!pages.some(p => p.length)) throw new Error(tr('noTextUseOcr'));
    const { itemsToTable } = await import('../core/pdftools');
    const { toXlsxBytes } = await import('../core/xlsxio');
    const { addr } = await import('../core/formula');
    const sheets = pages.map((items, i) => {
      const cells: Record<string, string> = {};
      itemsToTable(items).forEach((row, r) => row.forEach((v, c) => { if (v) cells[addr(c, r)] = v; }));
      return { name: tr('sheetPage', { n: i + 1 }).slice(0, 31), cells };
    }).filter(s => Object.keys(s.cells).length);
    return toXlsxBytes(sheets);
  });
}
function toImagesDialog(ctx: PdfCtx) {
  const fmt = select([['png', 'PNG'], ['jpg', 'JPG']], 'png', 'img-format');
  const dpi = select([['96', '96 dpi'], ['150', '150 dpi'], ['220', '220 dpi']], '150', 'img-dpi');
  const scope = select([['all', tr('allPages')], ['cur', tr('currentPage')]], 'all', 'img-scope');
  formModal(tr('toImages'), [field(tr('format'), fmt), field(tr('resolution'), dpi), field(tr('applyTo'), scope)], tr('export'), async () => {
    const cur = ctx.currentPage();
    const one = scope.value === 'cur' || ctx.state.pages.length === 1;
    const ext = fmt.value;
    exportFile(ctx.name() + (scope.value === 'cur' ? ' ' + (cur + 1) : ''), one ? ext : 'zip', async () => {
      const t = await tempDoc(await ctx.bakeAll());
      const pagesNo = scope.value === 'cur' ? [cur + 1] : Array.from({ length: t.doc.numPages }, (_, i) => i + 1);
      const files: { name: string; data: Uint8Array }[] = [];
      for (const n of pagesNo) {
        let scale = +dpi.value / 72;
        const page = await t.doc.getPage(n); const vp = page.getViewport({ scale: 1 });
        if (vp.width * vp.height * scale * scale > 16_000_000) scale = Math.sqrt(16_000_000 / (vp.width * vp.height));
        const c = await ctx.renderToCanvas(t.doc, n, scale);
        files.push({ name: safeName(ctx.name() + ' ' + n, ext), data: await canvasBytes(c, ext === 'png' ? 'image/png' : 'image/jpeg', 0.9) });
        c.width = c.height = 0;
      }
      t.destroy();
      if (one) return new Blob([files[0].data as BlobPart], { type: ext === 'png' ? 'image/png' : 'image/jpeg' });
      return zip(files);
    });
  }, 'img-ok');
}
function compressDialog(ctx: PdfCtx) {
  const mode = select([['lossless', tr('compressLossless')], ['strong', tr('compressStrong')]], 'lossless', 'compress-mode');
  formModal(tr('compress'), [field(tr('method'), mode), h('p', { class: 'muted' }, tr('compressInfo'))], tr('compress'), async ({ status }) => {
    status.textContent = tr('working');
    const orig = await ctx.bakeAll();
    let out: Uint8Array;
    if (mode.value === 'lossless') { const { optimizePdf } = await import('../core/qpdf'); out = await optimizePdf(orig); }
    else {
      const t = await tempDoc(orig);
      const pages = [];
      for (let n = 1; n <= t.doc.numPages; n++) {
        status.textContent = tr('pageOf', { n, total: t.doc.numPages });
        const page = await t.doc.getPage(n); const vp = page.getViewport({ scale: 1 });
        const c = await ctx.renderToCanvas(t.doc, n, 110 / 72);
        const { items } = await pageItems(t.doc, n);
        pages.push({ jpg: await canvasBytes(c, 'image/jpeg', 0.6), dw: vp.width, dh: vp.height, words: items.map(it => ({ text: it.str, x0: it.x, y0: it.y, x1: it.x + it.w, y1: it.y + it.h * 1.15 })), imgW: vp.width, imgH: vp.height });
      }
      t.destroy();
      const f = await fontsP();
      const { rasterPagesPdf } = await import('../core/pdftools');
      out = await rasterPagesPdf(pages, { regular: f.regular, arabic: f.arabic });
      if (out.length >= orig.length) out = orig;
    }
    const saved = Math.max(0, Math.round((1 - out.length / orig.length) * 100));
    toast(tr('compressResult', { from: fmtSize(orig.length), to: fmtSize(out.length), pct: saved }), 5000);
    exportFile(ctx.name(), 'pdf', async () => out);
  }, 'compress-ok');
}
async function printPdf(ctx: PdfCtx) {
  const bytes = await ctx.bakeAll();
  const br = bridge as any;
  if (br) { br.saveFile(safeName(ctx.name(), 'pdf'), 'application/pdf', bytesToBase64(bytes), 'print'); return; }
  if (isIOS()) { toast(tr('printIosHint'), 5000); exportFile(ctx.name(), 'pdf', async () => bytes); return; }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }));
  const fr = h('iframe', { 'data-testid': 'print-frame', style: { position: 'fixed', right: '0', bottom: '0', width: '1px', height: '1px', border: '0', opacity: '0' }, src: url }) as HTMLIFrameElement;
  fr.onload = () => { try { fr.contentWindow!.focus(); fr.contentWindow!.print(); } catch { window.open(url, '_blank'); } };
  document.body.appendChild(fr);
  setTimeout(() => { fr.remove(); URL.revokeObjectURL(url); }, 120_000);
}

// ---------- OCR (tesseract.js; language data is downloaded once and cached by the browser) ----------
export const OCR_LANGS: [string, string][] = [['eng', 'English'], ['deu', 'Deutsch'], ['srp_latn', 'Srpski (latinica)'], ['srp', 'Српски (ћирилица)'], ['hrv', 'Hrvatski'], ['bos', 'Bosanski'], ['fra', 'Français'], ['spa', 'Español'], ['ita', 'Italiano'], ['ara', 'العربية']];
const UI_TO_OCR: Record<string, string> = { sr: 'srp_latn', 'sr-Cyrl': 'srp', bs: 'bos', hr: 'hrv', en: 'eng', de: 'deu', fr: 'fra', es: 'spa', it: 'ita', ar: 'ara' };
export function ocrDialog(ctx: PdfCtx) {
  const def = new Set(['eng', UI_TO_OCR[getLang()] ?? 'eng']);
  const boxes = OCR_LANGS.map(([id, label]) => ({ id, ...check(label, def.has(id), 'ocr-lang-' + id) }));
  const scope = select([['notext', tr('pagesWithoutText')], ['all', tr('allPages')], ['cur', tr('currentPage')]], 'notext', 'ocr-scope');
  formModal(tr('ocr'), [h('p', { class: 'muted' }, tr('ocrInfo')), h('div', { class: 'ocr-langs' }, boxes.map(b => b.el)), field(tr('applyTo'), scope)], tr('startOcr'), async ({ status }) => {
    const langs = boxes.filter(b => b.input.checked).map(b => b.id);
    if (!langs.length) { status.textContent = tr('chooseLanguage'); return false; }
    runOcr(ctx, langs, scope.value as any);
  }, 'ocr-start');
}
export async function runOcr(ctx: PdfCtx, langs: string[], scope: 'notext' | 'all' | 'cur') {
  const st = ctx.state, docs = ctx.docs();
  const pr = progress(tr('ocr'));
  let worker: any;
  try {
    let idx = scope === 'cur' ? [ctx.currentPage()] : st.pages.map((_, i) => i);
    if (scope === 'notext') {
      const keep: number[] = [];
      for (const i of idx) { const p = st.pages[i]; const tc = await (await docs[p.src].getPage(p.index + 1)).getTextContent(); const n = (tc.items as any[]).reduce((s, it) => s + (it.str?.trim().length ?? 0), 0); if (n < 15) keep.push(i); }
      idx = keep;
    }
    if (!idx.length) { pr.close(); toast(tr('ocrNothingToDo'), 3500); return; }
    pr.set(tr('ocrLoading'), 2);
    const T = await import('tesseract.js');
    worker = await T.createWorker(langs, 1, { logger: (m: any) => { if (m.status && /load|init/i.test(m.status)) pr.set(tr('ocrLoading') + ' ' + Math.round((m.progress || 0) * 100) + '%'); } });
    const results: { ref: PRef; words: OcrWord[]; w: number; h: number }[] = [];
    for (let k = 0; k < idx.length; k++) {
      if (pr.cancelled) { await worker.terminate(); return; }
      const ref = st.pages[idx[k]];
      pr.set(tr('ocrPage', { n: idx[k] + 1, done: k, total: idx.length }), 5 + (k / idx.length) * 90);
      const { dw, dh } = await ctx.pageDims(idx[k]);
      const scale = Math.min(3, 2400 / Math.max(dw, dh));
      const c = await ctx.renderToCanvas(docs[ref.src], ref.index + 1, scale, ref.rot);
      const r = await worker.recognize(c, {}, { blocks: true, text: true });
      const words: OcrWord[] = [];
      for (const b of r.data.blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) for (const w of l.words ?? []) if (w.text?.trim() && (w.confidence ?? 100) > 20) words.push({ text: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
      results.push({ ref, words, w: c.width, h: c.height });
      c.width = c.height = 0;
    }
    await worker.terminate(); worker = null;
    pr.set(tr('working'), 97);
    const { PDFDocument } = await import('pdf-lib');
    const { addInvisibleText } = await import('../core/pdftools');
    const f = await fontsP();
    const out = await PDFDocument.create();
    const loaded = new Map<number, any>();
    for (const r of results) {
      let d = loaded.get(r.ref.src);
      if (!d) { d = await PDFDocument.load(st.srcs[r.ref.src], { ignoreEncryption: true }); loaded.set(r.ref.src, d); }
      const [p] = await out.copyPages(d, [r.ref.index]); out.addPage(p);
    }
    let bytes = await out.save();
    let count = 0;
    for (let k = 0; k < results.length; k++) if (results[k].words.length) { bytes = await addInvisibleText(bytes, k, results[k].words, results[k].w, results[k].h, { regular: f.regular, arabic: f.arabic }, results[k].ref.rot); count += results[k].words.length; }
    ctx.snap();
    const si = await ctx.addSrc(bytes);
    results.forEach((r, k) => { r.ref.src = si; r.ref.index = k; });
    ctx.gcSrcs();
    await ctx.reload(); ctx.save();
    pr.close();
    toast(count ? tr('ocrDone', { n: count, pages: results.length }) : tr('ocrNoText'), 4500);
  } catch (e) {
    try { await worker?.terminate(); } catch { /* */ }
    pr.close(); console.error(e);
    toast(tr('ocrFailed', { msg: (e as Error).message }), 5000);
  }
}

/** 1-tap PDF -> Word (.docx) creating and opening directly in DocsStudio Word editor. */
async function toWordDirect(ctx: PdfCtx) {
  const pr = progress('Pretvaram PDF u Word…');
  try {
    const pages = await allItems(ctx);
    if (!pages.some(p => p.length)) throw new Error(tr('noTextUseOcr'));
    const html = pdfPagesToHtml(pages);
    pr.close();
    const { createDoc } = await import('../main');
    toast('Otvoreno u Word editoru ✓');
    await createDoc('docx', ctx.name() + ' (Word)', { html });
  } catch (e) {
    pr.close();
    toast((e as Error).message, 3500);
  }
}

/** 1-tap PDF -> Excel (.xlsx) clustering rows/columns and opening directly in DocsStudio Excel editor. */
async function toExcelDirect(ctx: PdfCtx) {
  const pr = progress('Izvlačim tabelu u Excel…');
  try {
    const pages = await allItems(ctx);
    if (!pages.some(p => p.length)) throw new Error(tr('noTextUseOcr'));
    const sheets = pages
      .map((items, idx) => clusterPdfItemsToGrid(items, 'Strana ' + (idx + 1)))
      .filter(s => Object.keys(s.cells).length > 0);
    if (!sheets.length) throw new Error(tr('noTextUseOcr'));
    pr.close();
    const { createDoc } = await import('../main');
    toast('Tabela otvorena u Excel editoru ✓');
    await createDoc('xlsx', ctx.name() + ' (Excel)', { sheets, active: 0 });
  } catch (e) {
    pr.close();
    toast((e as Error).message, 3500);
  }
}
