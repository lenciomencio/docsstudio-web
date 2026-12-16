import { t as tr } from '../i18n';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { h, s, debounce, modal, ask, toast, pickFile, confirmBox } from '../ui';
import { topbar } from './common';
import { exportFile } from '../share';
import type { EditorApi } from '../main';
import { Annot, PageRef, rotateAnnots, listFields, FieldInfo, savePdf } from '../core/pdfops';
import { newId, kvGet, kvSet } from '../store';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const asset = (p: string) => new URL(import.meta.env.BASE_URL + p, location.href).href;
const docOpts = (data: Uint8Array) => ({ data: data.slice(), wasmUrl: asset('pdfjs/wasm/'), standardFontDataUrl: asset('pdfjs/standard_fonts/'), cMapUrl: asset('pdfjs/cmaps/'), cMapPacked: true, iccUrl: asset('pdfjs/iccs/') });

type PRef = PageRef & { key: string };
interface State { srcs: Uint8Array[]; pages: PRef[]; annots: Record<string, Annot[]>; flatten?: boolean }
type Tool = 'view' | 'text' | 'ink' | 'highlight' | 'sign' | 'erase';

const COLORS = ['#111827', '#1d4ed8', '#dc2626', '#059669'];
const HL_COLORS = ['#facc15', '#4ade80', '#f472b6', '#60a5fa'];

export function mount(root: HTMLElement, state: State, api: EditorApi) {
  state.srcs = state.srcs.map(b => (b instanceof Uint8Array ? b : new Uint8Array(b as ArrayBuffer)));
  state.annots ??= {};
  let docs: pdfjs.PDFDocumentProxy[] = [];
  let tasks: pdfjs.PDFDocumentLoadingTask[] = [];
  let tool: Tool = 'view';
  let color = COLORS[1], hlColor = HL_COLORS[0];
  let pendingSig: string | null = null;
  let selectedId: string | null = null;
  let disposed = false;
  const undoStack: string[] = [];
  const snap = () => { undoStack.push(JSON.stringify(state.annots)); if (undoStack.length > 50) undoStack.shift(); };
  const save = debounce(() => api.persist(state), 400);

  const scroll = h('div', { class: 'pdf-scroll', 'data-testid': 'pdf-scroll' });
  const banner = h('div', { class: 'banner', style: { display: 'none' } });
  const bottom = h('div', { class: 'bottombar' });
  const formBtn = h('button', { class: 'icon-btn', title: tr('form'), 'aria-label': tr('fillForm'), 'data-testid': 'form-btn', style: { display: 'none' }, onclick: () => openForm() }, '📝');
  const copyBtn = h('button', { class: 'icon-btn', title: tr('copyText'), 'aria-label': tr('copyText'), 'data-testid': 'copy-text-btn', onclick: () => openCopyText() }, '📋');
  const pagesBtn = h('button', { class: 'icon-btn', title: tr('pages'), 'aria-label': tr('pages'), 'data-testid': 'pages-btn', onclick: () => openPages() }, '🗂');
  const exportBtn = h('button', { class: 'btn primary', 'data-testid': 'export', style: { minHeight: '38px', padding: '0 12px' }, onclick: () => doExport() }, tr('saveExport'));
  root.append(topbar(api, [formBtn, copyBtn, pagesBtn, exportBtn]), banner, scroll, bottom);

  interface PageView { ref: PRef; el: HTMLElement; canvas: HTMLCanvasElement; svg: SVGSVGElement; text: HTMLElement; dw: number; dh: number; rendered: number; textRendered: number; task?: pdfjs.RenderTask; textTask?: pdfjs.TextLayer }
  let views: PageView[] = [];
  const io = new IntersectionObserver(entries => { for (const en of entries) if (en.isIntersecting) { const v = views.find(x => x.el === en.target); if (v) renderPage(v); } }, { root: scroll, rootMargin: '800px 0px' });

  async function loadDocs() {
    for (const t of tasks) t.destroy();
    tasks = state.srcs.map(b => pdfjs.getDocument(docOpts(b)));
    docs = await Promise.all(tasks.map(t => t.promise));
  }

  async function layout() {
    io.disconnect();
    const width = Math.min(scroll.clientWidth - 16, 900);
    views = [];
    const els: HTMLElement[] = [];
    for (let i = 0; i < state.pages.length; i++) {
      const ref = state.pages[i];
      const page = await docs[ref.src].getPage(ref.index + 1);
      const vp = page.getViewport({ scale: 1, rotation: (page.rotate + ref.rot) % 360 });
      const dw = vp.width, dh = vp.height;
      const el = h('div', { class: 'pdf-page', 'data-page': i, style: { width: width + 'px', height: (width * dh / dw) + 'px' } });
      const canvas = h('canvas');
      const svg = s('svg', { class: 'overlay', viewBox: '0 0 ' + dw + ' ' + dh, preserveAspectRatio: 'none' });
      // transparent, selectable text over the rendered page (pdf.js text layer)
      const text = h('div', { class: 'textLayer', 'data-testid': 'text-layer' });
      el.append(canvas, text, svg, h('span', { class: 'pnum' }, (i + 1) + ' / ' + state.pages.length));
      const v: PageView = { ref, el, canvas, svg, text, dw, dh, rendered: 0, textRendered: 0 };
      views.push(v); els.push(el);
      bindOverlay(v);
      drawAnnots(v);
    }
    scroll.replaceChildren(...els);
    views.forEach(v => io.observe(v.el));
  }

  async function renderPage(v: PageView) {
    const cssW = v.el.clientWidth;
    if (v.rendered === cssW || disposed) return;
    v.rendered = cssW;
    const page = await docs[v.ref.src].getPage(v.ref.index + 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let scale = (cssW / v.dw) * dpr;
    const maxPx = 5_000_000;
    if (v.dw * v.dh * scale * scale > maxPx) scale = Math.sqrt(maxPx / (v.dw * v.dh));
    const vp = page.getViewport({ scale, rotation: (page.rotate + v.ref.rot) % 360 });
    v.canvas.width = Math.floor(vp.width); v.canvas.height = Math.floor(vp.height);
    v.task?.cancel();
    v.task = page.render({ canvas: v.canvas, canvasContext: v.canvas.getContext('2d')!, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE } as any);
    try { await v.task.promise; } catch { /* cancelled */ }
    renderText(v).catch(e => console.error(e));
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
  }
  const endSelecting = () => { for (const v of views) { v.text.classList.remove('selecting'); const e = v.text.querySelector<HTMLElement>('.endOfContent'); if (e) { e.style.width = ''; e.style.height = ''; } } };
  document.addEventListener('pointerup', endSelecting);
  document.addEventListener('pointercancel', endSelecting);

  // ---------- annotations ----------
  function drawAnnots(v: PageView) {
    root.classList.toggle("drawing", tool !== "view" || !!selectedId);
    const list = state.annots[v.ref.key] ?? [];
    v.svg.replaceChildren();
    for (const a of list) {
      let node: SVGElement;
      if (a.kind === 'highlight') node = s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: a.color, 'fill-opacity': 0.35 });
      else if (a.kind === 'ink') node = s('path', { d: a.strokes.map(st => 'M' + st.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L')).join(' '), fill: 'none', stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      else if (a.kind === 'image') node = s('image', { href: a.src, x: a.x, y: a.y, width: a.w, height: a.h, preserveAspectRatio: 'none' });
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
        if (a.kind === 'image' || a.kind === 'highlight' || a.kind === 'text') {
          const r = Math.max(7, v.dw / 40);
          v.svg.appendChild(s('circle', { class: 'handle', cx: bb.x + bb.w + 2, cy: bb.y + bb.h + 2, r, 'data-handle': a.id }));
        }
      }
    }
  }
  function bbox(a: Annot) {
    if (a.kind === 'ink') { const xs = a.strokes.flat().map(p => p[0]), ys = a.strokes.flat().map(p => p[1]); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }
    if (a.kind === 'text') { const lines = a.text.split('\n'); return { x: a.x, y: a.y, w: Math.max(...lines.map(l => l.length)) * a.size * 0.58, h: a.size * 1.2 * lines.length }; }
    return { x: a.x, y: a.y, w: a.w, h: a.h };
  }
  const add = (v: PageView, a: Annot) => { snap(); (state.annots[v.ref.key] ??= []).push(a); drawAnnots(v); save(); };

  function bindOverlay(v: PageView) {
    const pt = (e: PointerEvent): [number, number] => { const r = v.svg.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * v.dw, ((e.clientY - r.top) / r.height) * v.dh]; };
    v.svg.addEventListener('pointerdown', async e => {
      const [x, y] = pt(e);
      const target = (e.target as Element).closest('[data-id],[data-handle]');
      const list = (state.annots[v.ref.key] ??= []);
      if (tool === 'erase') {
        if (target) { snap(); state.annots[v.ref.key] = list.filter(a => a.id !== target.getAttribute('data-id')); drawAnnots(v); save(); }
        return;
      }
      if (tool === 'view') {
        if (!target) { if (selectedId) { selectedId = null; views.forEach(drawAnnots); } return; }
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
          if (!moved) { undoStack.push(JSON.stringify(state.annots)); moved = true; }
          const o = JSON.parse(start) as Annot;
          if (resizing) {
            if (o.kind === 'image') { const nw = Math.max(20, o.w + dx); a.kind === 'image' && (a.w = nw, a.h = nw * o.h / o.w); }
            else if (o.kind === 'highlight' && a.kind === 'highlight') { a.w = Math.max(8, o.w + dx); a.h = Math.max(6, o.h + dy); }
            else if (o.kind === 'text' && a.kind === 'text') { a.size = Math.max(6, Math.min(96, o.size + dy / 2)); }
          } else if (a.kind === 'ink' && o.kind === 'ink') a.strokes = o.strokes.map(st => st.map(p => [p[0] + dx, p[1] + dy] as [number, number]));
          else if (a.kind !== 'ink' && o.kind !== 'ink') { a.x = o.x + dx; a.y = o.y + dy; }
          drawAnnots(v);
        };
        const upf = async () => {
          v.svg.removeEventListener('pointermove', mv); v.svg.removeEventListener('pointerup', upf); v.svg.removeEventListener('pointercancel', upf);
          if (moved) save();
          else if (a.kind === 'text') { const t = await ask(tr('editText'), { value: a.text, multiline: true, ok: tr('save') }); if (t !== null) { snap(); if (t.trim()) a.text = t; else state.annots[v.ref.key] = list.filter(q => q !== a); drawAnnots(v); save(); } }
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
      } else if (tool === 'highlight') {
        const rect = s('rect', { x, y, width: 0, height: 0, fill: hlColor, 'fill-opacity': 0.35 });
        v.svg.appendChild(rect);
        let x2 = x, y2 = y;
        const mv = (m: PointerEvent) => { [x2, y2] = pt(m); rect.setAttribute('x', String(Math.min(x, x2))); rect.setAttribute('y', String(Math.min(y, y2))); rect.setAttribute('width', String(Math.abs(x2 - x))); rect.setAttribute('height', String(Math.abs(y2 - y))); };
        const upf = () => {
          v.svg.removeEventListener('pointermove', mv); v.svg.removeEventListener('pointerup', upf); v.svg.removeEventListener('pointercancel', upf);
          let bx = Math.min(x, x2), by = Math.min(y, y2), bw = Math.abs(x2 - x), bh = Math.abs(y2 - y);
          if (bw < 6 && bh < 6) { bw = v.dw * 0.25; bh = v.dw * 0.025; bx = x - bw / 2; by = y - bh / 2; }
          else if (bh < v.dw * 0.012) { bh = v.dw * 0.022; by = (y + y2) / 2 - bh / 2; }
          add(v, { id: newId(), kind: 'highlight', x: bx, y: by, w: bw, h: bh, color: hlColor });
        };
        v.svg.addEventListener('pointermove', mv); v.svg.addEventListener('pointerup', upf); v.svg.addEventListener('pointercancel', upf);
      }
    });
  }

  // ---------- tools ----------
  const toolDefs: { t: Tool; icon: string; label: string }[] = [
    { t: 'view', icon: '👆', label: tr('toolView') }, { t: 'text', icon: '🔤', label: tr('toolText') }, { t: 'ink', icon: '✏️', label: tr('toolInk') },
    { t: 'highlight', icon: '🖍', label: tr('toolHighlight') }, { t: 'sign', icon: '✍️', label: tr('toolSign') }, { t: 'erase', icon: '🧽', label: tr('toolErase') },
  ];
  function setTool(t: Tool) {
    tool = t;
    if (t !== 'view') selectedId = null;
    root.classList.toggle('drawing', t !== 'view');
    const msg: Partial<Record<Tool, string>> = { text: tr('hintText'), ink: tr('hintInk'), highlight: tr('hintHighlight'), sign: pendingSig ? tr('hintSign') : '', erase: tr('hintErase') };
    banner.textContent = msg[t] ?? ''; banner.style.display = msg[t] ? '' : 'none';
    drawBottom(); views.forEach(drawAnnots);
  }
  function drawBottom() {
    const colorList = tool === 'highlight' ? HL_COLORS : COLORS;
    const curColor = tool === 'highlight' ? hlColor : color;
    bottom.replaceChildren(
      ...toolDefs.map(d => h('button', { class: 'tool' + (tool === d.t ? ' on' : ''), 'data-testid': 'tool-' + d.t, onclick: () => { if (d.t === 'sign') openSignature(); else setTool(d.t); } }, h('span', {}, d.icon), d.label)),
      h('button', { class: 'tool', 'aria-label': tr('color'), onclick: () => {
        const i = (colorList.indexOf(curColor) + 1) % colorList.length;
        if (tool === 'highlight') hlColor = colorList[i]; else color = colorList[i];
        drawBottom();
      } }, h('span', {}, h('i', { class: 'color-dot', style: { display: 'inline-block', background: curColor } })), tr('color')),
      h('button', { class: 'tool', 'data-testid': 'undo', onclick: () => { const st = undoStack.pop(); if (!st) { toast(tr('nothingToUndo')); return; } state.annots = JSON.parse(st); views.forEach(drawAnnots); save(); } }, h('span', {}, '↶'), tr('undo')),
    );
  }

  // ---------- signature ----------
  async function openSignature() {
    const saved: string[] = (await kvGet<string[]>('signatures')) ?? [];
    const canvas = h('canvas', { class: 'sig-pad', 'data-testid': 'sig-pad' }) as HTMLCanvasElement;
    let drawn = false;
    const list = h('div', { class: 'sig-list' });
    const renderSaved = () => list.replaceChildren(...saved.map((src, i) => h('div', { class: 'row' },
      h('button', { class: 'sig-item', 'aria-label': tr('useSavedSignature'), onclick: () => { use(src); } }, h('img', { src, alt: tr('toolSign') })),
      h('button', { class: 'icon-btn', 'aria-label': tr('deleteSignature'), onclick: async () => { saved.splice(i, 1); await kvSet('signatures', saved); renderSaved(); } }, '🗑'))));
    renderSaved();
    const use = (src: string) => { pendingSig = src; m.close(); setTool('sign'); };
    const m = modal(tr('toolSign'), h('div', { class: 'stack' },
      saved.length ? h('div', { class: 'stack' }, h('strong', {}, tr('savedSignatures')), list) : null,
      h('strong', {}, tr('drawSignature')),
      canvas,
      h('div', { class: 'row end' },
        h('button', { class: 'btn', onclick: () => { const c = canvas.getContext('2d')!; c.clearRect(0, 0, canvas.width, canvas.height); drawn = false; } }, tr('clear')),
        h('button', { class: 'btn primary', 'data-testid': 'sig-use', onclick: async () => {
          if (!drawn) { toast(tr('drawFirst')); return; }
          const src = trimCanvas(canvas);
          if (!saved.includes(src)) { saved.unshift(src); await kvSet('signatures', saved.slice(0, 5)); }
          use(src);
        } }, tr('useSignature')))));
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
  function trimCanvas(c: HTMLCanvasElement): string {
    const ctx = c.getContext('2d')!;
    const { width, height } = c;
    const data = ctx.getImageData(0, 0, width, height).data;
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const pad = 8; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
    const out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d')!.drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }

  // ---------- forms ----------
  let fields: FieldInfo[] = [];
  async function refreshFields() {
    fields = await listFields(state.srcs);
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
  async function openPages() {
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
        const rot = (dir: 90 | -90) => { const v = views.find(x => x.ref.key === ref.key); const dw = v?.dw ?? vp0.width, dh = v?.dh ?? vp0.height; state.annots[ref.key] = rotateAnnots(state.annots[ref.key] ?? [], dw, dh, dir); ref.rot = (ref.rot + dir + 360) % 360; changed(); };
        const mv = (d: number) => { const j = i + d; if (j < 0 || j >= state.pages.length) return; const [p] = state.pages.splice(i, 1); state.pages.splice(j, 0, p); changed(); };
        cards.push(h('div', { class: 'page-card' }, c, h('small', {}, tr('pageN', { n: i + 1 })),
          h('div', { class: 'row' },
            h('button', { class: 'icon-btn', 'aria-label': tr('rotateLeft'), onclick: () => rot(-90) }, '⟲'),
            h('button', { class: 'icon-btn', 'aria-label': tr('rotateRight'), 'data-testid': 'rot-' + i, onclick: () => rot(90) }, '⟳'),
            h('button', { class: 'icon-btn', 'aria-label': tr('moveEarlier'), onclick: () => mv(-1) }, '◀'),
            h('button', { class: 'icon-btn', 'aria-label': tr('moveLater'), 'data-testid': 'move-down-' + i, onclick: () => mv(1) }, '▶'),
            h('button', { class: 'icon-btn', 'aria-label': tr('deletePage'), 'data-testid': 'del-page-' + i, onclick: async () => {
              if (state.pages.length === 1) { toast(tr('needOnePage')); return; }
              if (await confirmBox(tr('deletePage'), tr('deletePageText', { n: i + 1 }))) { state.pages.splice(i, 1); changed(); }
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
          for (const f of files) {
            const b = new Uint8Array(await f.arrayBuffer());
            try {
              const t = pdfjs.getDocument(docOpts(b)); tasks.push(t); const d = await t.promise;
              const si = state.srcs.length;
              state.srcs.push(b); docs.push(d);
              for (let i = 0; i < d.numPages; i++) state.pages.push({ src: si, index: i, rot: 0, key: newId() });
              toast(tr('merged', { name: f.name, n: d.numPages }));
            } catch (e) { toast(tr('cannotOpenNamed', { name: f.name })); }
          }
          await refreshFields();
          changed();
        } }, tr('mergePdf')),
        h('button', { class: 'btn primary', onclick: () => m.close() }, tr('doneBtn'))),
      grid), { wide: true, onClose: () => { if (dirty) layout(); } });
    redraw();
  }

  /** Text of one page in reading order, including text boxes added in the editor. */
  async function pageText(i: number): Promise<string> {
    const ref = state.pages[i];
    const page = await docs[ref.src].getPage(ref.index + 1);
    const tc = await page.getTextContent();
    let out = '';
    for (const it of tc.items as any[]) {
      if (typeof it.str !== 'string') continue;
      out += cleanText(it.str);
      if (it.hasEOL) out += '\n';
    }
    const added = (state.annots[ref.key] ?? []).filter(a => a.kind === 'text').map(a => (a as any).text as string);
    return [out.trim(), ...added].filter(Boolean).join('\n');
  }
  async function copyToClipboard(text: string) {
    try { await navigator.clipboard.writeText(text); toast(tr('copiedToast')); return; } catch { /* fall back */ }
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } }) as HTMLTextAreaElement;
    ta.value = text; document.body.appendChild(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    toast(ok ? tr('copiedToast') : tr('copyManually'));
  }
  async function openCopyText() {
    const visible = (() => { const r = scroll.getBoundingClientRect(); return views.findIndex(v => v.el.getBoundingClientRect().bottom > r.top + 40); })();
    let cur = Math.max(0, visible);
    const area = h('textarea', { class: 'input copy-text', readonly: true, dir: 'auto', 'data-testid': 'copy-text-area', rows: 12 }) as HTMLTextAreaElement;
    const label = h('span', { class: 'muted', 'data-testid': 'copy-page-label' });
    const empty = h('p', { class: 'muted', 'data-testid': 'copy-no-text', style: { display: 'none' } }, tr('noTextInPdf'));
    const show = async () => {
      label.textContent = tr('pageOf', { n: cur + 1, total: state.pages.length });
      area.value = await pageText(cur);
      empty.style.display = area.value ? 'none' : '';
    };
    const allText = async () => { const parts: string[] = []; for (let i = 0; i < state.pages.length; i++) parts.push(await pageText(i)); return parts.join('\n\n'); };
    const m = modal(tr('copyText'), h('div', { class: 'stack' },
      h('p', { class: 'muted', style: { margin: '0' } }, tr('selectTextHint')),
      h('div', { class: 'row' },
        h('button', { class: 'btn', 'data-testid': 'copy-prev', onclick: () => { cur = Math.max(0, cur - 1); show(); } }, '‹'),
        label,
        h('button', { class: 'btn', 'data-testid': 'copy-next', onclick: () => { cur = Math.min(state.pages.length - 1, cur + 1); show(); } }, '›')),
      area, empty,
      h('div', { class: 'row end' },
        h('button', { class: 'btn', 'data-testid': 'copy-select', onclick: () => { area.focus(); area.select(); area.setSelectionRange(0, area.value.length); } }, tr('selectAll')),
        h('button', { class: 'btn', 'data-testid': 'copy-page', onclick: () => copyToClipboard(area.value) }, tr('copyPage')),
        h('button', { class: 'btn primary', 'data-testid': 'copy-all', onclick: async () => copyToClipboard(await allText()) }, tr('copyAll')))), { wide: true });
    await show();
  }

  async function doExport() {
    save.flush();
    exportFile(api.meta.name, 'pdf', async () => {
      const { loadFonts } = await import('../fonts');
      const font = (await loadFonts()).regular;
      return savePdf({ srcs: state.srcs, pages: state.pages, pageKeys: state.pages.map(p => p.key), annots: state.annots, fieldValues: {}, flatten: state.flatten, font, rtlFont: (await loadFonts()).arabic });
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
    } catch (e) {
      console.error(e);
      scroll.replaceChildren(h('p', { class: 'error', style: { padding: '20px' } }, tr('pdfCannotShow', { msg: (e as Error).message })));
    }
  })();
  return () => { disposed = true; document.removeEventListener('pointerup', endSelecting); document.removeEventListener('pointercancel', endSelecting); views.forEach(v => v.textTask?.cancel()); save.flush(); io.disconnect(); window.removeEventListener('resize', onResize); tasks.forEach(t => t.destroy()); };
}
