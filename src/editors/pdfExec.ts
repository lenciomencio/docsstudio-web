// Runs the AI executive actions on the PDF that is open in the editor.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PdfCtx } from './pdf';
import { docOpts, moveAnnot } from './pdf';
import { canvasBytes, pageItems } from './pdftools-ui';
import { savePdf, rotateAnnots, type Annot } from '../core/pdfops';
import { cropPageBoxes, rasterPagesPdf, type OcrWord } from '../core/pdftools';
import { loadFonts } from '../fonts';
import { newId } from '../store';
import { executePdfActions, type ExecResult, type NBox, type PdfAction, type PdfExecHost, type Raster } from '../ai/pdfActions';

interface Rendered { canvas: HTMLCanvasElement; dw: number; dh: number; words: OcrWord[] }

/** One page with its annotations and filled form fields, as it would print. Pending redaction marks stay separate. */
async function renderPage(ctx: PdfCtx, i: number, maxPx: number, maxScale: number, wantWords: boolean): Promise<Rendered> {
  const ref = ctx.state.pages[i];
  const annots = (ctx.state.annots[ref.key] ?? []).filter(a => a.kind !== 'redact');
  let doc = ctx.docs()[ref.src], pageNo = ref.index + 1, rot = ref.rot, task: pdfjs.PDFDocumentLoadingTask | undefined;
  if (annots.length) {
    await ctx.ensureSrcBytes();
    const f = await loadFonts();
    const bytes = await savePdf({ srcs: [ctx.state.srcs[ref.src]], pages: [{ src: 0, index: ref.index, rot: ref.rot }], pageKeys: [ref.key], annots: { [ref.key]: annots }, fieldValues: {}, font: f.regular, rtlFont: f.arabic });
    task = pdfjs.getDocument(docOpts(bytes)); doc = await task.promise; pageNo = 1; rot = 0;
  }
  try {
    const page = await doc.getPage(pageNo), rotation = (page.rotate + rot) % 360;
    const { width: dw, height: dh } = page.getViewport({ scale: 1, rotation });
    const vp = page.getViewport({ scale: Math.min(maxScale, Math.sqrt(maxPx / (dw * dh))), rotation });
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.floor(vp.width)); canvas.height = Math.max(1, Math.floor(vp.height));
    const x = canvas.getContext('2d', { willReadFrequently: true })!; x.fillStyle = '#fff'; x.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: x, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE } as any).promise;
    const words = wantWords ? (await pageItems(doc, pageNo, rot)).items.map(it => ({ text: it.str, x0: it.x, y0: it.y, x1: it.x + it.w, y1: it.y + it.h * 1.15 })) : [];
    return { canvas, dw, dh, words };
  } finally { task?.destroy(); }
}
const pixels = (c: HTMLCanvasElement): Raster => c.getContext('2d')!.getImageData(0, 0, c.width, c.height);

/** Small picture and measurements of the current page for the AI request. */
export async function pageForAi(ctx: PdfCtx): Promise<{ jpg: Uint8Array; raster: Raster }> {
  const { canvas } = await renderPage(ctx, ctx.currentPage(), 900_000, 2, false);
  return { jpg: await canvasBytes(canvas, 'image/jpeg', 0.72), raster: pixels(canvas) };
}

function createHost(ctx: PdfCtx): PdfExecHost {
  const st = ctx.state;
  const seen = new Map<number, Rendered>();
  let pending: { i: number; jpg: Uint8Array; r: Rendered }[] = [];
  // changed pages get a new key, so recognised text of the old picture is never placed on the new one
  const rekey = (i: number, annots: Annot[]) => { const p = st.pages[i], old = p.key; p.key = newId(); delete st.annots[old]; if (annots.length) st.annots[p.key] = annots; };
  return {
    pageCount: () => st.pages.length,
    raster: async i => {
      const r = await renderPage(ctx, i, 9_000_000, 220 / 72, true);
      const px = pixels(r.canvas);
      seen.set(i, r);
      return px;
    },
    setRaster: async (i, px) => {
      const r = seen.get(i)!; seen.delete(i);
      r.canvas.getContext('2d')!.putImageData(new ImageData(px.data as Uint8ClampedArray<ArrayBuffer>, px.width, px.height), 0, 0);
      pending.push({ i, jpg: await canvasBytes(r.canvas, 'image/jpeg', 0.92), r });
      r.canvas.width = r.canvas.height = 0; // frees the bitmap at once on phones
    },
    flushRasters: async () => {
      seen.clear();
      if (!pending.length) return;
      const f = await loadFonts();
      const src = await ctx.addSrc(await rasterPagesPdf(pending.map(({ jpg, r }) => ({ jpg, dw: r.dw, dh: r.dh, words: r.words, imgW: r.dw, imgH: r.dh })), { regular: f.regular, arabic: f.arabic }));
      pending.forEach(({ i }, k) => {
        rekey(i, (st.annots[st.pages[i].key] ?? []).filter(a => a.kind === 'redact'));
        Object.assign(st.pages[i], { src, index: k, rot: 0 });
      });
      pending = [];
    },
    crop: async (boxes: Map<number, NBox>) => {
      const dims = new Map<number, { dw: number; dh: number }>();
      for (const i of boxes.keys()) dims.set(i, await ctx.pageDims(i));
      const bytes = await cropPageBoxes(await ctx.bakeAll(false), boxes);
      for (const [i, b] of boxes) { const d = dims.get(i)!; rekey(i, (st.annots[st.pages[i].key] ?? []).map(a => moveAnnot(a, -b.x * d.dw, -b.y * d.dh))); }
      st.srcs = [bytes];
      st.pages = st.pages.map((p, i) => ({ src: 0, index: i, rot: 0, key: p.key }));
      await ctx.loadDocs();
    },
    rotate: async (i, deg) => {
      const p = st.pages[i];
      let { dw, dh } = await ctx.pageDims(i);
      const dir = deg === 270 ? -90 : 90;
      for (let k = deg === 180 ? 2 : 1; k > 0; k--) { st.annots[p.key] = rotateAnnots(st.annots[p.key] ?? [], dw, dh, dir); [dw, dh] = [dh, dw]; }
      p.rot = (p.rot + deg) % 360;
    },
    addText: async (i, x, y, size, text) => {
      const { dw, dh } = await ctx.pageDims(i);
      (st.annots[st.pages[i].key] ??= []).push({ id: newId(), kind: 'text', x: x * dw, y: y * dh, size, text, color: '#111827' });
    },
    keepPages: async idx => { st.pages = idx.map(i => st.pages[i]); },
  };
}

/** Executes the actions as one step. Any failure puts the document back exactly as it was. */
export async function runPdfActions(ctx: PdfCtx, actions: PdfAction[], onPage: (n: number, of: number) => void): Promise<{ result: ExecResult; undo?: () => Promise<void> }> {
  if (actions.every(a => a.action === 'print_pdf' || a.action === 'translate_pdf')) {
    const result = await executePdfActions(actions, createHost(ctx), onPage);
    return { result };
  }
  await ctx.ensureSrcBytes();
  const before = ctx.snapshot(), at = ctx.currentPage();
  let result: ExecResult;
  try {
    result = await executePdfActions(actions, createHost(ctx), onPage);
    if (!result.changed) return { result };
    ctx.gcSrcs();
    await ctx.reload();
    ctx.commitSnapshot(before);
    ctx.save();
  } catch (e) {
    await ctx.restoreSnapshot(before, false);
    throw e;
  }
  ctx.goToPage(Math.min(at, ctx.state.pages.length - 1));
  return { result, undo: async () => { await ctx.restoreSnapshot(before, true); ctx.goToPage(Math.min(at, ctx.state.pages.length - 1)); } };
}
