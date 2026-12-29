import { tr as tr6 } from '../i18n6';
import { t as tr } from '../i18n';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { h, s, debounce, modal, ask, toast, pickFile, confirmBox, choose, readAsDataURL, loadImageScaled, registerReader, unregisterReader, closeAllOverlays } from '../ui';
import { bridge } from '../android';
import { topbar } from './common';
import { exportFile, safeName } from '../share';
import { attachAiControls } from '../ai/panel';
import { openInstantFormsModal } from '../core/forms';
import { openReadAloudBar } from '../core/tts';
import { visiblePageText, collectPaintedText, hiddenTextItems, currentPageSpeechReader } from '../core/pdfVisibleText';
import { openDeadlinesModal } from '../utils/deadlines';
import { openBehoerdenModal } from '../utils/behoerden';
import { t71 } from '../i18n71';
import { openPdfPreflightModal } from '../utils/convertCenter';
import { upsertInboxFromDoc } from '../utils/smartInbox';
import { extractZugferdFromPdf, openEInvoiceModal } from '../utils/einvoice';
import { openGiroCodeModal } from '../utils/girocode';
import { openPdfAutofillModal } from '../utils/pdfAutofill';
import { confirmShareWithPiiCheck } from '../utils/piiCheck';
import { indexDocument } from '../utils/searchIndex';
import { openVersionHistoryModal } from '../utils/versions';
import type { EditorApi } from '../main';
import { Annot, PageRef, rotateAnnots, listFields, FieldInfo, savePdf, arrowHead, NOTE_SIZE } from '../core/pdfops';
import { newId, kvGet, kvSet } from '../store';
import { getLang } from '../i18n';
import { autoOcrLangs, textQuality, hashBytes, ocrCacheKey, ocrCacheGet, ocrCacheSet, ocrCanvas, type OcrPage } from '../core/ocr';
import type { OcrWord } from '../core/pdftools';
import { speak, stopSpeaking, isSpeaking, onSpeakingChange, guessLang, canSpeak } from '../core/tts';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const asset = (p: string) => new URL(import.meta.env.BASE_URL + p, location.href).href;
export const docOpts = (data: Uint8Array | string) => typeof data === 'string'
  ? ({ url: data, disableAutoFetch: true, disableStream: false, rangeChunkSize: 65536, wasmUrl: asset('pdfjs/wasm/'), standardFontDataUrl: asset('pdfjs/standard_fonts/'), cMapUrl: asset('pdfjs/cmaps/'), cMapPacked: true, iccUrl: asset('pdfjs/iccs/') })
  : ({ data: data.slice(), wasmUrl: asset('pdfjs/wasm/'), standardFontDataUrl: asset('pdfjs/standard_fonts/'), cMapUrl: asset('pdfjs/cmaps/'), cMapPacked: true, iccUrl: asset('pdfjs/iccs/') });

export type PRef = PageRef & { key: string };
export interface State { srcs: Uint8Array[]; streamUrl?: string; streamSize?: number; pages: PRef[]; annots: Record<string, Annot[]>; flatten?: boolean }
type Tool = 'view' | 'text' | 'ink' | 'highlight' | 'shape' | 'note' | 'sign' | 'redact' | 'erase';
type ShapeKind = 'rect' | 'ellipse' | 'line' | 'arrow';
const SHAPE_ICON: Record<ShapeKind, string> = { rect: '▭', ellipse: '◯', line: '╱', arrow: '➚' };

const COLORS = ['#111827', '#1d4ed8', '#dc2626', '#059669'];
const HL_COLORS = ['#facc15', '#4ade80', '#f472b6', '#60a5fa'];

/** Same-length, case- and accent-insensitive form of a string, for search (š→s, Đ→d, É→e). */
export function fold(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === 'đ' || c === 'Đ') { out += 'd'; continue; }
    const d = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const l = (d || c).toLowerCase();
    out += l.length === 1 ? l : c.toLowerCase().length === 1 ? c.toLowerCase() : c;
  }
  return out;
}
export function findAll(hay: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  const H = fold(hay), N = fold(needle);
  for (let i = H.indexOf(N); i >= 0; i = H.indexOf(N, i + Math.max(1, N.length))) out.push(i);
  return out;
}

export interface PdfCtx {
  state: State; name: () => string; docs: () => pdfjs.PDFDocumentProxy[];
  currentPage: () => number; snap: () => void; save: () => void;
  reload: () => Promise<void>; relayout: () => Promise<void>;
  bakeAll: (withAnnots?: boolean) => Promise<Uint8Array>;
  replaceDoc: (bytes: Uint8Array, shift?: (key: string, i: number) => [number, number] | null) => Promise<void>;
  addSrc: (bytes: Uint8Array) => Promise<number>;
  gcSrcs: () => void;
  pageDims: (i: number) => Promise<{ dw: number; dh: number }>;
  renderToCanvas: (doc: pdfjs.PDFDocumentProxy, pageNo: number, scale: number, rotation?: number) => Promise<HTMLCanvasElement>;
  openCopyText: () => void; goToPage: (i: number) => void; pendingRedactions: () => number;
  loadDocs: () => Promise<void>; ensureSrcBytes: () => Promise<void>;
  /** Exact document state (page bytes shared, not copied) for one-tap undo of a larger change. */
  snapshot: () => Snap; commitSnapshot: (before: Snap) => void; restoreSnapshot: (sn: Snap, undoable: boolean) => Promise<void>;
}
export interface Snap { srcs: Uint8Array[]; pages: PRef[]; annots: string; flatten?: boolean }

export function mount(root: HTMLElement, state: State, api: EditorApi) {
  state.srcs = state.srcs.map(b => (b instanceof Uint8Array ? b : new Uint8Array(b as ArrayBuffer)));
  state.annots ??= {};
  let docs: pdfjs.PDFDocumentProxy[] = [];
  let tasks: pdfjs.PDFDocumentLoadingTask[] = [];
  let tool: Tool = 'view';
  let shapeKind: ShapeKind = 'rect';
  let color = COLORS[2], hlColor = HL_COLORS[0];
  let pendingSig: string | null = null;
  let selectedId: string | null = null;
  let disposed = false;
  let zoom: number | 'width' | 'page' = 'width';
  const save = debounce(() => api.persist(state), 400);

  // ---------- undo / redo (whole-document snapshots; page bytes are shared, not copied) ----------
  const undoStack: Snap[] = [], redoStack: Snap[] = [];
  const cur = (): Snap => ({ srcs: [...state.srcs], pages: state.pages.map(p => ({ ...p })), annots: JSON.stringify(state.annots), flatten: state.flatten });
  const pushUndo = (sn: Snap) => { undoStack.push(sn); if (undoStack.length > 60) undoStack.shift(); redoStack.length = 0; };
  const snap = () => pushUndo(cur());
  const cloneSnap = (sn: Snap): Snap => ({ ...sn, srcs: [...sn.srcs], pages: sn.pages.map(p => ({ ...p })) });
  async function restore(sn: Snap) {
    const srcChanged = sn.srcs.length !== state.srcs.length || sn.srcs.some((b, i) => b !== state.srcs[i]);
    const pagesChanged = JSON.stringify(sn.pages) !== JSON.stringify(state.pages);
    state.srcs = sn.srcs; state.pages = sn.pages; state.annots = JSON.parse(sn.annots); state.flatten = sn.flatten;
    selectedId = null;
    if (srcChanged) { await loadDocs(); await refreshFields(); }
    if (srcChanged || pagesChanged) await layout(); else views.forEach(drawAnnots);
    save(); updateRedactBanner();
  }
  async function undo() { const sn = undoStack.pop(); if (!sn) { toast(tr('nothingToUndo')); return; } redoStack.push(cur()); await restore(sn); }
  async function redo() { const sn = redoStack.pop(); if (!sn) { toast(tr('nothingToRedo')); return; } undoStack.push(cur()); await restore(sn); }

  const scroll = h('div', { class: 'pdf-scroll', 'data-testid': 'pdf-scroll' });
  const pagesWrap = h('div', { class: 'pdf-pages', 'data-testid': 'pdf-pages' });
  const banner = h('div', { class: 'banner', style: { display: 'none' } });
  const bottom = h('div', { class: 'bottombar' });
  const formBtn = h('button', { class: 'icon-btn', title: tr('form'), 'aria-label': tr('fillForm'), 'data-testid': 'form-btn', style: { display: 'none' }, onclick: () => openForm() }, '📝');
  const pagesBtn = h('button', { class: 'icon-btn', title: tr('pages'), 'aria-label': tr('pages'), 'data-testid': 'pages-btn', onclick: () => openPages() }, '🗂');
  const toolsBtn = h('button', { class: 'icon-btn', title: tr('pdfTools'), 'aria-label': tr('pdfTools'), 'data-testid': 'tools-btn', onclick: () => openTools() }, '🧰');
  const exportBtn = h('button', { class: 'btn primary', 'data-testid': 'export', style: { minHeight: '38px', padding: '0 12px' }, onclick: () => doExport() }, tr('saveExport'));

  // view bar: search, zoom, page jump, reading mode, outline, comments, copy
  const pageInput = h('input', { class: 'page-input', type: 'number', min: 1, inputmode: 'numeric', 'aria-label': tr('goToPage'), 'data-testid': 'page-input' }) as HTMLInputElement;
  const pageTotal = h('span', { class: 'muted', 'data-testid': 'page-total' }, '/ 0');
  pageInput.addEventListener('change', () => { const n = Math.round(+pageInput.value); if (n >= 1 && n <= state.pages.length) goToPage(n - 1); });
  pageInput.addEventListener('keydown', e => { if (e.key === 'Enter') pageInput.blur(); });
  const zoomLabel = h('button', { class: 'vb-btn', 'data-testid': 'zoom-label', title: tr('fitWidth'), onclick: () => setZoom(zoom === 'width' ? 'page' : 'width') }, '');
  const vb = (icon: string, label: string, testid: string, fn: () => void) => h('button', { class: 'vb-btn', title: label, 'aria-label': label, 'data-testid': testid, onclick: fn }, icon);
  const readBtn = h('button', { class: 'vb-btn', title: tr('readAloud'), 'aria-label': tr('readAloud'), 'data-testid': 'read-aloud-btn', onclick: () => toggleReadAloud() }, '🔊');
  const viewbar = h('div', { class: 'viewbar', role: 'toolbar' },
    vb('🔍', tr('search'), 'search-btn', () => openSearch()),
    vb('−', tr('zoomOut'), 'zoom-out', () => setZoom(Math.max(0.5, zoomNum() / 1.25))),
    zoomLabel,
    vb('+', tr('zoomIn'), 'zoom-in', () => setZoom(Math.min(4, zoomNum() * 1.25))),
    vb('↔', tr('fitWidth'), 'fit-width', () => setZoom('width')),
    vb('▯', tr('fitPage'), 'fit-page', () => setZoom('page')),
    h('span', { class: 'page-jump' }, pageInput, pageTotal),
    vb('🌙', tr('readingMode'), 'dark-btn', () => toggleDark()),
    vb('📑', tr('bookmarks'), 'outline-btn', () => openOutline()),
    vb('💬', tr('comments'), 'comments-btn', () => openComments()),
    vb('📋', tr('copyText'), 'copy-text-btn', () => openCopyText()),
    vb('📖', tr('reflowMode'), 'reflow-btn', () => openReader()),
    readBtn,
    h('button', { class: 'vb-btn vb-text', title: tr('copyPageNow'), 'aria-label': tr('copyPageNow'), 'data-testid': 'copy-page-now', onclick: () => copyCurrentPage() }, '📄 ', tr('copyPageNow')),
    h('button', { class: 'vb-btn vb-text', title: tr('shareText'), 'aria-label': tr('shareText'), 'data-testid': 'share-text-btn', onclick: () => shareTextDialog() }, '📤 ', tr('shareText')),
    h('button', { class: 'vb-btn vb-text', title: 'Brzo popunjavanje obrazaca (Instant Forms + AcroForm)', 'aria-label': 'Obrasci', 'data-testid': 'instant-forms-btn', onclick: () => openInstantFormsModal({
      onStampText: (txt, sz) => placeQuickText(txt, sz),
      onOpenSignature: () => openSignature(),
      onAutoFillPdfForm: state.srcs?.[0] ? async () => {
        await openPdfAutofillModal(state.srcs[0], async (newBytes) => { await replaceDoc(newBytes); });
      } : undefined,
    }) }, tr6('forms')),
    h('button', { class: 'vb-btn vb-text', title: 'Rokovi iz pisma → Kalendar (.ics)', 'data-testid': 'pdf-deadlines-btn', onclick: async () => {
      const txt = await pageText(currentPage());
      openDeadlinesModal(api.meta.name, txt);
    } }, tr6('deadlines')),
    h('button', { class: 'vb-btn vb-text', title: 'Behörden-Assistent 2.0 (njemačke institucije)', 'data-testid': 'pdf-behoerden-btn', onclick: async () => {
      const txt = await pageText(currentPage());
      if (!api.meta.id.startsWith('stream-')) upsertInboxFromDoc(api.meta.id, api.meta.name, txt);
      await openBehoerdenModal({ docId: api.meta.id, docName: api.meta.name, text: txt });
    } }, tr6('behBtn')),
    !api.meta.id.startsWith('stream-') ? h('button', { class: 'vb-btn vb-text', title: t71('wfTitle'), 'data-testid': 'pdf-workflow-btn', onclick: async () => {
      save.flush();
      const { openWorkflowModal } = await import('../utils/casesUi');
      await openWorkflowModal({
        docId: api.meta.id, docName: api.meta.name,
        getText: async () => { await docsReady(); const p: string[] = []; for (let i = 0; i < Math.min(state.pages.length, 15); i++) p.push(await pageText(i)); return p.join('\n\n'); },
        ocr: async onP => {
          const [{ ocrPdfPages }, { autoOcrLangs }] = await Promise.all([import('../core/pdftext'), import('../core/ocr')]);
          await ensureSrcBytes();
          const out: string[] = [];
          for (const s of state.srcs) out.push(...(await ocrPdfPages(s, autoOcrLangs(getLang()), onP)).map(p => p.text));
          return out.join('\n\n');
        },
        onRename: async n => { await api.rename(n); const ti = root.querySelector<HTMLInputElement>('.title-input'); if (ti) ti.value = n; },
      });
    } }, '🧭 ' + t71('wfTitle')) : null,
    h('button', { class: 'vb-btn vb-text', title: t71('hubBescheid'), 'data-testid': 'pdf-bescheid-btn', onclick: async () => {
      await docsReady();
      const p: string[] = []; for (let i = 0; i < Math.min(state.pages.length, 15); i++) p.push(await pageText(i));
      const { openBescheidModal } = await import('../utils/proUi');
      await openBescheidModal({ text: p.join('\n\n'), docName: api.meta.name, docId: api.meta.id });
    } }, '⚖️ ' + t71('hubBescheid')),
    h('button', { class: 'vb-btn vb-text', title: t71('trTitle'), 'data-testid': 'pdf-translate-btn', onclick: async () => {
      const { openPdfTranslateModal } = await import('../utils/translateUi');
      openPdfTranslateModal({ name: api.meta.name, getBytes: async () => { await docsReady(); return bakeAll(); }, currentPage: currentPage() + 1, pageCount: state.pages.length });
    } }, '🌐 ' + t71('apTr') + ' PDF'),
    h('button', { class: 'vb-btn vb-text', title: 'Kontrola kvaliteta PDF-a (Preflight)', 'data-testid': 'pdf-preflight-btn', onclick: async () => {
      const bytes = state.srcs?.[0] || await bakeAll();
      const txts: string[] = [];
      for (let i = 0; i < Math.min(state.pages.length, 5); i++) txts.push(await pageText(i));
      await openPdfPreflightModal(bytes, api.meta.name, txts);
    } }, tr6('control')),
    h('button', { class: 'vb-btn vb-text', title: 'GiroCode SEPA QR (kreiraj ili skeniraj)', 'data-testid': 'pdf-girocode-btn', onclick: () => openGiroCodeModal() }, tr6('girocode')),
    !api.meta.id.startsWith('stream-') ? h('button', { class: 'vb-btn vb-text', title: 'Historija verzija', 'data-testid': 'pdf-versions-btn', onclick: () => openVersionHistoryModal(api.meta.id, async (v) => {
      const prev = v.data as any;
      if (prev?.srcs && prev?.pages) {
        state.srcs = prev.srcs; state.pages = prev.pages; state.annots = prev.annots || {};
        await loadDocs(); await layout(); save();
      }
    }) }, tr6('versions')) : null,
  );
  const searchBar = h('div', { class: 'searchbar', style: { display: 'none' }, 'data-testid': 'search-bar' });
  const selBar = h('div', { class: 'sel-bar', 'data-testid': 'sel-bar', style: { display: 'none' } });
  const annotBar = h('div', { class: 'sel-bar annot-bar', 'data-testid': 'annot-bar', style: { display: 'none' } });
  const aiCtrl = attachAiControls(root, {
    title: () => api.meta.name,
    getSelectedOrCurrentText: async () => {
      const sel = window.getSelection()?.toString().trim();
      if (sel) return sel;
      return await pageText(currentPage());
    },
    getDocumentText: async () => {
      const parts: string[] = [];
      let total = 0;
      const cur = currentPage();
      const order: number[] = [];
      for (let i = cur; i < state.pages.length && order.length < 15; i++) order.push(i);
      for (let i = 0; i < cur && order.length < 15; i++) order.push(i);
      for (const idx of order) {
        const txt = (await pageText(idx)).trim();
        if (!txt) continue;
        parts.push('[Strana ' + (idx + 1) + ']\n' + txt);
        total += txt.length;
        if (total >= 18_000) break;
      }
      return parts.join('\n\n');
    },
    getDocumentFile: async () => ({
      filename: safeName(api.meta.name, 'pdf'),
      mime: 'application/pdf',
      bytes: await bakeAll(),
    }),
    exec: {
      pageCount: () => state.pages.length,
      currentPage: () => currentPage() + 1,
      pageForAi: async () => { await docsReady(); return (await import('./pdfExec')).pageForAi(ctx); },
      run: async (actions, onPage) => { await docsReady(); deselect(); return (await import('./pdfExec')).runPdfActions(ctx, actions, onPage); },
      print: () => doPrint(),
      translatePdf: async (opts) => {
        await docsReady();
        const { openPdfTranslateModal } = await import('../utils/translateUi');
        const total = state.pages.length;
        const cur = currentPage() + 1;
        openPdfTranslateModal({
          name: api.meta.name,
          getBytes: async () => { await docsReady(); return bakeAll(); },
          initialLang: opts.lang,
          initialMode: opts.mode,
          initialPages: opts.pages,
          currentPage: cur,
          pageCount: total,
          autoStart: total <= 25 || !!opts.pages,
        });
      },
    },
  });
  const printBtn = h('button', { class: 'icon-btn', title: tr('print'), 'aria-label': tr('print'), 'data-testid': 'pdf-print-btn', onclick: () => void doPrint() }, '🖨️');
  root.append(topbar(api, [...aiCtrl.buttons, formBtn, pagesBtn, toolsBtn, printBtn, exportBtn]), viewbar, searchBar, banner, scroll, bottom);
  document.body.append(selBar, annotBar);

  interface PageView { ref: PRef; el: HTMLElement; canvas: HTMLCanvasElement; svg: SVGSVGElement; text: HTMLElement; hl: HTMLElement; links: HTMLElement; dw: number; dh: number; rendered: number; textRendered: number; done?: Promise<void>; task?: pdfjs.RenderTask; textTask?: pdfjs.TextLayer }
  let views: PageView[] = [];
  const io = new IntersectionObserver(entries => { for (const en of entries) if (en.isIntersecting) { const v = views.find(x => x.el === en.target); if (v) renderPage(v); } }, { root: scroll, rootMargin: '800px 0px' });

  async function loadDocs() {
    for (const t of tasks) t.destroy();
    if (state.streamUrl && state.srcs.length === 0) {
      tasks = [pdfjs.getDocument(docOpts(state.streamUrl))];
    } else {
      tasks = state.srcs.map(b => pdfjs.getDocument(docOpts(b)));
    }
    docs = await Promise.all(tasks.map(t => t.promise));
    if (state.pages.length === 0 && docs[0]) {
      state.pages = Array.from({ length: docs[0].numPages }, (_, i) => ({ src: 0, index: i, rot: 0, key: newId() }));
    }
    textCache.clear();
  }
  async function ensureSrcBytes(): Promise<void> {
    if (state.srcs.length > 0 || !state.streamUrl) return;
    const r = await fetch(state.streamUrl);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    state.srcs = [new Uint8Array(await r.arrayBuffer())];
  }
  const zoomNum = () => {
    if (typeof zoom === 'number') return zoom;
    const v = views[0]; if (!v) return 1;
    return v.el.clientWidth / Math.min(scroll.clientWidth - 16, 900);
  };
  function pageWidth(dw: number, dh: number) {
    const avail = Math.max(200, scroll.clientWidth - 16);
    if (zoom === 'width') return Math.min(avail, 900);
    if (zoom === 'page') return Math.min(avail, Math.max(120, (scroll.clientHeight - 28) * dw / dh));
    return Math.min(avail, 900) * zoom;
  }
  async function setZoom(z: number | 'width' | 'page') {
    const i = currentPage();
    zoom = typeof z === 'number' && Math.abs(z - 1) < 0.02 ? 'width' : z;
    await layout();
    goToPage(i);
  }
  function updateZoomLabel() { zoomLabel.textContent = zoom === 'width' ? '↔ ' + Math.round(zoomNum() * 100) + '%' : zoom === 'page' ? '▯ ' + Math.round(zoomNum() * 100) + '%' : Math.round(zoomNum() * 100) + '%'; }

  const renderedOrder: PageView[] = [];
  const MAX_RENDERED_CANVASES = 12;

  async function layout() {
    io.disconnect();
    views = [];
    renderedOrder.length = 0;
    const els: HTMLElement[] = [];
    const lazySize = !!state.streamUrl || state.pages.length > 20;
    let defaultDw = 595, defaultDh = 842;
    if (lazySize && state.pages.length > 0) {
      try {
        const ref0 = state.pages[0];
        const p0 = await docs[ref0.src].getPage(ref0.index + 1);
        const vp0 = p0.getViewport({ scale: 1, rotation: (p0.rotate + ref0.rot) % 360 });
        defaultDw = vp0.width; defaultDh = vp0.height;
      } catch { /* fallback to A4 */ }
    }
    for (let i = 0; i < state.pages.length; i++) {
      const ref = state.pages[i];
      let dw = defaultDw, dh = defaultDh;
      if (!lazySize) {
        const page = await docs[ref.src].getPage(ref.index + 1);
        const vp = page.getViewport({ scale: 1, rotation: (page.rotate + ref.rot) % 360 });
        dw = vp.width; dh = vp.height;
      }
      const width = pageWidth(dw, dh);
      const el = h('div', { class: 'pdf-page', 'data-page': i, style: { width: width + 'px', height: (width * dh / dw) + 'px' } });
      const canvas = h('canvas');
      const svg = s('svg', { class: 'overlay', viewBox: '0 0 ' + dw + ' ' + dh, preserveAspectRatio: 'none' });
      const hl = h('div', { class: 'hl-layer' });
      // transparent, selectable text over the rendered page (pdf.js text layer)
      const text = h('div', { class: 'textLayer', 'data-testid': 'text-layer' });
      const links = h('div', { class: 'link-layer' });
      el.append(canvas, hl, text, links, svg, h('span', { class: 'pnum' }, (i + 1) + ' / ' + state.pages.length));
      const v: PageView = { ref, el, canvas, svg, text, hl, links, dw, dh, rendered: 0, textRendered: 0 };
      views.push(v); els.push(el);
      bindOverlay(v);
      drawAnnots(v);
    }
    pagesWrap.replaceChildren(...els);
    if (pagesWrap.parentElement !== scroll) scroll.replaceChildren(pagesWrap);
    views.forEach(v => io.observe(v.el));
    pageInput.max = String(state.pages.length);
    pageTotal.textContent = '/ ' + state.pages.length;
    updateZoomLabel(); onScroll();
  }

  function renderPage(v: PageView): Promise<void> {
    const cssW = v.el.clientWidth;
    if (disposed || !cssW) return Promise.resolve();
    if (v.rendered === cssW && v.done) return v.done;
    v.rendered = cssW;
    v.done = (async () => {
      const page = await docs[v.ref.src].getPage(v.ref.index + 1);
      const vp1 = page.getViewport({ scale: 1, rotation: (page.rotate + v.ref.rot) % 360 });
      if (Math.abs(vp1.width - v.dw) > 1 || Math.abs(vp1.height - v.dh) > 1) {
        v.dw = vp1.width; v.dh = vp1.height;
        const w = pageWidth(v.dw, v.dh);
        v.el.style.width = w + 'px';
        v.el.style.height = (w * v.dh / v.dw) + 'px';
        v.svg.setAttribute('viewBox', '0 0 ' + v.dw + ' ' + v.dh);
      }
      const actualW = v.el.clientWidth || cssW;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      let scale = (actualW / v.dw) * dpr;
      const maxPx = 5_000_000;
      if (v.dw * v.dh * scale * scale > maxPx) scale = Math.sqrt(maxPx / (v.dw * v.dh));
      const vp = page.getViewport({ scale, rotation: (page.rotate + v.ref.rot) % 360 });
      v.canvas.width = Math.floor(vp.width); v.canvas.height = Math.floor(vp.height);
      v.task?.cancel();
      v.task = page.render({ canvas: v.canvas, canvasContext: v.canvas.getContext('2d')!, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE } as any);
      try { await v.task.promise; } catch { /* cancelled */ }
      await renderText(v).catch(e => console.error(e));
      renderLinks(v).catch(e => console.warn(e));
      if (state.streamUrl || state.pages.length > 20) {
        const idx = renderedOrder.indexOf(v);
        if (idx >= 0) renderedOrder.splice(idx, 1);
        renderedOrder.push(v);
        while (renderedOrder.length > MAX_RENDERED_CANVASES) {
          const old = renderedOrder.shift()!;
          if (old !== v) {
            old.task?.cancel();
            old.canvas.width = 0; old.canvas.height = 0;
            old.rendered = 0; old.done = undefined;
          }
        }
      }
    })();
    return v.done;
  }

  /**
   * Some PDF generators (including DocsStudio's own Arabic export) put control characters such as U+0005
   * into the text; they are invisible but would be copied along with the text, so drop them.
   */
  function cleanTextLayer(container: HTMLElement) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const n of nodes) { const c = cleanText(n.data); if (c !== n.data) n.data = c; }
  }
  const cleanText = (t: string) => t.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  /** Builds the selectable text layer for a page at its current CSS size. */
  async function renderText(v: PageView) {
    const cssW = v.el.clientWidth;
    if (!cssW || v.textRendered === cssW || disposed) return;
    v.textRendered = cssW;
    const page = await docs[v.ref.src].getPage(v.ref.index + 1);
    const vp = page.getViewport({ scale: cssW / v.dw, rotation: (page.rotate + v.ref.rot) % 360 });
    v.textTask?.cancel();
    v.text.replaceChildren();
    v.text.style.setProperty('--total-scale-factor', String(vp.scale));
    v.text.style.setProperty('--scale-round-x', '1px');
    v.text.style.setProperty('--scale-round-y', '1px');
    const layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent({ includeMarkedContent: true }), container: v.text, viewport: vp });
    v.textTask = layer;
    pdfjs.setLayerDimensions(v.text as HTMLDivElement, vp);
    try { await layer.render(); } catch { /* cancelled */ }
    if (v.textTask !== layer) return;
    cleanTextLayer(v.text);
    // pdf.js uses this marker so a selection that is dragged past the end of the text keeps going
    const end = h('div', { class: 'endOfContent' });
    v.text.appendChild(end);
    if (!v.text.dataset.bound) {
      v.text.dataset.bound = '1';
      v.text.addEventListener('pointerdown', () => v.text.classList.add('selecting'));
    }
    if (sQuery) highlightPage(v);
    checkAutoOcr(v).catch(e => console.error(e));
  }
  // ---------- automatic OCR for scanned pages / pages whose text cannot be decoded ----------
  // Pages without usable text get recognised on the device (tesseract.js) and the words are placed
  // as transparent selectable spans, so long-press > Copy works without pressing anything.
  const ocrResults = new Map<string, OcrPage>();   // page key -> words
  const ocrChecked = new Set<string>();
  const ocrQueue: PageView[] = [];
  let ocrRunning = false;
  const ocrChip = h('div', { class: 'ocr-chip', 'data-testid': 'ocr-progress', style: { display: 'none' } });
  root.append(ocrChip);
  const srcHash = new Map<number, Promise<string>>();
  const hashOf = (src: number) => { let p = srcHash.get(src); if (!p) { const b = state.srcs[src] || new TextEncoder().encode(state.streamUrl || String(src)); p = hashBytes(b); srcHash.set(src, p); } return p; };
  // keyed by page and rotation: a rotated page is recognised again in its new orientation
  const ocrKeyOfRef = (ref: { key: string; rot: number }) => ref.key + ':' + ref.rot;
  const ocrKeyOf = (v: PageView) => ocrKeyOfRef(v.ref);

  /** Groups OCR words into lines (reading order) and returns plain text. */
  function ocrPlainText(words: OcrWord[]): string {
    const ws = [...words].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);
    const lines: OcrWord[][] = [];
    for (const w of ws) {
      const cy = (w.y0 + w.y1) / 2;
      const line = lines.find(l => { const r = l[0]; const hgt = Math.max(4, r.y1 - r.y0); return Math.abs((r.y0 + r.y1) / 2 - cy) < hgt * 0.6; });
      if (line) line.push(w); else lines.push([w]);
    }
    return lines.map(l => l.sort((a, b) => a.x0 - b.x0).map(w => w.text.trim()).filter(Boolean).join(' ')).join('\n');
  }

  function ocrLines(words: OcrWord[]): OcrWord[][] {
    const ws = [...words].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);
    const lines: OcrWord[][] = [];
    for (const w of ws) {
      const cy = (w.y0 + w.y1) / 2;
      const line = lines.find(l => { const r = l[0]; const hgt = Math.max(4, r.y1 - r.y0); return Math.abs((r.y0 + r.y1) / 2 - cy) < hgt * 0.6; });
      if (line) line.push(w); else lines.push([w]);
    }
    return lines.map(l => l.sort((a, b) => a.x0 - b.x0));
  }
  /** Text exactly as the OCR layer DOM holds it (for search hit positions). */
  const ocrLayerText = (words: OcrWord[]) => ocrLines(words).map(l => l.map(w => w.text.trim()).join(' ')).join('');

  /** Puts OCR words into the page's text layer as transparent, selectable spans. */
  function paintOcr(v: PageView) {
    const res = ocrResults.get(ocrKeyOf(v));
    if (!res || !v.el.clientWidth) return;
    const cssW = v.el.clientWidth, cssH = v.el.clientHeight;
    v.text.replaceChildren();
    v.text.classList.add('ocr-text');
    const ws = [...res.words].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);
    const lines: OcrWord[][] = [];
    for (const w of ws) {
      const cy = (w.y0 + w.y1) / 2;
      const line = lines.find(l => { const r = l[0]; const hgt = Math.max(4, r.y1 - r.y0); return Math.abs((r.y0 + r.y1) / 2 - cy) < hgt * 0.6; });
      if (line) line.push(w); else lines.push([w]);
    }
    lines.forEach((line, li) => {
      if (li) v.text.appendChild(h('br'));
      line.sort((a, b) => a.x0 - b.x0).forEach((w, wi) => {
        const fh = Math.max(1, (w.y1 - w.y0) / res.h * cssH);
        const span = h('span', { class: 'ocr-word' }, w.text.trim());
        span.style.left = (w.x0 / res.w * cssW) + 'px';
        span.style.top = (w.y0 / res.h * cssH) + 'px';
        span.style.fontSize = fh + 'px';
        span.style.lineHeight = fh + 'px';
        v.text.appendChild(span);
        // stretch the word to the recognised width so selection covers it exactly
        const want = (w.x1 - w.x0) / res.w * cssW;
        const got = span.getBoundingClientRect().width;
        if (got > 0 && want > 0) span.style.transform = 'scaleX(' + (want / got) + ')';
        if (wi < line.length - 1) v.text.appendChild(document.createTextNode(' '));
      });
    });
    v.text.dataset.ocr = '1';
    v.text.appendChild(h('div', { class: 'endOfContent' }));
  }

  async function checkAutoOcr(v: PageView) {
    const key = ocrKeyOf(v);
    if (ocrResults.has(key)) { paintOcr(v); return; }
    if (ocrChecked.has(key) || disposed) return;
    ocrChecked.add(key);
    const page = await docs[v.ref.src].getPage(v.ref.index + 1);
    const tc = await page.getTextContent();
    const text = (tc.items as any[]).map(it => typeof it.str === 'string' ? it.str : '').join(' ');
    const q = textQuality(text);
    if (q === 'ok') return;
    // a page with no text and no image (blank page) does not need OCR
    if (q === 'none') {
      const ops = await page.getOperatorList();
      const imgOps = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject, (pdfjs.OPS as any).paintImageXObjectRepeat, (pdfjs.OPS as any).paintInlineImageXObjectGroup].filter(x => x != null));
      const hasImage = ops.fnArray.some((f: number) => imgOps.has(f));
      const hasPaths = ops.fnArray.filter((f: number) => f === pdfjs.OPS.constructPath || f === (pdfjs.OPS as any).fill || f === (pdfjs.OPS as any).stroke).length > 40;
      if (!hasImage && !hasPaths) return;
    }
    const langs = autoOcrLangs(getLang());
    const ck = ocrCacheKey(await hashOf(v.ref.src), v.ref.index, v.ref.rot, langs);
    const cached = await ocrCacheGet(ck);
    if (cached) { ocrResults.set(key, cached); textCache.delete(v.ref.src + ':' + v.ref.index); const cur = views.find(x => ocrKeyOf(x) === key); if (cur) paintOcr(cur); return; }
    ocrQueue.push(v);
    runOcrQueue(langs);
  }

  async function runOcrQueue(langs: string[]) {
    if (ocrRunning) return;
    ocrRunning = true;
    let failed = false;
    try {
      while (ocrQueue.length && !disposed) {
        // prefer the page on screen
        const cur = currentPage();
        ocrQueue.sort((a, b) => Math.abs(views.indexOf(a) - cur) - Math.abs(views.indexOf(b) - cur));
        const v = ocrQueue.shift()!;
        const key = ocrKeyOf(v);
        if (ocrResults.has(key)) continue;
        const total = ocrQueue.length + 1;
        ocrChip.style.display = '';
        ocrChip.textContent = tr('ocrAuto', { n: views.indexOf(v) + 1 }) + (total > 1 ? ' (' + total + ')' : '');
        try {
          const ref = v.ref;
          const { dw, dh } = await pageDims(views.indexOf(v) >= 0 ? views.indexOf(v) : 0);
          const scale = Math.min(3, 2200 / Math.max(dw, dh));
          const c = await renderToCanvas(docs[ref.src], ref.index + 1, Math.max(scale, 1.5), ref.rot);
          const words = await ocrCanvas(c, langs, (p, st) => { if (/recognizing/.test(st)) ocrChip.textContent = tr('ocrAuto', { n: views.indexOf(v) + 1 }) + ' ' + Math.round(p * 100) + '%'; });
          const res: OcrPage = { words, w: c.width, h: c.height, langs: langs.join('+') };
          c.width = c.height = 0;
          ocrResults.set(key, res);
          textCache.delete(ref.src + ':' + ref.index);
          ocrCacheSet(ocrCacheKey(await hashOf(ref.src), ref.index, ref.rot, langs), res);
          const now = views.find(x => ocrKeyOf(x) === key); if (now) paintOcr(now);
        } catch (e) { console.error(e); failed = true; ocrChecked.delete(key); }
      }
    } finally {
      ocrRunning = false;
      ocrChip.style.display = 'none';
      if (failed && !disposed) toast(tr('ocrAutoFailed'), 5000);
    }
  }

  const endSelecting = () => { for (const v of views) { v.text.classList.remove('selecting'); const e = v.text.querySelector<HTMLElement>('.endOfContent'); if (e) { e.style.width = ''; e.style.height = ''; } } };
  document.addEventListener('pointerup', endSelecting);
  document.addEventListener('pointercancel', endSelecting);

  // ---------- links ----------
  async function renderLinks(v: PageView) {
    const page = await docs[v.ref.src].getPage(v.ref.index + 1);
    const cssW = v.el.clientWidth;
    const vp = page.getViewport({ scale: cssW / v.dw, rotation: (page.rotate + v.ref.rot) % 360 });
    const anns = await page.getAnnotations({ intent: 'display' });
    const nodes: HTMLElement[] = [];
    for (const a of anns as any[]) {
      if (a.subtype !== 'Link' || !a.rect || (!a.url && !a.dest && !a.unsafeUrl)) continue;
      const [x1, y1, x2, y2] = (vp as any).convertToViewportRectangle(a.rect) as number[];
      const url: string | undefined = a.url || a.unsafeUrl;
      const el = h('a', { class: 'pdf-link', href: url && /^(https?:|mailto:|tel:)/i.test(url) ? url : '#', title: url || tr('goToPage'), 'data-testid': 'pdf-link',
        style: { left: Math.min(x1, x2) + 'px', top: Math.min(y1, y2) + 'px', width: Math.abs(x2 - x1) + 'px', height: Math.abs(y2 - y1) + 'px' },
        onclick: async (e: Event) => {
          e.preventDefault();
          if (url) { await openExternal(url); return; }
          await goDest(v.ref.src, a.dest);
        } });
      nodes.push(el);
    }
    v.links.replaceChildren(...nodes);
  }
  async function openExternal(url: string) {
    if (!/^(https?:|mailto:|tel:)/i.test(url)) { toast(tr('linkBlocked')); return; }
    if (!(await confirmBox(tr('openLink'), url, tr('open')))) return;
    const br = (window as any).DocsAndroid;
    if (br?.openUrl) br.openUrl(url); else window.open(url, '_blank', 'noopener');
  }
  async function goDest(src: number, dest: any) {
    try {
      if (typeof dest === 'string') dest = await docs[src].getDestination(dest);
      if (!Array.isArray(dest)) return;
      const r = dest[0];
      const idx = typeof r === 'number' ? r : await docs[src].getPageIndex(r);
      const pi = state.pages.findIndex(p => p.src === src && p.index === idx);
      if (pi >= 0) goToPage(pi); else toast(tr('pageRemoved'));
    } catch (e) { console.warn(e); }
  }

  // ---------- navigation ----------
  function currentPage(): number {
    const top = scroll.getBoundingClientRect().top + 40;
    const i = views.findIndex(v => v.el.getBoundingClientRect().bottom > top);
    return Math.max(0, i);
  }
  function goToPage(i: number, y = 0) {
    const v = views[i]; if (!v) return;
    scroll.scrollTop += v.el.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8 + y;
    pageInput.value = String(i + 1);
  }
  const onScroll = debounce(() => { if (document.activeElement !== pageInput && views.length) pageInput.value = String(currentPage() + 1); }, 80);
  scroll.addEventListener('scroll', () => onScroll());

  // ---------- reading (dark) mode ----------
  async function toggleDark(on?: boolean) {
    const v = on ?? !root.classList.contains('pdf-dark');
    root.classList.toggle('pdf-dark', v);
    if (on === undefined) { await kvSet('pdfDark', v); toast(v ? tr('readingModeOn') : tr('readingModeOff')); }
  }
  kvGet<boolean>('pdfDark').then(v => { if (v) toggleDark(true); });

  // ---------- search ----------
  let sQuery = '', sMatches: { page: number; n: number }[] = [], sCur = -1;
  const textCache = new Map<string, string>();
  async function pageRawText(i: number): Promise<string> {
    const ref = state.pages[i];
    const k = ref.src + ':' + ref.index;
    let t = textCache.get(k);
    if (t === undefined) {
      const tc = await (await docs[ref.src].getPage(ref.index + 1)).getTextContent();
      t = (tc.items as any[]).map(it => typeof it.str === 'string' ? cleanText(it.str) : '').join('');
      const ocr = ocrResults.get(ocrKeyOfRef(ref));
      // scanned pages: search the recognised words (same order as the OCR text layer)
      if (ocr && textQuality(t) !== 'ok') t = ocrLayerText(ocr.words);
      textCache.set(k, t);
    }
    return t;
  }
  function openSearch() {
    if (searchBar.style.display !== 'none') { (searchBar.querySelector('input') as HTMLInputElement)?.focus(); return; }
    const input = h('input', { class: 'input', type: 'search', placeholder: tr('searchPlaceholder'), 'data-testid': 'search-input', enterkeyhint: 'search', dir: 'auto' }) as HTMLInputElement;
    const count = h('span', { class: 'muted search-count', 'data-testid': 'search-count' }, '');
    const run = debounce(async () => {
      sQuery = input.value.trim();
      sMatches = []; sCur = -1;
      if (!sQuery) { count.textContent = ''; views.forEach(v => v.hl.replaceChildren()); return; }
      const q = sQuery;
      for (let i = 0; i < state.pages.length; i++) {
        const n = findAll(await pageRawText(i), q).length;
        if (q !== sQuery) return;
        for (let k = 0; k < n; k++) sMatches.push({ page: i, n: k });
      }
      count.textContent = sMatches.length ? '' : tr('noMatches');
      views.forEach(v => v.hl.replaceChildren());
      if (sMatches.length) { const from = currentPage(); const first = sMatches.findIndex(m => m.page >= from); await goMatch(first >= 0 ? first : 0); }
    }, 250);
    input.addEventListener('input', () => run());
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); run.flush(); if (sMatches.length) goMatch((sCur + (e.shiftKey ? -1 : 1) + sMatches.length) % sMatches.length); } if (e.key === 'Escape') close(); });
    const close = () => { sQuery = ''; sMatches = []; searchBar.style.display = 'none'; views.forEach(v => v.hl.replaceChildren()); };
    searchBar.replaceChildren(input, count,
      h('button', { class: 'vb-btn', 'aria-label': tr('prevMatch'), 'data-testid': 'search-prev', onclick: () => sMatches.length && goMatch((sCur - 1 + sMatches.length) % sMatches.length) }, '‹'),
      h('button', { class: 'vb-btn', 'aria-label': tr('nextMatch'), 'data-testid': 'search-next', onclick: () => sMatches.length && goMatch((sCur + 1) % sMatches.length) }, '›'),
      h('button', { class: 'vb-btn', 'aria-label': tr('close'), 'data-testid': 'search-close', onclick: close }, '✕'));
    searchBar.style.display = '';
    setTimeout(() => input.focus(), 30);
    (searchBar as any)._count = count;
  }
  async function goMatch(k: number) {
    sCur = k;
    const m = sMatches[k];
    const count = (searchBar as any)._count as HTMLElement;
    if (count) count.textContent = (k + 1) + ' / ' + sMatches.length;
    goToPage(m.page);
    const v = views[m.page];
    await renderPage(v);
    highlightPage(v);
    const curEl = v.hl.querySelector('.cur');
    if (curEl) { const r = curEl.getBoundingClientRect(), sr = scroll.getBoundingClientRect(); if (r.top < sr.top + 20 || r.bottom > sr.bottom - 20) scroll.scrollTop += r.top - sr.top - sr.height / 3; }
  }
  function highlightPage(v: PageView) {
    v.hl.replaceChildren();
    if (!sQuery) return;
    const pi = views.indexOf(v);
    const walker = document.createTreeWalker(v.text, NodeFilter.SHOW_TEXT);
    const nodes: { n: Text; start: number }[] = [];
    let full = '';
    while (walker.nextNode()) { const n = walker.currentNode as Text; nodes.push({ n, start: full.length }); full += n.data; }
    const hits = findAll(full, sQuery);
    const base = v.el.getBoundingClientRect();
    const locate = (off: number): [Text, number] => { let j = nodes.length - 1; while (j > 0 && nodes[j].start > off) j--; return [nodes[j].n, off - nodes[j].start]; };
    hits.forEach((at, idx) => {
      const isCur = sCur >= 0 && sMatches[sCur]?.page === pi && sMatches[sCur]?.n === idx;
      const range = document.createRange();
      const [sn, so] = locate(at), [en, eo] = locate(at + sQuery.length - 1);
      try { range.setStart(sn, so); range.setEnd(en, eo + 1); } catch { return; }
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 0.5) continue;
        v.hl.appendChild(h('div', { class: 'search-hl' + (isCur ? ' cur' : ''), 'data-testid': isCur ? 'search-hl-cur' : 'search-hl', style: { left: (r.left - base.left) + 'px', top: (r.top - base.top) + 'px', width: r.width + 'px', height: r.height + 'px' } }));
      }
    });
  }

  // ---------- text selection -> highlight / underline / strikethrough / comment ----------
  type Rect4 = [number, number, number, number];
  let selInfo: { pages: Map<PageView, Rect4[]>; text: string } | null = null;
  let hideTimer: number | undefined;
  function readSelection() {
    const sel = getSelection();
    if (tool !== 'view' || !sel || sel.isCollapsed || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    const inText = (n: Node | null) => views.some(v => n && v.text.contains(n));
    if (!inText(r.startContainer) && !inText(r.endContainer)) return null;
    const pages = new Map<PageView, Rect4[]>();
    for (const cr of Array.from(r.getClientRects())) {
      if (cr.width < 1 || cr.height < 1) continue;
      const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
      const v = views.find(v => { const b = v.el.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
      if (!v) continue;
      const b = v.el.getBoundingClientRect(), kx = v.dw / b.width, ky = v.dh / b.height;
      const rect: Rect4 = [(cr.left - b.left) * kx, (cr.top - b.top) * ky, cr.width * kx, cr.height * ky];
      const list = pages.get(v) ?? [];
      // merge with a rect on the same line that touches it
      const m = list.find(q => Math.abs(q[1] - rect[1]) < rect[3] * 0.4 && Math.abs(q[3] - rect[3]) < rect[3] * 0.5 && rect[0] <= q[0] + q[2] + rect[3] * 0.6 && rect[0] + rect[2] >= q[0] - rect[3] * 0.6);
      if (m) { const x1 = Math.min(m[0], rect[0]), x2 = Math.max(m[0] + m[2], rect[0] + rect[2]), y1 = Math.min(m[1], rect[1]), y2 = Math.max(m[1] + m[3], rect[1] + rect[3]); m[0] = x1; m[1] = y1; m[2] = x2 - x1; m[3] = y2 - y1; }
      else list.push(rect);
      pages.set(v, list);
    }
    if (!pages.size) return null;
    return { pages, text: cleanText(sel.toString()) };
  }
  function onSelChange() {
    const info = readSelection();
    if (!info) { clearTimeout(hideTimer); hideTimer = setTimeout(() => { selBar.style.display = 'none'; selInfo = null; }, 350) as unknown as number; return; }
    clearTimeout(hideTimer);
    selInfo = info;
    // docked above the bottom tool bar so it never covers the text being selected
    selBar.style.display = '';
    const bw = selBar.offsetWidth || 280;
    selBar.style.left = Math.max(6, (innerWidth - bw) / 2) + 'px';
    selBar.style.top = Math.max(60, bottom.getBoundingClientRect().top - selBar.offsetHeight - 10) + 'px';
  }
  document.addEventListener('selectionchange', onSelChange);
  const markup = async (style: 'highlight' | 'underline' | 'strike', withComment = false) => {
    const info = selInfo; if (!info) return;
    let comment: string | undefined;
    if (withComment) { const c = await ask(tr('addComment'), { multiline: true, ok: tr('add') }); if (!c || !c.trim()) return; comment = c.trim(); }
    snap();
    for (const [v, rects] of info.pages) (state.annots[v.ref.key] ??= []).push({ id: newId(), kind: 'markup', style, rects, color: style === 'highlight' ? hlColor : color, text: info.text.slice(0, 500), comment });
    getSelection()?.removeAllRanges();
    selBar.style.display = 'none'; selInfo = null;
    views.forEach(drawAnnots); save();
    toast(comment ? tr('commentAdded') : tr('markupAdded'));
  };
  const selBtn = (icon: string | HTMLElement, label: string, testid: string, fn: () => void) => h('button', { class: 'sel-btn', title: label, 'aria-label': label, 'data-testid': testid, onpointerdown: (e: Event) => { e.preventDefault(); fn(); } }, typeof icon === 'string' ? h('span', {}, icon) : icon, h('small', {}, label));
  selBar.append(
    selBtn('🖍', tr('highlight'), 'mk-highlight', () => markup('highlight')),
    selBtn(h('span', { style: { textDecoration: 'underline', fontWeight: '700' } }, 'U'), tr('underline'), 'mk-underline', () => markup('underline')),
    selBtn(h('span', { style: { textDecoration: 'line-through', fontWeight: '700' } }, 'S'), tr('strikethrough'), 'mk-strike', () => markup('strike')),
    selBtn('💬', tr('comment'), 'mk-comment', () => markup('highlight', true)),
    selBtn('📋', tr('copy'), 'mk-copy', () => { if (selInfo) copyToClipboard(selInfo.text); }),
    selBtn('📤', tr('shareText'), 'mk-share', () => { if (selInfo) shareTextOut(selInfo.text); }),
    selBtn('🔊', tr('readAloud'), 'mk-read', () => { if (selInfo) readText(selInfo.text); }),
  );

  // ---------- annotations ----------
  function drawAnnots(v: PageView) {
    root.classList.toggle('drawing', tool !== 'view' || !!selectedId);
    const list = state.annots[v.ref.key] ?? [];
    v.svg.replaceChildren();
    for (const a of list) {
      let node: SVGElement;
      if (a.kind === 'highlight') node = s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: a.color, 'fill-opacity': 0.35 });
      else if (a.kind === 'ink') node = s('path', { d: a.strokes.map(st => 'M' + st.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L')).join(' '), fill: 'none', stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      else if (a.kind === 'image') node = s('image', { href: a.src, x: a.x, y: a.y, width: a.w, height: a.h, preserveAspectRatio: 'none' });
      else if (a.kind === 'markup') {
        const g = s('g', { 'data-kind': 'markup-' + a.style });
        for (const [x, y, w, hh] of a.rects) {
          if (a.style === 'highlight') g.appendChild(s('rect', { x, y, width: w, height: hh, fill: a.color, 'fill-opacity': 0.38 }));
          else { const ly = a.style === 'underline' ? y + hh * 0.94 : y + hh * 0.55; g.appendChild(s('rect', { x, y, width: w, height: hh, fill: 'transparent' })); g.appendChild(s('line', { x1: x, y1: ly, x2: x + w, y2: ly, stroke: a.color, 'stroke-width': Math.max(0.8, hh * 0.07) })); }
        }
        if (a.comment) { const [x, y, w] = a.rects[0]; g.appendChild(s('circle', { cx: x + w, cy: y, r: 4, fill: '#f59e0b' })); }
        node = g;
      } else if (a.kind === 'note') {
        const g = s('g', { 'data-kind': 'note' });
        g.appendChild(s('rect', { x: a.x, y: a.y, width: NOTE_SIZE, height: NOTE_SIZE, rx: 2, fill: a.color, stroke: '#735900', 'stroke-width': 0.8 }));
        for (let k = 0; k < 3; k++) g.appendChild(s('line', { x1: a.x + 5, y1: a.y + 7 + k * 5, x2: a.x + NOTE_SIZE - 5, y2: a.y + 7 + k * 5, stroke: '#594d1a', 'stroke-width': 1 }));
        node = g;
      } else if (a.kind === 'shape') {
        if (a.shape === 'rect') node = s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: 'transparent', stroke: a.color, 'stroke-width': a.width });
        else if (a.shape === 'ellipse') node = s('ellipse', { cx: a.x + a.w / 2, cy: a.y + a.h / 2, rx: a.w / 2, ry: a.h / 2, fill: 'transparent', stroke: a.color, 'stroke-width': a.width });
        else {
          const g = s('g', {});
          const x2 = a.x + a.w, y2 = a.y + a.h;
          g.appendChild(s('line', { x1: a.x, y1: a.y, x2, y2, stroke: 'transparent', 'stroke-width': Math.max(12, a.width * 4) }));
          g.appendChild(s('line', { x1: a.x, y1: a.y, x2, y2, stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round' }));
          if (a.shape === 'arrow') for (const [hx, hy] of arrowHead(a.x, a.y, x2, y2, a.width)) g.appendChild(s('line', { x1: x2, y1: y2, x2: hx, y2: hy, stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round' }));
          node = g;
        }
      } else if (a.kind === 'redact') node = s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: '#000', 'fill-opacity': 0.55, stroke: '#dc2626', 'stroke-width': 1.5, 'stroke-dasharray': '4 3', 'data-kind': 'redact' });
      else {
        const t = s('text', { x: a.x, y: a.y, fill: a.color, 'font-size': a.size, 'font-family': "'DejaVu Sans', sans-serif" });
        a.text.split('\n').forEach((line, i) => { const ts = s('tspan', { x: a.x, y: a.y + a.size * (0.8 + i * 1.2) }); ts.textContent = line || ' '; t.appendChild(ts); });
        node = t;
      }
      node.setAttribute('data-id', a.id);
      v.svg.appendChild(node);
      if (a.id === selectedId && tool === 'view') {
        const bb = bbox(a);
        v.svg.appendChild(s('rect', { class: 'sel-outline', x: bb.x - 2, y: bb.y - 2, width: bb.w + 4, height: bb.h + 4, 'vector-effect': 'non-scaling-stroke' }));
        if (a.kind === 'image' || a.kind === 'highlight' || a.kind === 'text' || a.kind === 'redact' || (a.kind === 'shape' && (a.shape === 'rect' || a.shape === 'ellipse'))) {
          const r = Math.max(7, v.dw / 40);
          v.svg.appendChild(s('circle', { class: 'handle', cx: bb.x + bb.w + 2, cy: bb.y + bb.h + 2, r, 'data-handle': a.id }));
        }
      }
    }
    if (views.indexOf(v) === views.length - 1 || !views.length) drawAnnotBar();
  }
  function bbox(a: Annot) {
    if (a.kind === 'ink') { const xs = a.strokes.flat().map(p => p[0]), ys = a.strokes.flat().map(p => p[1]); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }
    if (a.kind === 'text') { const lines = a.text.split('\n'); return { x: a.x, y: a.y, w: Math.max(...lines.map(l => l.length)) * a.size * 0.58, h: a.size * 1.2 * lines.length }; }
    if (a.kind === 'markup') { const xs = a.rects.flatMap(r => [r[0], r[0] + r[2]]), ys = a.rects.flatMap(r => [r[1], r[1] + r[3]]); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }
    if (a.kind === 'note') return { x: a.x, y: a.y, w: NOTE_SIZE, h: NOTE_SIZE };
    if (a.kind === 'shape') return { x: Math.min(a.x, a.x + a.w), y: Math.min(a.y, a.y + a.h), w: Math.abs(a.w), h: Math.abs(a.h) };
    return { x: a.x, y: a.y, w: a.w, h: a.h };
  }
  const add = (v: PageView, a: Annot) => { snap(); (state.annots[v.ref.key] ??= []).push(a); drawAnnots(v); save(); };
  function findAnnot(id: string): { v?: PageView; key: string; a: Annot } | null {
    for (const [key, list] of Object.entries(state.annots)) { const a = list.find(q => q.id === id); if (a) return { v: views.find(x => x.ref.key === key), key, a }; }
    return null;
  }
  function deleteAnnot(id: string) {
    const f = findAnnot(id); if (!f) return;
    snap(); state.annots[f.key] = state.annots[f.key].filter(q => q.id !== id);
    if (selectedId === id) selectedId = null;
    views.forEach(drawAnnots); save(); updateRedactBanner();
  }
  async function editAnnotText(id: string) {
    const f = findAnnot(id); if (!f) return;
    const a = f.a;
    if (a.kind === 'text') { const t = await ask(tr('editText'), { value: a.text, multiline: true, ok: tr('save') }); if (t !== null) { snap(); if (t.trim()) a.text = t; else state.annots[f.key] = state.annots[f.key].filter(q => q !== a); views.forEach(drawAnnots); save(); } }
    else if (a.kind === 'note') { const t = await ask(tr('noteText'), { value: a.text, multiline: true, ok: tr('save') }); if (t !== null) { snap(); if (t.trim()) a.text = t; else state.annots[f.key] = state.annots[f.key].filter(q => q !== a); views.forEach(drawAnnots); save(); } }
    else if (a.kind === 'markup') { const t = await ask(tr('addComment'), { value: a.comment ?? '', multiline: true, ok: tr('save') }); if (t !== null) { snap(); a.comment = t.trim() || undefined; views.forEach(drawAnnots); save(); } }
  }
  function drawAnnotBar() {
    const f = selectedId && tool === 'view' ? findAnnot(selectedId) : null;
    if (!f) { annotBar.style.display = 'none'; return; }
    const editable = f.a.kind === 'text' || f.a.kind === 'note' || f.a.kind === 'markup';
    annotBar.replaceChildren(
      editable ? h('button', { class: 'sel-btn', 'data-testid': 'annot-edit', onclick: () => editAnnotText(f.a.id) }, h('span', {}, f.a.kind === 'markup' ? '💬' : '✏️'), h('small', {}, f.a.kind === 'markup' ? tr('comment') : tr('edit'))) : '',
      h('button', { class: 'sel-btn', 'data-testid': 'annot-delete', onclick: () => deleteAnnot(f.a.id) }, h('span', {}, '🗑'), h('small', {}, tr('delete'))),
      h('button', { class: 'sel-btn', onclick: () => { selectedId = null; views.forEach(drawAnnots); } }, h('span', {}, '✓'), h('small', {}, tr('doneBtn'))));
    annotBar.style.display = '';
    if (f.a.kind === 'note' && f.a.text) { banner.textContent = f.a.text; banner.style.display = ''; }
  }

  function bindOverlay(v: PageView) {
    const pt = (e: PointerEvent): [number, number] => { const r = v.svg.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * v.dw, ((e.clientY - r.top) / r.height) * v.dh]; };
    v.svg.addEventListener('pointerdown', async e => {
      const [x, y] = pt(e);
      const target = (e.target as Element).closest('[data-id],[data-handle]');
      const list = (state.annots[v.ref.key] ??= []);
      if (tool === 'erase') {
        if (target) { const id = target.getAttribute('data-id'); if (id) deleteAnnot(id); }
        return;
      }
      if (tool === 'view') {
        if (!target) { if (selectedId) { selectedId = null; banner.style.display = 'none'; views.forEach(drawAnnots); } return; }
        const id = target.getAttribute('data-id') ?? target.getAttribute('data-handle')!;
        const a = list.find(q => q.id === id);
        if (!a) return;
        if (selectedId !== id) { selectedId = id; views.forEach(drawAnnots); return; }
        e.preventDefault();
        const resizing = target.hasAttribute('data-handle');
        const start = JSON.stringify(a);
        let moved = false;
        v.svg.setPointerCapture(e.pointerId);
        const mv = (m: PointerEvent) => {
          const [mx, my] = pt(m), dx = mx - x, dy = my - y;
          if (!moved && Math.hypot(dx, dy) < 3) return;
          if (!moved) { snap(); moved = true; }
          const o = JSON.parse(start) as Annot;
          if (resizing) {
            if (o.kind === 'image' && a.kind === 'image') { const nw = Math.max(20, o.w + dx); a.w = nw; a.h = nw * o.h / o.w; }
            else if ((o.kind === 'highlight' || o.kind === 'redact' || o.kind === 'shape') && (a.kind === 'highlight' || a.kind === 'redact' || a.kind === 'shape')) { a.w = Math.max(8, o.w + dx); a.h = Math.max(6, o.h + dy); }
            else if (o.kind === 'text' && a.kind === 'text') { a.size = Math.max(6, Math.min(96, o.size + dy / 2)); }
          } else if (a.kind === 'ink' && o.kind === 'ink') a.strokes = o.strokes.map(st => st.map(p => [p[0] + dx, p[1] + dy] as [number, number]));
          else if (a.kind === 'markup' && o.kind === 'markup') a.rects = o.rects.map(r => [r[0] + dx, r[1] + dy, r[2], r[3]]);
          else if (a.kind !== 'ink' && o.kind !== 'ink' && a.kind !== 'markup' && o.kind !== 'markup') { a.x = o.x + dx; a.y = o.y + dy; }
          drawAnnots(v);
        };
        const upf = async () => {
          v.svg.removeEventListener('pointermove', mv); v.svg.removeEventListener('pointerup', upf); v.svg.removeEventListener('pointercancel', upf);
          if (moved) save();
          else if (a.kind === 'text' || a.kind === 'note') editAnnotText(a.id);
        };
        v.svg.addEventListener('pointermove', mv); v.svg.addEventListener('pointerup', upf); v.svg.addEventListener('pointercancel', upf);
        return;
      }
      e.preventDefault();
      if (tool === 'text') {
        const t = await ask(tr('textOnPage'), { multiline: true, ok: tr('add'), placeholder: tr('textPlaceholder') });
        if (t && t.trim()) { const size = Math.round(v.dw / 42); add(v, { id: newId(), kind: 'text', x, y: y - size * 0.5, size, text: t, color }); setTool('view'); }
        return;
      }
      if (tool === 'note') {
        const t = await ask(tr('noteText'), { multiline: true, ok: tr('add'), placeholder: tr('notePlaceholder') });
        if (t && t.trim()) { add(v, { id: newId(), kind: 'note', x: Math.max(0, x - NOTE_SIZE / 2), y: Math.max(0, y - NOTE_SIZE / 2), text: t.trim(), color: '#fde047' }); toast(tr('commentAdded')); setTool('view'); }
        return;
      }
      if (tool === 'sign') {
        if (!pendingSig) { openSignature(); return; }
        const img = await new Promise<HTMLImageElement>(r => { const i = new Image(); i.onload = () => r(i); i.src = pendingSig!; });
        const w = v.dw * 0.3, hh = w * img.naturalHeight / img.naturalWidth;
        const a: Annot = { id: newId(), kind: 'image', x: x - w / 2, y: y - hh / 2, w, h: hh, src: pendingSig };
        add(v, a); selectedId = a.id; setTool('view'); drawAnnots(v);
        toast(tr('signatureAdded'));
        return;
      }
      v.svg.setPointerCapture(e.pointerId);
      if (tool === 'ink') {
        const stroke: [number, number][] = [[x, y]];
        const width = Math.max(1.2, v.dw / 300);
        const path = s('path', { d: 'M' + x + ' ' + y, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
        v.svg.appendChild(path);
        const mv = (m: PointerEvent) => { const p = pt(m); stroke.push(p); path.setAttribute('d', path.getAttribute('d') + ' L' + p[0].toFixed(1) + ' ' + p[1].toFixed(1)); };
        const upf = () => { v.svg.removeEventListener('pointermove', mv); v.svg.removeEventListener('pointerup', upf); v.svg.removeEventListener('pointercancel', upf); add(v, { id: newId(), kind: 'ink', strokes: [stroke], width, color }); };
        v.svg.addEventListener('pointermove', mv); v.svg.addEventListener('pointerup', upf); v.svg.addEventListener('pointercancel', upf);
        return;
      }
      // drag-a-box tools: highlight box, shapes, redaction
      const isLine = tool === 'shape' && (shapeKind === 'line' || shapeKind === 'arrow');
      const preview = isLine ? s('line', { x1: x, y1: y, x2: x, y2: y, stroke: color, 'stroke-width': Math.max(1.5, v.dw / 250) })
        : s('rect', { x, y, width: 0, height: 0, fill: tool === 'highlight' ? hlColor : tool === 'redact' ? '#000' : 'transparent', 'fill-opacity': tool === 'redact' ? 0.55 : 0.35, stroke: tool === 'shape' ? color : tool === 'redact' ? '#dc2626' : 'none', 'stroke-width': Math.max(1.5, v.dw / 250) });
      v.svg.appendChild(preview);
      let x2 = x, y2 = y;
      const mv = (m: PointerEvent) => {
        [x2, y2] = pt(m);
        if (isLine) { preview.setAttribute('x2', String(x2)); preview.setAttribute('y2', String(y2)); }
        else { preview.setAttribute('x', String(Math.min(x, x2))); preview.setAttribute('y', String(Math.min(y, y2))); preview.setAttribute('width', String(Math.abs(x2 - x))); preview.setAttribute('height', String(Math.abs(y2 - y))); }
      };
      const upf = () => {
        v.svg.removeEventListener('pointermove', mv); v.svg.removeEventListener('pointerup', upf); v.svg.removeEventListener('pointercancel', upf);
        let bx = Math.min(x, x2), by = Math.min(y, y2), bw = Math.abs(x2 - x), bh = Math.abs(y2 - y);
        const tiny = bw < 6 && bh < 6;
        if (tool === 'highlight') {
          if (tiny) { bw = v.dw * 0.25; bh = v.dw * 0.025; bx = x - bw / 2; by = y - bh / 2; }
          else if (bh < v.dw * 0.012) { bh = v.dw * 0.022; by = (y + y2) / 2 - bh / 2; }
          add(v, { id: newId(), kind: 'highlight', x: bx, y: by, w: bw, h: bh, color: hlColor });
        } else if (tool === 'redact') {
          if (tiny) { bw = v.dw * 0.3; bh = v.dw * 0.03; bx = x - bw / 2; by = y - bh / 2; }
          add(v, { id: newId(), kind: 'redact', x: bx, y: by, w: bw, h: bh }); updateRedactBanner();
        } else if (tool === 'shape') {
          const width = Math.max(1.5, v.dw / 250);
          if (isLine) { if (tiny) { x2 = x + v.dw * 0.2; y2 = y; } add(v, { id: newId(), kind: 'shape', shape: shapeKind, x, y, w: x2 - x, h: y2 - y, color, width }); }
          else { if (tiny) { bw = v.dw * 0.2; bh = v.dw * (shapeKind === 'ellipse' ? 0.2 : 0.12); bx = x - bw / 2; by = y - bh / 2; } add(v, { id: newId(), kind: 'shape', shape: shapeKind, x: bx, y: by, w: bw, h: bh, color, width }); }
        }
        preview.remove();
      };
      v.svg.addEventListener('pointermove', mv); v.svg.addEventListener('pointerup', upf); v.svg.addEventListener('pointercancel', upf);
    });
  }

  // ---------- tools ----------
  const toolDefs: { t: Tool | 'image'; icon: () => string; label: () => string }[] = [
    { t: 'view', icon: () => '👆', label: () => tr('toolView') }, { t: 'text', icon: () => '🔤', label: () => tr('toolText') }, { t: 'ink', icon: () => '✏️', label: () => tr('toolInk') },
    { t: 'highlight', icon: () => '🖍', label: () => tr('toolHighlight') }, { t: 'shape', icon: () => SHAPE_ICON[shapeKind], label: () => tr('toolShape') }, { t: 'note', icon: () => '📌', label: () => tr('toolNote') },
    { t: 'sign', icon: () => '✍️', label: () => tr('toolSign') }, { t: 'image', icon: () => '🖼', label: () => tr('toolImage') }, { t: 'redact', icon: () => '⬛', label: () => tr('toolRedact') }, { t: 'erase', icon: () => '🧽', label: () => tr('toolErase') },
  ];
  function setTool(t: Tool) {
    tool = t;
    if (t !== 'view') { selectedId = null; getSelection()?.removeAllRanges(); selBar.style.display = 'none'; }
    root.classList.toggle('drawing', t !== 'view');
    const msg: Partial<Record<Tool, string>> = { text: tr('hintText'), ink: tr('hintInk'), highlight: tr('hintHighlight'), sign: pendingSig ? tr('hintSign') : '', erase: tr('hintErase'), note: tr('hintNote'), shape: tr('hintShape'), redact: tr('hintRedact') };
    banner.textContent = msg[t] ?? ''; banner.style.display = msg[t] ? '' : 'none';
    drawBottom(); views.forEach(drawAnnots);
  }
  function drawBottom() {
    const colorList = tool === 'highlight' ? HL_COLORS : COLORS;
    const curColor = tool === 'highlight' ? hlColor : color;
    bottom.replaceChildren(
      ...toolDefs.map(d => h('button', { class: 'tool' + (tool === d.t ? ' on' : ''), 'data-testid': 'tool-' + d.t, onclick: () => {
        if (d.t === 'sign') openSignature();
        else if (d.t === 'image') insertImage();
        else if (d.t === 'shape' && tool === 'shape') { const ks: ShapeKind[] = ['rect', 'ellipse', 'line', 'arrow']; shapeKind = ks[(ks.indexOf(shapeKind) + 1) % ks.length]; drawBottom(); toast(SHAPE_ICON[shapeKind] + ' ' + tr(('shape_' + shapeKind) as any)); }
        else setTool(d.t as Tool);
      } }, h('span', {}, d.icon()), d.label())),
      h('button', { class: 'tool', 'aria-label': tr('color'), 'data-testid': 'color-btn', onclick: () => {
        const i = (colorList.indexOf(curColor) + 1) % colorList.length;
        if (tool === 'highlight') hlColor = colorList[i]; else color = colorList[i];
        drawBottom();
      } }, h('span', {}, h('i', { class: 'color-dot', style: { display: 'inline-block', background: curColor } })), tr('color')),
      h('button', { class: 'tool', 'data-testid': 'undo', onclick: () => undo() }, h('span', {}, '↶'), tr('undo')),
      h('button', { class: 'tool', 'data-testid': 'redo', onclick: () => redo() }, h('span', {}, '↷'), tr('redo')),
    );
  }
  async function insertImage() {
    const [f] = await pickFile('image/*');
    if (!f) return;
    const { url, w, h: ih } = await loadImageScaled(await readAsDataURL(f), 1800);
    const i = currentPage(), v = views[i]; if (!v) return;
    const ww = v.dw * 0.45, hh = ww * ih / w;
    const a: Annot = { id: newId(), kind: 'image', x: (v.dw - ww) / 2, y: Math.max(10, (v.dh - hh) / 3), w: ww, h: hh, src: url };
    add(v, a); selectedId = a.id; setTool('view'); drawAnnots(v);
    toast(tr('imageAddedHint'));
  }
  const pendingRedactions = () => Object.values(state.annots).flat().filter(a => a.kind === 'redact').length;
  function updateRedactBanner() {
    const n = pendingRedactions();
    if (tool === 'redact') { banner.textContent = n ? tr('redactPending', { n }) : tr('hintRedact'); banner.style.display = ''; }
  }

  // ---------- signature ----------
  async function openSignature() {
    const saved: string[] = (await kvGet<string[]>('signatures')) ?? [];
    const canvas = h('canvas', { class: 'sig-pad', 'data-testid': 'sig-pad' }) as HTMLCanvasElement;
    let drawn = false;
    const list = h('div', { class: 'sig-list' });
    const renderSaved = () => list.replaceChildren(...saved.map((src, i) => h('div', { class: 'row' },
      h('button', { class: 'sig-item', 'aria-label': tr('useSavedSignature'), 'data-testid': 'sig-saved-' + i, onclick: () => { place(src); } }, h('img', { src, alt: tr('toolSign') })),
      h('button', { class: 'icon-btn', 'aria-label': tr('deleteSignature'), onclick: async () => { saved.splice(i, 1); await kvSet('signatures', saved); renderSaved(); } }, '🗑'))));
    renderSaved();
    const keep = async (src: string) => { if (!saved.includes(src)) { saved.unshift(src); await kvSet('signatures', saved.slice(0, 6)); } };
    const use = (src: string) => { pendingSig = src; m.close(); setTool('sign'); };
    // saved signature: one tap puts it on the page in view, already selected for moving / resizing
    const place = async (src: string) => { m.close(); await placeSignature(src); };
    // typed signature
    const typed = h('input', { class: 'input', type: 'text', placeholder: tr('typeYourName'), 'data-testid': 'sig-type', dir: 'auto' }) as HTMLInputElement;
    const FONTS = ['"Snell Roundhand", "Segoe Script", "Brush Script MT", cursive', '"Bradley Hand", "Comic Sans MS", cursive', 'Georgia, "Times New Roman", serif'];
    let fontIdx = 0;
    const preview = h('div', { class: 'sig-typed-preview', 'data-testid': 'sig-type-preview' });
    const refreshPreview = () => { preview.textContent = typed.value || tr('typeYourName'); preview.style.fontFamily = FONTS[fontIdx]; };
    typed.addEventListener('input', refreshPreview); refreshPreview();
    const typedToPng = () => {
      const c = document.createElement('canvas'); c.width = 900; c.height = 220;
      const x = c.getContext('2d')!;
      x.fillStyle = '#0b1f66'; x.textBaseline = 'middle';
      let size = 120; x.font = 'italic ' + size + 'px ' + FONTS[fontIdx];
      while (x.measureText(typed.value).width > 860 && size > 30) { size -= 6; x.font = 'italic ' + size + 'px ' + FONTS[fontIdx]; }
      x.fillText(typed.value, 20, 110);
      return trimCanvas(c);
    };
    const m = modal(tr('toolSign'), h('div', { class: 'stack' },
      saved.length ? h('div', { class: 'stack' }, h('strong', {}, tr('savedSignatures')), list) : null,
      h('strong', {}, tr('drawSignature')),
      canvas,
      h('div', { class: 'row end' },
        h('button', { class: 'btn', onclick: () => { const c = canvas.getContext('2d')!; c.clearRect(0, 0, canvas.width, canvas.height); drawn = false; } }, tr('clear')),
        h('button', { class: 'btn primary', 'data-testid': 'sig-use', onclick: async () => {
          if (!drawn) { toast(tr('drawFirst')); return; }
          const src = trimCanvas(canvas); await keep(src); use(src);
        } }, tr('useSignature'))),
      h('strong', {}, tr('typeSignature')),
      typed, preview,
      h('div', { class: 'row end' },
        h('button', { class: 'btn', onclick: () => { fontIdx = (fontIdx + 1) % FONTS.length; refreshPreview(); } }, tr('changeStyle')),
        h('button', { class: 'btn primary', 'data-testid': 'sig-type-use', onclick: async () => { if (!typed.value.trim()) { toast(tr('typeYourName')); return; } const src = typedToPng(); await keep(src); use(src); } }, tr('useSignature'))),
      h('strong', {}, tr('imageSignature')),
      h('p', { class: 'muted' }, tr('importSignatureHint')),
      h('div', { class: 'row end' }, h('button', { class: 'btn', 'data-testid': 'sig-image', onclick: async () => {
        const [f] = await pickFile('image/png,image/jpeg,image/*'); if (!f) return;
        try {
          const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; readAsDataURL(f).then(u => { i.src = u; }, rej); });
          const { cleanSignature } = await import('../core/sigclean');
          const { canvas, inkPixels } = cleanSignature(img);
          if (!inkPixels) { toast(tr('signatureNotFound'), 3500); return; }
          await previewImport(canvas.toDataURL('image/png'), async src => { await keep(src); await place(src); });
        } catch (e) { console.error(e); toast(tr('signatureNotFound'), 3500); }
      } }, '🖼 ' + tr('importSignature')))));
    requestAnimationFrame(() => {
      const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      canvas.width = r.width * dpr; canvas.height = r.height * dpr;
      const c = canvas.getContext('2d')!;
      c.scale(dpr, dpr); c.lineWidth = 2.6; c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = '#0b1f66';
      let last: [number, number] | null = null;
      const p = (e: PointerEvent): [number, number] => { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
      canvas.addEventListener('pointerdown', e => { e.preventDefault(); canvas.setPointerCapture(e.pointerId); last = p(e); c.beginPath(); c.arc(last[0], last[1], 1.2, 0, 7); c.fill(); drawn = true; });
      canvas.addEventListener('pointermove', e => { if (!last) return; const q = p(e); c.beginPath(); c.moveTo(last[0], last[1]); c.lineTo(q[0], q[1]); c.stroke(); last = q; });
      const end = () => { last = null; };
      canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    });
  }
  /** Shows the cleaned signature on white and on a grey line before saving it. */
  function previewImport(src: string, accept: (src: string) => Promise<void>): Promise<void> {
    return new Promise(resolve => {
      const pm = modal(tr('importSignature'), h('div', { class: 'stack' },
        h('div', { class: 'sig-preview', 'data-testid': 'sig-import-preview' }, h('img', { src, alt: tr('toolSign') })),
        h('div', { class: 'sig-preview sig-preview-line' }, h('img', { src, alt: '' })),
        h('div', { class: 'row end' },
          h('button', { class: 'btn', onclick: () => { pm.close(); resolve(); } }, tr('cancel')),
          h('button', { class: 'btn primary', 'data-testid': 'sig-import-save', onclick: async () => { pm.close(); await accept(src); resolve(); } }, tr('saveAndPlace')))));
    });
  }
  /** Places a quick Instant Forms text/stamp annotation on the page currently in view. */
  function placeQuickText(txt: string, size = 13) {
    const v = views[currentPage()];
    if (!v) return;
    const vis = v.el.getBoundingClientRect(), sr = scroll.getBoundingClientRect();
    const midY = ((Math.max(vis.top, sr.top) + Math.min(vis.bottom, sr.bottom)) / 2 - vis.top) / vis.height * v.dh;
    const a: Annot = { id: newId(), kind: 'text', x: Math.max(24, v.dw * 0.15), y: Math.max(20, Math.min(v.dh - 30, midY)), text: txt, size, color: '#111827' };
    add(v, a); selectedId = a.id; setTool('view'); drawAnnots(v);
  }
  /** Places a signature image on the page currently in view. */
  async function placeSignature(src: string) {
    const v = views[currentPage()];
    if (!v) return;
    const img = await new Promise<HTMLImageElement>(r => { const i = new Image(); i.onload = () => r(i); i.src = src; });
    const w = v.dw * 0.3, hh = w * img.naturalHeight / img.naturalWidth;
    const vis = v.el.getBoundingClientRect(), sr = scroll.getBoundingClientRect();
    const midY = ((Math.max(vis.top, sr.top) + Math.min(vis.bottom, sr.bottom)) / 2 - vis.top) / vis.height * v.dh;
    const a: Annot = { id: newId(), kind: 'image', x: (v.dw - w) / 2, y: Math.max(0, Math.min(v.dh - hh, midY - hh / 2)), w, h: hh, src };
    add(v, a); selectedId = a.id; setTool('view'); drawAnnots(v);
    toast(tr('signaturePlaced'), 3000);
  }
  async function whiteToTransparent(url: string): Promise<string> {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d')!; x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height);
    for (let i = 0; i < d.data.length; i += 4) { const l = (d.data[i] + d.data[i + 1] + d.data[i + 2]) / 3; if (l > 225) d.data[i + 3] = 0; else if (l > 180) d.data[i + 3] = Math.round(255 * (225 - l) / 45); }
    x.putImageData(d, 0, 0);
    return trimCanvas(c);
  }
  function trimCanvas(c: HTMLCanvasElement): string {
    const ctx = c.getContext('2d')!;
    const { width, height } = c;
    const data = ctx.getImageData(0, 0, width, height).data;
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < x0) { x0 = 0; y0 = 0; x1 = width - 1; y1 = height - 1; }
    const pad = 8; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
    const out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d')!.drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }

  // ---------- forms ----------
  let fields: FieldInfo[] = [];
  async function refreshFields() {
    fields = state.srcs.length ? await listFields(state.srcs) : [];
    formBtn.style.display = fields.length ? '' : 'none';
  }
  async function openForm() {
    const values: Record<string, string | boolean> = {};
    const inputs = fields.map(f => {
      let input: HTMLElement;
      const set = (v: string | boolean) => { values[f.key] = v; };
      if (f.type === 'checkbox') { const i = h('input', { type: 'checkbox', checked: !!f.value, style: { width: '26px', height: '26px' } }) as HTMLInputElement; i.onchange = () => set(i.checked); input = i; }
      else if (f.options && f.options.length) { const sel = h('select', { class: 'input' }, h('option', { value: '' }, '—'), f.options.map(o => h('option', { value: o, selected: o === f.value }, o))) as HTMLSelectElement; sel.onchange = () => set(sel.value); input = sel; }
      else if (f.multiline) { const t = h('textarea', { class: 'input', rows: 3 }) as HTMLTextAreaElement; t.value = String(f.value ?? ''); t.dir = 'auto'; t.oninput = () => set(t.value); input = t; }
      else { const t = h('input', { class: 'input', type: 'text' }) as HTMLInputElement; t.value = String(f.value ?? ''); t.dir = 'auto'; t.oninput = () => set(t.value); input = t; }
      return h('div', { class: 'field' }, h('label', {}, f.name + (state.srcs.length > 1 ? tr('fileN', { n: f.src + 1 }) : '')), input);
    });
    const flat = h('input', { type: 'checkbox', checked: !!state.flatten }) as HTMLInputElement;
    const m = modal(tr('fillForm'), h('div', { class: 'stack', 'data-testid': 'form-panel' }, ...inputs,
      h('label', { class: 'row' }, flat, tr('flattenFields')),
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => m.close() }, tr('cancel')), h('button', { class: 'btn primary', 'data-testid': 'form-apply', onclick: async () => {
        snap();
        state.flatten = flat.checked;
        if (Object.keys(values).length) {
          const { loadFonts } = await import('../fonts');
          const font = (await loadFonts()).regular;
          // bake the values into each source so the preview shows them
          for (let si = 0; si < state.srcs.length; si++) {
            const fv = Object.fromEntries(Object.entries(values).filter(([k]) => k.startsWith(si + ':')));
            if (!Object.keys(fv).length) continue;
            const { PDFDocument } = await import('pdf-lib');
            const n = (await PDFDocument.load(state.srcs[si], { ignoreEncryption: true })).getPageCount();
            state.srcs[si] = await savePdf({ srcs: [state.srcs[si]], pages: Array.from({ length: n }, (_, i) => ({ src: 0, index: i, rot: 0 })), pageKeys: [], annots: {}, fieldValues: fv, font, rtlFont: (await loadFonts()).arabic });
          }
          await loadDocs(); await refreshFields(); await layout();
        }
        save(); m.close(); toast(tr('formFilled'));
      } }, tr('apply')))), { wide: true });
  }

  // ---------- pages ----------
  async function blankLike(dw: number, dh: number): Promise<number> {
    const { PDFDocument } = await import('pdf-lib');
    const d = await PDFDocument.create(); d.addPage([dw, dh]);
    return addSrc(await d.save());
  }
  async function addSrc(b: Uint8Array): Promise<number> {
    const t = pdfjs.getDocument(docOpts(b)); tasks.push(t); const d = await t.promise;
    state.srcs.push(b); docs.push(d);
    return state.srcs.length - 1;
  }
  /** Drops sources no page uses any more (e.g. after redaction the original page content must not stay in storage). */
  function gcSrcs() {
    const used = [...new Set(state.pages.map(p => p.src))].sort((a, b) => a - b);
    if (used.length === state.srcs.length) return;
    const map = new Map(used.map((s, i) => [s, i]));
    state.srcs = used.map(s => state.srcs[s]);
    docs = used.map(s => docs[s]);
    state.pages.forEach(p => { p.src = map.get(p.src)!; });
    textCache.clear();
  }
  const deselect = () => { if (selectedId) { selectedId = null; banner.style.display = 'none'; views.forEach(drawAnnots); } };
  async function openPages() {
    deselect();
    const grid = h('div', { class: 'pages-grid', 'data-testid': 'pages-grid' });
    const redraw = async () => {
      const cards: HTMLElement[] = [];
      for (let i = 0; i < state.pages.length; i++) {
        const ref = state.pages[i];
        const page = await docs[ref.src].getPage(ref.index + 1);
        const vp0 = page.getViewport({ scale: 1, rotation: (page.rotate + ref.rot) % 360 });
        const sc = 240 / Math.max(vp0.width, vp0.height);
        const vp = page.getViewport({ scale: sc, rotation: (page.rotate + ref.rot) % 360 });
        const c = h('canvas', { width: Math.floor(vp.width), height: Math.floor(vp.height), style: { width: Math.floor(vp.width / 2) + 'px' } }) as HTMLCanvasElement;
        page.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE } as any);
        const rot = (dir: 90 | -90) => { snap(); const v = views.find(x => x.ref.key === ref.key); const dw = v?.dw ?? vp0.width, dh = v?.dh ?? vp0.height; state.annots[ref.key] = rotateAnnots(state.annots[ref.key] ?? [], dw, dh, dir); ref.rot = (ref.rot + dir + 360) % 360; changed(); };
        const mv = (d: number) => { const j = i + d; if (j < 0 || j >= state.pages.length) return; snap(); const [p] = state.pages.splice(i, 1); state.pages.splice(j, 0, p); changed(); };
        cards.push(h('div', { class: 'page-card' }, h('button', { class: 'thumb-btn', 'aria-label': tr('goToPage'), onclick: () => { m.close(); setTimeout(() => goToPage(i), 50); } }, c), h('small', {}, tr('pageN', { n: i + 1 })),
          h('div', { class: 'row wrap' },
            h('button', { class: 'icon-btn', 'aria-label': tr('rotateLeft'), onclick: () => rot(-90) }, '⟲'),
            h('button', { class: 'icon-btn', 'aria-label': tr('rotateRight'), 'data-testid': 'rot-' + i, onclick: () => rot(90) }, '⟳'),
            h('button', { class: 'icon-btn', 'aria-label': tr('moveEarlier'), onclick: () => mv(-1) }, '◀'),
            h('button', { class: 'icon-btn', 'aria-label': tr('moveLater'), 'data-testid': 'move-down-' + i, onclick: () => mv(1) }, '▶'),
            h('button', { class: 'icon-btn', 'aria-label': tr('duplicatePage'), title: tr('duplicatePage'), 'data-testid': 'dup-page-' + i, onclick: () => {
              snap(); const key = newId();
              state.pages.splice(i + 1, 0, { ...ref, key });
              state.annots[key] = (state.annots[ref.key] ?? []).map(a => ({ ...JSON.parse(JSON.stringify(a)), id: newId() }));
              changed();
            } }, '⧉'),
            h('button', { class: 'icon-btn', 'aria-label': tr('insertBlankAfter'), title: tr('insertBlankAfter'), 'data-testid': 'blank-after-' + i, onclick: async () => {
              snap(); const si = await blankLike(vp0.width, vp0.height);
              state.pages.splice(i + 1, 0, { src: si, index: 0, rot: 0, key: newId() }); changed();
            } }, '＋'),
            h('button', { class: 'icon-btn', 'aria-label': tr('deletePage'), 'data-testid': 'del-page-' + i, onclick: async () => {
              if (state.pages.length === 1) { toast(tr('needOnePage')); return; }
              if (await confirmBox(tr('deletePage'), tr('deletePageText', { n: i + 1 }))) { snap(); state.pages.splice(i, 1); changed(); }
            } }, '🗑'))));
      }
      grid.replaceChildren(...cards);
    };
    let dirty = false;
    const changed = () => { dirty = true; save(); redraw(); };
    const m = modal(tr('pages'), h('div', { class: 'stack' },
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn', 'data-testid': 'merge', onclick: async () => {
          const files = await pickFile('.pdf,application/pdf', true);
          if (files.length) snap();
          for (const f of files) {
            let b: Uint8Array = new Uint8Array(await f.arrayBuffer());
            try {
              const { unlockPdf } = await import('./pdftools-ui');
              const u = await unlockPdf(b, f.name); if (!u) continue; b = u;
              const si = await addSrc(b); const d = docs[si];
              for (let i = 0; i < d.numPages; i++) state.pages.push({ src: si, index: i, rot: 0, key: newId() });
              toast(tr('merged', { name: f.name, n: d.numPages }));
            } catch (e) { toast(tr('cannotOpenNamed', { name: f.name })); }
          }
          await refreshFields();
          changed();
        } }, tr('mergePdf')),
        h('button', { class: 'btn', 'data-testid': 'insert-images-pages', onclick: async () => { const { insertImagePages } = await import('./pdftools-ui'); if (await insertImagePages(ctx, state.pages.length)) changed(); } }, tr('insertImagesAsPages')),
        h('button', { class: 'btn', 'data-testid': 'extract-pages', onclick: async () => { const { extractDialog } = await import('./pdftools-ui'); extractDialog(ctx); } }, tr('extractPages')),
        h('button', { class: 'btn', 'data-testid': 'split-pdf', onclick: async () => { const { splitDialog } = await import('./pdftools-ui'); splitDialog(ctx); } }, tr('splitPdf')),
        h('button', { class: 'btn primary', onclick: () => m.close() }, tr('doneBtn'))),
      grid), { wide: true, onClose: () => { if (dirty) layout(); } });
    redraw();
  }

  // ---------- outline (bookmarks) ----------
  async function openOutline() {
    deselect();
    const list = h('div', { class: 'outline', 'data-testid': 'outline-list' });
    const m = modal(tr('bookmarks'), list, { wide: true });
    let any = false;
    for (let si = 0; si < docs.length; si++) {
      if (!state.pages.some(p => p.src === si)) continue;
      const items = await docs[si].getOutline();
      if (!items?.length) continue;
      any = true;
      const walk = (nodes: any[], depth: number) => {
        for (const it of nodes) {
          list.appendChild(h('button', { class: 'outline-item', style: { paddingInlineStart: (10 + depth * 18) + 'px' }, 'data-testid': 'outline-item', onclick: async () => { m.close(); if (it.url) await openExternal(it.url); else await goDest(si, it.dest); } }, it.title || '—'));
          if (it.items?.length) walk(it.items, depth + 1);
        }
      };
      walk(items, 0);
    }
    if (!any) {
      list.appendChild(h('p', { class: 'muted' }, tr('noBookmarks')));
      // fall back to a page list so the panel is still useful for jumping
      state.pages.forEach((_, i) => list.appendChild(h('button', { class: 'outline-item', onclick: () => { m.close(); goToPage(i); } }, tr('pageN', { n: i + 1 }))));
    }
  }

  // ---------- comments list ----------
  function openComments() {
    deselect();
    const list = h('div', { class: 'stack', 'data-testid': 'comments-list' });
    const m = modal(tr('comments'), list, { wide: true });
    const fill = () => {
      list.replaceChildren();
      let n = 0;
      state.pages.forEach((p, i) => {
        for (const a of state.annots[p.key] ?? []) {
          let icon = '', text = '';
          if (a.kind === 'note') { icon = '📌'; text = a.text; }
          else if (a.kind === 'markup') { icon = a.style === 'highlight' ? '🖍' : a.style === 'underline' ? '⎁' : '⌿'; text = (a.comment ? a.comment + ' — ' : '') + '“' + (a.text ?? '').slice(0, 120) + '”'; }
          else if (a.kind === 'text') { icon = '🔤'; text = a.text; }
          else if (a.kind === 'shape') { icon = SHAPE_ICON[a.shape]; text = tr(('shape_' + a.shape) as any); }
          else if (a.kind === 'redact') { icon = '⬛'; text = tr('redactionMark'); }
          else continue;
          n++;
          list.appendChild(h('div', { class: 'comment-row', 'data-testid': 'comment-row' },
            h('button', { class: 'comment-main', onclick: () => { m.close(); goToPage(i); selectedId = a.id; setTimeout(() => views.forEach(drawAnnots), 50); } },
              h('span', { class: 'comment-icon' }, icon), h('span', { class: 'comment-text', dir: 'auto' }, text), h('small', { class: 'muted' }, tr('pageN', { n: i + 1 }))),
            (a.kind === 'note' || a.kind === 'markup' || a.kind === 'text') ? h('button', { class: 'icon-btn', 'aria-label': tr('edit'), onclick: async () => { await editAnnotText(a.id); fill(); } }, '✏️') : null,
            h('button', { class: 'icon-btn', 'aria-label': tr('delete'), onclick: () => { deleteAnnot(a.id); fill(); } }, '🗑')));
        }
      });
      if (!n) list.appendChild(h('p', { class: 'muted', 'data-testid': 'no-comments' }, tr('noComments')));
    };
    fill();
  }

  /** Text of one page in reading order, including text boxes added in the editor. */
  /** A button may be tapped before the PDF has finished loading; without this the text would come back empty. */
  async function docsReady() {
    for (let n = 0; n < 300 && !disposed && (!docs.length || !state.pages.length); n++) await new Promise(r => setTimeout(r, 50));
  }
  async function pageText(i: number): Promise<string> {
    await docsReady();
    const ref = state.pages[i];
    if (!ref || !docs[ref.src]) return '';
    const page = await docs[ref.src].getPage(ref.index + 1);
    const tc = await page.getTextContent();
    let out = '';
    for (const it of tc.items as any[]) {
      if (typeof it.str !== 'string') continue;
      out += cleanText(it.str);
      if (it.hasEOL) out += '\n';
    }
    const ocr = ocrResults.get(ocrKeyOfRef(ref));
    if (ocr && (!out.trim() || textQuality(out) !== 'ok')) out = ocrPlainText(ocr.words);
    const added = (state.annots[ref.key] ?? []).filter(a => a.kind === 'text').map(a => (a as any).text as string);
    return [out.trim(), ...added].filter(Boolean).join('\n');
  }
  /**
   * v7.2.12: text of one page as it is VISIBLE, for reading aloud. Overlay translations keep the
   * original text hidden under painted covers; that hidden text is left out here (copying is unchanged).
   */
  async function pageSpeechText(i: number): Promise<string> {
    await docsReady();
    const ref = state.pages[i];
    if (!ref || !docs[ref.src]) return '';
    const page = await docs[ref.src].getPage(ref.index + 1);
    let out: string;
    try {
      out = await visiblePageText(page, pdfjs.OPS, cleanText);
    } catch {
      return pageText(i);
    }
    // Fall back before adding annotations, so an annotation cannot hide a missing page body.
    if (!out.trim()) return pageText(i);
    const ocr = ocrResults.get(ocrKeyOfRef(ref));
    if (ocr && (!out.trim() || textQuality(out) !== 'ok')) out = ocrPlainText(ocr.words);
    const added = (state.annots[ref.key] ?? []).filter(a => a.kind === 'text').map(a => (a as any).text as string);
    return [out.trim(), ...added].filter(Boolean).join('\n');
  }
  /** Hidden (covered) text pieces of a page, cached, used to keep them out of read-aloud selections. */
  const hiddenCache = new Map<string, string[]>();
  async function hiddenStrings(i: number): Promise<string[]> {
    const ref = state.pages[i];
    if (!ref || !docs[ref.src]) return [];
    const k = ref.src + ':' + ref.index;
    const hit = hiddenCache.get(k);
    if (hit) return hit;
    let res: string[] = [];
    try {
      const page = await docs[ref.src].getPage(ref.index + 1);
      const items = (await page.getTextContent()).items as any[];
      const { runs } = collectPaintedText(await page.getOperatorList(), pdfjs.OPS);
      const hid = hiddenTextItems(items, runs);
      res = items.filter((it, j) => hid[j] && typeof it.str === 'string' && it.str.trim().length >= 2).map(it => cleanText(it.str).replace(/\s+/g, ' ').trim());
    } catch { res = []; }
    hiddenCache.set(k, res);
    return res;
  }
  /**
   * Selected text for reading aloud: the text layer also contains the hidden original text of an
   * overlay translation, and a long-press selection can pick it up together with the visible text.
   * Drop selected pieces that are hidden on the current page and not part of its visible text.
   */
  async function selectionForSpeech(): Promise<string> {
    const sel = cleanText(window.getSelection()?.toString() ?? '').trim();
    if (!sel) return '';
    const i = currentPage();
    const hidden = await hiddenStrings(i);
    if (!hidden.length) return sel;
    const visible = (await pageSpeechText(i)).replace(/\s+/g, ' ');
    let out = sel.replace(/\s+/g, ' ');
    for (const hstr of hidden) {
      if (hstr.length < 2 || visible.includes(hstr)) continue;
      if (out.includes(hstr)) out = out.split(hstr).join(' ');
    }
    out = out.replace(/\s+/g, ' ').trim();
    return out || sel;
  }
  async function copyToClipboard(text: string) {
    if (!text.trim()) { offerOcr(); return; }
    // Inside the Android app write straight to the Android clipboard (reliable in the WebView).
    const br = bridge as any;
    if (br?.copyText) { try { br.copyText(text); toast(tr('copiedToast')); return; } catch { /* fall through */ } }
    try { await navigator.clipboard.writeText(text); toast(tr('copiedToast')); return; } catch { /* fall back */ }
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } }) as HTMLTextAreaElement;
    ta.value = text; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    toast(ok ? tr('copiedToast') : tr('copyManually'));
  }
  /** Shares plain text: Android share sheet (WhatsApp, Grok, ...) through the app, Web Share, or copy. */
  async function shareTextOut(text: string) {
    if (!text.trim()) { offerOcr(); return; }
    const br = bridge as any;
    if (br?.shareText) { try { br.shareText(text); return; } catch { /* fall through */ } }
    if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if ((e as Error).name === 'AbortError') return; } }
    await copyToClipboard(text);
  }
  async function allText(): Promise<string> {
    const parts: string[] = [];
    for (let i = 0; i < state.pages.length; i++) parts.push(await pageText(i));
    return parts.join('\n\n');
  }
  /** "Kopiraj stranicu": the text of the page on screen, straight to the clipboard. */
  async function copyCurrentPage() {
    await copyToClipboard(await pageText(currentPage()));
  }
  /** "Podijeli tekst": selected text (if any), this page, or the whole document. */
  async function shareTextDialog() {
    const selected = selInfo?.text || cleanText(getSelection()?.toString() ?? '');
    const opts: { value: 'sel' | 'page' | 'all'; label: string }[] = [];
    if (selected.trim()) opts.push({ value: 'sel', label: tr('shareSelected') });
    opts.push({ value: 'page', label: tr('shareThisPage') + ' ' + (currentPage() + 1) }, { value: 'all', label: tr('shareWholeDoc') });
    const pick = await choose(tr('shareText'), opts);
    if (!pick) return;
    await shareTextOut(pick === 'sel' ? selected : pick === 'page' ? await pageText(currentPage()) : await allText());
  }
  /** Scanned page without a text layer: explain and offer OCR. */
  function offerOcr() {
    const m = modal(tr('copyText'), h('div', { class: 'stack' },
      h('p', { 'data-testid': 'no-text-ocr' }, tr('offerOcr')),
      h('div', { class: 'row end' },
        h('button', { class: 'btn', onclick: () => m.close() }, tr('close')),
        h('button', { class: 'btn primary', 'data-testid': 'no-text-ocr-btn', onclick: async () => { m.close(); const t = await import('./pdftools-ui'); t.ocrDialog(ctxRef()); } }, tr('ocr')))));
  }
  let ctxCache: PdfCtx | null = null;
  const ctxRef = () => ctxCache!;

  // ---------- read aloud (device voices) ----------
  /** `get` is asked again when Play is pressed, so reading starts at the page that is open then. */
  function readText(text: string, get: () => Promise<string> = async () => text) {
    if (!text.trim()) { offerOcr(); return; }
    openReadAloudBar(root, async () => (await selectionForSpeech()) || (await get()), getLang());
  }
  async function toggleReadAloud() {
    if (isSpeaking()) { stopSpeaking(); return; }
    await docsReady();
    const current = currentPageSpeechReader(currentPage, i => pageSpeechText(i), i => {
      const ref = state.pages[i];
      if (!ref) return [];
      return [
        ref.key, ref.src, ref.index, ref.rot, docs[ref.src],
        ocrResults.get(ocrKeyOfRef(ref)),
        (state.annots[ref.key] ?? []).filter(a => a.kind === 'text').map(a => (a as any).text as string).join('\n'),
      ];
    });
    readText(await current(), current);
  }
  onSpeakingChange(on => { readBtn.textContent = on ? '⏹' : '🔊'; readBtn.title = on ? tr('stopReading') : tr('readAloud'); readBtn.classList.toggle('on', on); readerRead?.(on); });
  let readerRead: ((on: boolean) => void) | null = null;

  /** Rebuilds paragraphs from page text lines (joins wrapped lines and hyphenated words). */
  function reflow(text: string): string[] {
    const paras: string[] = [];
    let cur = '';
    for (const raw of text.split('\n')) {
      const line = raw.replace(/\s+/g, ' ').trim();
      if (!line) { if (cur) { paras.push(cur); cur = ''; } continue; }
      if (!cur) cur = line;
      else if (/[-\u00AD]$/.test(cur) && /^\p{Ll}/u.test(line)) cur = cur.replace(/[-\u00AD]$/, '') + line;
      else if (/[.!?:;]$/.test(cur) && /^[\p{Lu}\d•–\-]/u.test(line)) { paras.push(cur); cur = line; }
      else cur += ' ' + line;
    }
    if (cur) paras.push(cur);
    return paras;
  }

  /** "Prikaz za čitanje": the text of all pages in large, reflowed paragraphs (like Liquid Mode, on the device). */
  async function openReader() {
    const size = ((await kvGet<number>('readerSize').catch(() => undefined)) ?? 19) as number;
    let fs = size;
    const body = h('div', { class: 'reader-body', dir: 'auto', 'data-testid': 'reader-body' });
    body.style.fontSize = fs + 'px';
    const setFs = (d: number) => { fs = Math.max(13, Math.min(34, fs + d)); body.style.fontSize = fs + 'px'; kvSet('readerSize', fs).catch(() => undefined); };
    const rBtn = h('button', { class: 'vb-btn', 'data-testid': 'reader-read', title: tr('readAloud'), onclick: () => { if (isSpeaking()) stopSpeaking(); else { readText(body.innerText); root.querySelector('.tts-bar')?.classList.add('over'); } } }, isSpeaking() ? '⏹' : '🔊');
    readerRead = on => { rBtn.textContent = on ? '⏹' : '🔊'; };
    const close = () => { readerRead = null; const bar = root.querySelector('.tts-bar.over'); if (bar) { stopSpeaking(); bar.remove(); } wrap.remove(); unregisterReader(wrap); };
    const wrap = h('div', { class: 'reader' + (root.classList.contains('pdf-dark') ? ' dark' : ''), 'data-testid': 'reader', role: 'dialog' },
      h('div', { class: 'reader-head' },
        h('button', { class: 'vb-btn', 'aria-label': tr('close'), 'data-testid': 'reader-close', onclick: close }, '✕'),
        h('strong', { class: 'reader-title' }, api.meta.name),
        h('button', { class: 'vb-btn', title: tr('textSmaller'), 'aria-label': tr('textSmaller'), 'data-testid': 'reader-smaller', onclick: () => setFs(-2) }, 'A−'),
        h('button', { class: 'vb-btn', title: tr('textBigger'), 'aria-label': tr('textBigger'), 'data-testid': 'reader-bigger', onclick: () => setFs(2) }, 'A+'),
        h('button', { class: 'vb-btn', title: tr('readingMode'), onclick: () => wrap.classList.toggle('dark') }, '🌙'),
        rBtn),
      body);
    root.appendChild(wrap);
    registerReader(wrap, close);
    body.append(h('p', { class: 'muted' }, tr('loading')));
    const out: HTMLElement[] = [];
    let empty = true;
    for (let i = 0; i < state.pages.length; i++) {
      const paras = reflow(await pageSpeechText(i));
      if (paras.length) empty = false;
      if (state.pages.length > 1) out.push(h('div', { class: 'reader-page' }, tr('pageN', { n: i + 1 })));
      for (const p of paras) out.push(h('p', {}, p));
    }
    body.replaceChildren(...out);
    if (empty) body.append(h('p', { class: 'muted', 'data-testid': 'reader-empty' }, tr('offerOcr')));
  }

  // ---------- pinch to zoom (two fingers) ----------
  {
    let startDist = 0, ratio = 1, startZoom = 1, focus = { x: 0, y: 0 }, pinching = false;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    scroll.addEventListener('touchstart', (e: TouchEvent) => {
      if (e.touches.length !== 2 || tool !== 'view') return;
      pinching = true; startDist = dist(e.touches); ratio = 1; startZoom = zoomNum();
      const r = scroll.getBoundingClientRect();
      focus = { x: (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left, y: (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top };
      pagesWrap.style.transformOrigin = (focus.x + scroll.scrollLeft) + 'px ' + (focus.y + scroll.scrollTop) + 'px';
      getSelection()?.removeAllRanges();
    }, { passive: true });
    scroll.addEventListener('touchmove', (e: TouchEvent) => {
      if (!pinching || e.touches.length !== 2) return;
      e.preventDefault();
      ratio = Math.max(0.5 / startZoom, Math.min(4 / startZoom, dist(e.touches) / startDist));
      pagesWrap.style.transform = 'scale(' + ratio + ')';
    }, { passive: false });
    const end = async (e: TouchEvent) => {
      if (!pinching || e.touches.length >= 2) return;
      pinching = false;
      const r = ratio;
      if (Math.abs(r - 1) < 0.04) { pagesWrap.style.transform = ''; return; }
      const cx = focus.x + scroll.scrollLeft, cy = focus.y + scroll.scrollTop;
      const oldW = pagesWrap.scrollWidth || 1, oldH = pagesWrap.scrollHeight || 1;
      const target = startZoom * r;
      zoom = Math.abs(target - 1) < 0.04 ? 'width' : target;
      await layout();
      pagesWrap.style.transform = '';
      const kx = pagesWrap.scrollWidth / oldW, ky = pagesWrap.scrollHeight / oldH;
      scroll.scrollLeft = cx * kx - focus.x;
      scroll.scrollTop = cy * ky - focus.y;
    };
    scroll.addEventListener('touchend', end);
    scroll.addEventListener('touchcancel', end);
  }

  async function openCopyText() {
    let cur = currentPage();
    const area = h('textarea', { class: 'input copy-text', readonly: true, dir: 'auto', 'data-testid': 'copy-text-area', rows: 12 }) as HTMLTextAreaElement;
    const label = h('span', { class: 'muted', 'data-testid': 'copy-page-label' });
    const empty = h('p', { class: 'muted', 'data-testid': 'copy-no-text', style: { display: 'none' } }, tr('noTextInPdf'));
    const show = async () => {
      label.textContent = tr('pageOf', { n: cur + 1, total: state.pages.length });
      area.value = await pageText(cur);
      empty.style.display = area.value ? 'none' : '';
      (m.panel.querySelector('[data-testid=ocr-offer-row]') as HTMLElement).style.display = area.value ? 'none' : '';
    };
    const m = modal(tr('copyText'), h('div', { class: 'stack' },
      h('p', { class: 'muted', style: { margin: '0' } }, tr('selectTextHint')),
      h('div', { class: 'row' },
        h('button', { class: 'btn', 'data-testid': 'copy-prev', onclick: () => { cur = Math.max(0, cur - 1); show(); } }, '‹'),
        label,
        h('button', { class: 'btn', 'data-testid': 'copy-next', onclick: () => { cur = Math.min(state.pages.length - 1, cur + 1); show(); } }, '›')),
      area, empty,
      h('div', { class: 'row end', 'data-testid': 'ocr-offer-row', style: { display: 'none' } },
        h('button', { class: 'btn', 'data-testid': 'ocr-offer-btn', onclick: async () => { m.close(); const t = await import('./pdftools-ui'); t.ocrDialog(ctxRef()); } }, '🔠 ' + tr('ocr'))),
      h('div', { class: 'row end copy-text-actions' },
        h('button', { class: 'btn', 'data-testid': 'copy-select', onclick: () => { area.focus(); area.select(); area.setSelectionRange(0, area.value.length); } }, tr('selectAll')),
        h('button', { class: 'btn', 'data-testid': 'share-page', onclick: () => shareTextOut(area.value) }, '📤 ' + tr('shareText')),
        h('button', { class: 'btn', 'data-testid': 'copy-page', onclick: () => copyToClipboard(area.value) }, tr('copyPage')),
        h('button', { class: 'btn primary', 'data-testid': 'copy-all', onclick: async () => copyToClipboard(await allText()) }, tr('copyAll')))), { wide: true });
    await show();
  }

  // ---------- whole-document helpers shared with the tools panel ----------
  async function bakeAll(withAnnots = true): Promise<Uint8Array> {
    await ensureSrcBytes();
    const { loadFonts } = await import('../fonts');
    const f = await loadFonts();
    const annots = withAnnots ? state.annots : {};
    let bytes: Uint8Array = await savePdf({ srcs: state.srcs, pages: state.pages, pageKeys: state.pages.map(p => p.key), annots, fieldValues: {}, flatten: state.flatten, font: f.regular, rtlFont: f.arabic });
    // scanned pages recognised automatically: put the recognised text into the saved PDF too
    // (invisible, like a scanner's OCR), so the exported file is searchable and copyable everywhere.
    if (ocrResults.size) {
      const { addInvisibleText } = await import('../core/pdftools');
      for (let i = 0; i < state.pages.length; i++) {
        const res = ocrResults.get(ocrKeyOfRef(state.pages[i]));
        if (!res || !res.words.length) continue;
        try {
          // skip pages that already carry real text (e.g. a file saved before, with the text embedded)
          const ref = state.pages[i];
          const tc = await (await docs[ref.src].getPage(ref.index + 1)).getTextContent();
          if (textQuality((tc.items as any[]).map(it => typeof it.str === 'string' ? it.str : '').join(' ')) === 'ok') continue;
          bytes = await addInvisibleText(bytes, i, res.words, res.w, res.h, { regular: f.regular, arabic: f.arabic }, 0); } catch (e) { console.warn('OCR text not embedded', e); }
      }
    }
    return bytes;
  }
  /** Replaces the document with new bytes that have the same pages in the same order (annotations kept, optionally shifted). */
  async function replaceDoc(bytes: Uint8Array, shift?: (key: string, i: number) => [number, number] | null) {
    snap();
    if (shift) state.pages.forEach((p, i) => { const d = shift(p.key, i); if (d && state.annots[p.key]) state.annots[p.key] = state.annots[p.key].map(a => moveAnnot(a, d[0], d[1])); });
    state.srcs = [bytes];
    state.pages = state.pages.map((p, i) => ({ src: 0, index: i, rot: 0, key: p.key }));
    await loadDocs(); await refreshFields(); await layout(); save();
  }
  async function pageDims(i: number) {
    const ref = state.pages[i];
    const page = await docs[ref.src].getPage(ref.index + 1);
    const vp = page.getViewport({ scale: 1, rotation: (page.rotate + ref.rot) % 360 });
    return { dw: vp.width, dh: vp.height };
  }
  async function renderToCanvas(doc: pdfjs.PDFDocumentProxy, pageNo: number, scale: number, rotation?: number) {
    const page = await doc.getPage(pageNo);
    const vp = page.getViewport({ scale, rotation: ((rotation ?? 0) + page.rotate) % 360 });
    const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const x = c.getContext('2d')!; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await page.render({ canvas: c, canvasContext: x, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS } as any).promise;
    return c;
  }
  const ctx: PdfCtx = ctxCache = {
    state, name: () => api.meta.name, docs: () => docs, currentPage, snap, save: () => save(),
    reload: async () => { await loadDocs(); await refreshFields(); await layout(); updateRedactBanner(); },
    relayout: () => layout(), bakeAll, replaceDoc, addSrc, gcSrcs, pageDims, renderToCanvas,
    openCopyText: () => openCopyText(), goToPage, pendingRedactions,
    loadDocs, ensureSrcBytes, snapshot: cur, commitSnapshot: sn => pushUndo(cloneSnap(sn)),
    restoreSnapshot: async (sn, undoable) => { if (undoable) snap(); await restore(cloneSnap(sn)); },
  };
  async function openTools() { deselect(); const { openToolsPanel } = await import('./pdftools-ui'); openToolsPanel(ctx); }
  async function doPrint() { deselect(); const { printPdf } = await import('./pdftools-ui'); await printPdf(ctx); }

  async function doExport() {
    save.flush();
    if (pendingRedactions()) {
      const { applyRedactions } = await import('./pdftools-ui');
      if (!(await confirmBox(tr('applyRedactions'), tr('applyRedactionsBeforeExport', { n: pendingRedactions() }), tr('applyRedactions')))) return;
      if (!(await applyRedactions(ctx))) return;
    }
    const curTxt = await pageText(currentPage()).catch(() => '');
    confirmShareWithPiiCheck(curTxt, {
      onRedact: () => { setTool('redact'); toast('Alat za zacrnjivanje aktivan — označi osjetljive podatke.', 2600); },
      onCleanShare: () => exportFile(api.meta.name + '-cisto', 'pdf', async () => {
        const { stripPdfMetadata } = await import('../core/cleanmeta');
        return stripPdfMetadata(await bakeAll());
      }),
      onContinue: () => exportFile(api.meta.name, 'pdf', () => bakeAll()),
    });
  }

  const onResize = debounce(() => layout(), 250);
  window.addEventListener('resize', onResize);
  drawBottom();
  (async () => {
    try {
      await loadDocs();
      await layout();
      await refreshFields();
      if (fields.length) toast(tr('hasForm'), 3000);
      // Offline ZUGFeRD / Factur-X E-Invoice detection (skip large streamed PDFs)
      if (state.srcs?.[0] && state.srcs[0].byteLength < 15_000_000) {
        extractZugferdFromPdf(state.srcs[0]).then(inv => {
          if (!inv) return;
          const banner = h('div', { class: 'einvoice-banner', 'data-testid': 'zugferd-banner' },
            h('span', {}, '🧾 Detektovan e-račun (' + inv.standard + '): ' + inv.seller.name + (inv.grossAmount ? ' · ' + inv.grossAmount + ' ' + inv.currency : '')),
            h('button', { class: 'btn primary', onclick: () => openEInvoiceModal(inv, api.meta.name) }, 'Prikaži e-račun'),
          );
          scroll.before(banner);
        }).catch(() => undefined);
      }
      // Index first few pages for offline full-text search (skip huge streamed PDFs)
      if (!api.meta.id.startsWith('stream-')) {
        (async () => {
          const pagesMap: Record<number, string> = {};
          const parts: string[] = [];
          const maxP = Math.min(state.pages.length, 15);
          for (let i = 0; i < maxP; i++) {
            const pt = (await pageText(i).catch(() => '')).trim();
            if (pt) { pagesMap[i + 1] = pt; parts.push(pt); }
          }
          await indexDocument({ id: api.meta.id, title: api.meta.name, type: 'pdf', text: parts.join('\n'), pages: pagesMap });
          if (parts.length) upsertInboxFromDoc(api.meta.id, api.meta.name, parts.join('\n'));
        })().catch(() => undefined);
      }
    } catch (e) {
      console.error(e);
      scroll.replaceChildren(h('p', { class: 'error', style: { padding: '20px' } }, tr('pdfCannotShow', { msg: (e as Error).message })));
    }
  })();
  return () => {
    disposed = true; selBar.remove(); annotBar.remove(); aiCtrl.dispose(); closeAllOverlays(); root.querySelectorAll('.reader').forEach(r => r.remove()); stopSpeaking(); onSpeakingChange(null);
    document.removeEventListener('selectionchange', onSelChange);
    document.removeEventListener('pointerup', endSelecting); document.removeEventListener('pointercancel', endSelecting);
    views.forEach(v => v.textTask?.cancel()); save.flush(); io.disconnect(); window.removeEventListener('resize', onResize); tasks.forEach(t => t.destroy());
  };
}

/** Moves an annotation by dx, dy display points. */
export function moveAnnot(a: Annot, dx: number, dy: number): Annot {
  if (a.kind === 'ink') return { ...a, strokes: a.strokes.map(st => st.map(p => [p[0] + dx, p[1] + dy] as [number, number])) };
  if (a.kind === 'markup') return { ...a, rects: a.rects.map(r => [r[0] + dx, r[1] + dy, r[2], r[3]] as [number, number, number, number]) };
  return { ...a, x: a.x + dx, y: a.y + dy } as Annot;
}
