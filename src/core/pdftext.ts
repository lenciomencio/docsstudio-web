// Text of stored documents, page by page, for the 7.1 modules.
import { getData, getMeta } from '../store';

let lib: Promise<any> | null = null;
export async function pdfjsLib(): Promise<any> {
  return (lib ??= (async () => {
    const p = await import('pdfjs-dist/legacy/build/pdf.mjs');
    if (typeof window !== 'undefined' && !p.GlobalWorkerOptions.workerSrc) p.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
    return p;
  })());
}
export async function openPdf(bytes: Uint8Array): Promise<any> {
  const p = await pdfjsLib();
  const web = typeof window !== 'undefined';
  const base = web ? new URL(import.meta.env.BASE_URL + 'pdfjs/', location.href).href : '';
  return p.getDocument({ data: bytes.slice(), isEvalSupported: false, useSystemFonts: web, ...(web ? { cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/' } : { disableFontFace: true, verbosity: 0 }) }).promise;
}
export interface PageText { page: number; text: string }
export async function pdfPagesText(bytes: Uint8Array, max = 60, only?: number[]): Promise<PageText[]> {
  const doc = await openPdf(bytes);
  const out: PageText[] = [];
  try {
    for (const n of only ?? Array.from({ length: Math.min(doc.numPages, max) }, (_, i) => i + 1)) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      let s = '';
      for (const it of tc.items) s += it.str + (it.hasEOL ? '\n' : '');
      out.push({ page: n, text: s });
      page.cleanup();
    }
  } finally { await doc.loadingTask?.destroy?.(); }
  return out;
}
/** Reads a stored document without opening it. PDF pages come in the order the user sees. */
export async function loadDocPages(id: string, max = 60): Promise<PageText[]> {
  const meta = await getMeta(id);
  const d = await getData<any>(id);
  if (!meta || !d) return [];
  if (meta.type === 'docx') return [{ page: 1, text: String(d.html ?? '').replace(/<\/(p|h\d|li|tr|div)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') }];
  if (meta.type === 'xlsx') return (d.sheets ?? []).map((s: any, i: number) => ({ page: i + 1, text: Object.values(s.cells ?? {}).map((c: any) => String(c?.v ?? c ?? '')).join('\n') }));
  if (meta.type === 'pptx') return (d.slides ?? []).map((s: any, i: number) => ({ page: i + 1, text: (s.elements ?? []).map((e: any) => e.text ?? '').join('\n') }));
  const refs = (d.pages ?? []).slice(0, max) as { src: number; index: number }[];
  const out: PageText[] = [];
  for (const src of new Set(refs.map(r => r.src))) {
    const want = refs.map((r, i) => ({ r, i })).filter(x => x.r.src === src);
    const got = await pdfPagesText(d.srcs[src], max, want.map(x => x.r.index + 1));
    want.forEach((x, k) => out.push({ page: x.i + 1, text: got[k].text }));
  }
  out.sort((a, b) => a.page - b.page);
  if (out.every(p => p.text.trim().length < 12)) {
    // scanned document: use the text the app recognised when the document was open
    const { indexedPages } = await import('../utils/searchIndex');
    const idx = await indexedPages(id);
    if (idx) return Object.entries(idx).map(([p, t]) => ({ page: Number(p), text: t }));
  }
  return out;
}
export async function renderPdfPage(doc: any, n: number, scale: number): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(n);
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  await page.render({ canvas: c, canvasContext: x, viewport: vp }).promise;
  return c;
}
/** Text recognition of a scanned PDF, at most maxPages pages. */
export async function ocrPdfPages(bytes: Uint8Array, langs: string[], onProgress: (page: number, total: number) => void, maxPages = 8): Promise<PageText[]> {
  const { ocrCanvas } = await import('./ocr');
  const doc = await openPdf(bytes);
  const out: PageText[] = [];
  try {
    const n = Math.min(doc.numPages, maxPages);
    for (let i = 1; i <= n; i++) {
      onProgress(i, n);
      const w = await ocrCanvas(await renderPdfPage(doc, i, 2), langs);
      let text = '', lastY = -1;
      for (const o of w) { text += (lastY >= 0 && Math.abs(o.y0 - lastY) > (o.y1 - o.y0) ? '\n' : ' ') + o.text; lastY = o.y0; }
      out.push({ page: i, text: text.trim() });
    }
  } finally { await doc.loadingTask?.destroy?.(); }
  return out;
}
