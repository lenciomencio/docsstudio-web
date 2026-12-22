import { t, getLang } from '../i18n';
import { h, debounce, choose, confirmBox, pickFile, readAsDataURL, loadImageScaled, toast } from '../ui';
import { topbar, tb } from './common';
import { exportFile, printPdfBytes, safeName, MIME } from '../share';
import { attachAiControls } from '../ai/panel';
import type { EditorApi } from '../main';
import { Pres, PSlide, PElement, newSlide, uid, presToPptx } from '../core/pptmodel';

export function renderSlide(slide: PSlide, pres: Pres, widthPx: number, opts: { edit?: boolean; selected?: string | null } = {}): HTMLElement {
  const k = widthPx / pres.w; // px per inch
  const el = h('div', { class: 'slide' + (opts.edit ? ' edit' : ''), style: { width: widthPx + 'px', height: (pres.h * k) + 'px', background: slide.bg || '#fff' } });
  for (const e of slide.elements) {
    const box = h('div', { dir: 'auto', class: 'el ' + e.type + (opts.selected === e.id ? ' selected' : ''), 'data-id': e.id, style: { left: e.x * k + 'px', top: e.y * k + 'px', width: e.w * k + 'px', height: e.h * k + 'px' } });
    if (e.type === 'text') {
      Object.assign(box.style, { fontSize: ((e.fontSize ?? 18) * k / 72) + 'px', fontWeight: e.bold ? '700' : '400', fontStyle: e.italic ? 'italic' : 'normal', color: e.color ?? '#000', textAlign: e.align ?? 'left' });
      box.textContent = e.text ?? '';
    } else if (e.src) box.appendChild(h('img', { src: e.src, alt: '', draggable: 'false' }));
    el.appendChild(box);
  }
  return el;
}

export function mount(root: HTMLElement, pres: Pres, api: EditorApi) {
  if (!pres.slides?.length) pres.slides = [newSlide(pres.w, pres.h, 'title')];
  let cur = 0;
  let selected: string | null = null;
  let editingText = false;
  const save = debounce(() => api.persist(pres), 500);
  const undoStack: string[] = [];
  const snap = () => { undoStack.push(JSON.stringify(pres.slides)); if (undoStack.length > 40) undoStack.shift(); };
  const slide = () => pres.slides[cur];
  const selEl = () => slide().elements.find(e => e.id === selected);

  const main = h('div', { class: 'ppt-main' });
  main.addEventListener('pointerdown', ev => { if (!(ev.target as HTMLElement).closest('.slide') && selected) { (document.activeElement as HTMLElement)?.blur?.(); finishText(); selected = null; refresh(); } });
  const elBar = h('div', { class: 'toolbar' });
  const thumbs = h('div', { class: 'thumbs', 'data-testid': 'thumbs' });

  const stageWidth = () => Math.min(main.clientWidth - 20 || 360, 960);

  function draw() {
    const w = stageWidth();
    const st = renderSlide(slide(), pres, w, { edit: true, selected });
    st.setAttribute('data-testid', 'stage');
    const k = w / pres.w;
    st.addEventListener('pointerdown', ev => {
      const target = (ev.target as HTMLElement).closest('.el') as HTMLElement | null;
      if (editingText && target?.querySelector('[contenteditable]')) return;
      if (!target) { if (selected) { selected = null; finishText(); draw(); drawBar(); } return; }
      const id = target.dataset.id!;
      const e = slide().elements.find(x => x.id === id)!;
      if (selected !== id) { finishText(); selected = id; draw(); drawBar(); return; }
      // drag / resize the selected element
      const isResize = (ev.target as HTMLElement).classList.contains('rs');
      ev.preventDefault();
      const sx = ev.clientX, sy = ev.clientY, ox = e.x, oy = e.y, ow = e.w, oh = e.h;
      let moved = false;
      const node = st.querySelector('[data-id="' + id + '"]') as HTMLElement;
      const move = (m: PointerEvent) => {
        const dx = (m.clientX - sx) / k, dy = (m.clientY - sy) / k;
        if (!moved && Math.hypot(dx * k, dy * k) < 4) return;
        if (!moved) { snap(); moved = true; }
        if (isResize) { e.w = Math.max(0.3, ow + dx); e.h = Math.max(0.25, e.type === 'image' && !m.shiftKey ? (ow + dx) * (oh / ow) : oh + dy); }
        else { e.x = Math.min(Math.max(-e.w + 0.2, ox + dx), pres.w - 0.2); e.y = Math.min(Math.max(-e.h + 0.2, oy + dy), pres.h - 0.2); }
        Object.assign(node.style, { left: e.x * k + 'px', top: e.y * k + 'px', width: e.w * k + 'px', height: e.h * k + 'px' });
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        if (moved) { save(); drawThumbs(); }
        else if (e.type === 'text') startText(node, e);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
    if (selected) { const node = st.querySelector('[data-id="' + selected + '"]'); node?.appendChild(h('div', { class: 'rs', 'aria-label': t('resize') })); }
    main.replaceChildren(st, h('div', { class: 'status' }, t('slideOf', { n: cur + 1, total: pres.slides.length }) + (selected ? t('pptHintSelected') : t('pptHintNone'))));
  }

  function startText(node: HTMLElement, e: PElement) {
    editingText = true;
    node.textContent = '';
    const ed = h('div', { contenteditable: 'true', style: { width: '100%', height: '100%', whiteSpace: 'pre-wrap' }, dir: 'auto', 'data-testid': 'text-edit' });
    ed.innerText = e.text ?? '';
    node.appendChild(ed);
    node.style.overflow = 'visible';
    ed.focus();
    const r = document.createRange(); r.selectNodeContents(ed); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r);
    ed.addEventListener('input', () => { e.text = ed.innerText.replace(/\n$/, ''); save(); });
    ed.addEventListener('blur', () => setTimeout(() => { if (editingText && !node.contains(document.activeElement)) { finishText(); draw(); drawThumbs(); } }, 0));
    snap();
  }
  function finishText() { if (editingText) { editingText = false; save(); } }

  function drawBar() {
    const e = selEl();
    const items: HTMLElement[] = [];
    if (!e) {
      items.push(
        tb('↶', t('undo'), undo),
        tb(t('addTextBtn'), t('addText'), () => { snap(); const ne: PElement = { id: uid(), type: 'text', x: 1, y: 1.5, w: pres.w - 2, h: 1, text: t('newText'), fontSize: 24, color: '#1f2937', align: getLang() === 'ar' ? 'right' : 'left' }; slide().elements.push(ne); selected = ne.id; refresh(); }, { 'data-testid': 'add-text' }),
        tb(t('addImageBtn'), t('addImage'), addImage, { 'data-testid': 'add-image' }),
        colorBtn(t('background'), slide().bg, v => { snap(); slide().bg = v; refresh(); }),
        h('span', { class: 'sep' }),
        tb(t('addSlideBtn'), t('newSlide'), addSlide, { 'data-testid': 'add-slide' }),
        tb('⧉', t('duplicateSlide'), () => { snap(); const c: PSlide = JSON.parse(JSON.stringify(slide())); c.id = uid(); c.elements.forEach(x => x.id = uid()); pres.slides.splice(cur + 1, 0, c); cur++; refresh(); }),
        tb('◀', t('moveSlideLeft'), () => moveSlide(-1)), tb('▶', t('moveSlideRight'), () => moveSlide(1)),
        tb('🗑', t('deleteSlide'), async () => {
          if (pres.slides.length === 1) { toast(t('needOneSlide')); return; }
          if (await confirmBox(t('deleteSlide'), t('deleteSlideText', { n: cur + 1 }))) { snap(); pres.slides.splice(cur, 1); cur = Math.min(cur, pres.slides.length - 1); selected = null; refresh(); }
        }, { 'data-testid': 'del-slide' }),
      );
    } else {
      items.push(tb(t('done'), t('finish'), () => { selected = null; finishText(); refresh(); }));
      if (e.type === 'text') {
        items.push(
          tb('A−', t('smallerFont'), () => { snap(); e.fontSize = Math.max(8, (e.fontSize ?? 18) - 2); refresh(); }),
          h('span', { class: 'tb', style: { display: 'grid', placeItems: 'center', minWidth: '34px' } }, String(e.fontSize ?? 18)),
          tb('A+', t('largerFont'), () => { snap(); e.fontSize = Math.min(120, (e.fontSize ?? 18) + 2); refresh(); }),
          tb('B', t('bold'), () => { snap(); e.bold = !e.bold; refresh(); }, { class: 'tb' + (e.bold ? ' on' : ''), style: { fontWeight: '800' } }),
          tb('I', t('italic'), () => { snap(); e.italic = !e.italic; refresh(); }, { class: 'tb' + (e.italic ? ' on' : ''), style: { fontStyle: 'italic' } }),
          tb(e.align === 'center' ? '↔︎' : e.align === 'right' ? '➡︎' : '⬅︎', t('alignment'), () => { snap(); e.align = e.align === 'left' || !e.align ? 'center' : e.align === 'center' ? 'right' : 'left'; refresh(); }),
          colorBtn(t('color'), e.color ?? '#000000', v => { snap(); e.color = v; refresh(); }),
          tb(t('editTextBtn'), t('editText'), () => { const node = main.querySelector('[data-id="' + e.id + '"]') as HTMLElement; if (node) startText(node, e); }),
        );
      }
      items.push(
        tb('⤒', t('bringFront'), () => { snap(); const a = slide().elements; a.push(a.splice(a.indexOf(e), 1)[0]); refresh(); }),
        tb('⤓', t('sendBack'), () => { snap(); const a = slide().elements; a.unshift(a.splice(a.indexOf(e), 1)[0]); refresh(); }),
        tb('🗑', t('deleteElement'), () => { snap(); slide().elements = slide().elements.filter(x => x !== e); selected = null; refresh(); }, { 'data-testid': 'del-el' }),
      );
    }
    elBar.replaceChildren(...items);
  }
  function colorBtn(label: string, value: string, onChange: (v: string) => void) {
    const input = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff', 'aria-label': label }) as HTMLInputElement;
    input.addEventListener('change', () => onChange(input.value));
    return h('label', { class: 'tb', style: { display: 'flex', alignItems: 'center', gap: '4px' } }, label, input);
  }

  function drawThumbs() {
    const tw = 112;
    thumbs.replaceChildren(...pres.slides.map((s, i) => h('button', { class: 'thumb' + (i === cur ? ' on' : ''), 'aria-label': t('slideN', { n: i + 1 }), onclick: () => { finishText(); cur = i; selected = null; refresh(); } },
      h('span', { class: 'n' }, String(i + 1)), renderSlide(s, pres, tw))),
      h('button', { class: 'thumb', 'aria-label': t('newSlide'), onclick: addSlide, style: { width: tw + 'px', height: (tw * pres.h / pres.w) + 'px', background: 'var(--bg)', border: '2px dashed var(--line)', fontSize: '24px' } }, '+'));
    (thumbs.children[cur] as HTMLElement)?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
  function refresh() { draw(); drawBar(); drawThumbs(); save(); }
  function undo() { const s = undoStack.pop(); if (!s) { toast(t('nothingToUndo')); return; } pres.slides = JSON.parse(s); cur = Math.min(cur, pres.slides.length - 1); selected = null; refresh(); }
  function moveSlide(d: number) { const j = cur + d; if (j < 0 || j >= pres.slides.length) return; snap(); const [s] = pres.slides.splice(cur, 1); pres.slides.splice(j, 0, s); cur = j; refresh(); }
  async function addSlide() {
    const l = await choose(t('newSlide'), [{ value: 'content', label: t('layoutContent') }, { value: 'title', label: t('layoutTitle') }, { value: 'blank', label: t('layoutBlank') }]);
    if (!l) return;
    snap(); const ns = newSlide(pres.w, pres.h, l as any, { title: t('slideTitleText'), subtitle: t('slideSubtitleText'), heading: t('slideHeadingText'), body: t('slideBodyText') }); ns.bg = slide().bg; pres.slides.splice(cur + 1, 0, ns); cur++; selected = null; refresh();
  }
  async function addImage() {
    const [f] = await pickFile('image/*');
    if (!f) return;
    const { url, w, h: ih } = await loadImageScaled(await readAsDataURL(f), 1600);
    snap();
    let iw = pres.w * 0.5, hh = iw * ih / w;
    if (hh > pres.h * 0.7) { hh = pres.h * 0.7; iw = hh * w / ih; }
    const ne: PElement = { id: uid(), type: 'image', x: (pres.w - iw) / 2, y: (pres.h - hh) / 2, w: iw, h: hh, src: url };
    slide().elements.push(ne); selected = ne.id; refresh();
  }

  function present(start = cur) {
    let i = start;
    const wrap = h('div', { class: 'present', 'data-testid': 'present' });
    const counter = h('div', { class: 'counter' });
    const show = () => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const w = Math.min(vw, vh * pres.w / pres.h);
      wrap.querySelector('.slide')?.remove();
      wrap.prepend(renderSlide(pres.slides[i], pres, w));
      counter.textContent = (i + 1) + ' / ' + pres.slides.length;
    };
    const close = () => { wrap.remove(); window.removeEventListener('keydown', key); window.removeEventListener('resize', show); try { if (document.fullscreenElement) document.exitFullscreen(); } catch { /* */ } };
    const go = (d: number) => { const j = i + d; if (j < 0) return; if (j >= pres.slides.length) { close(); return; } i = j; show(); };
    const key = (e: KeyboardEvent) => { if (['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'Enter'].includes(e.key)) go(1); else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) go(-1); else if (e.key === 'Escape') close(); };
    let sx = 0, sy = 0;
    wrap.addEventListener('pointerdown', e => { sx = e.clientX; sy = e.clientY; });
    wrap.addEventListener('pointerup', e => {
      if ((e.target as HTMLElement).closest('.close')) return;
      const dx = e.clientX - sx;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - sy)) go(dx < 0 ? 1 : -1);
      else go(e.clientX > window.innerWidth / 3 ? 1 : -1);
    });
    wrap.append(h('button', { class: 'icon-btn close', 'aria-label': t('closeShow'), onclick: close }, '✕'), counter);
    document.body.appendChild(wrap);
    window.addEventListener('keydown', key); window.addEventListener('resize', show);
    try { document.documentElement.requestFullscreen?.().catch(() => { /* */ }); } catch { /* */ }
    show();
  }

  const playBtn = h('button', { class: 'icon-btn', 'aria-label': t('playShow'), 'data-testid': 'play', onclick: () => present(0), title: t('playFromStart') }, '▶️');
  const exportBtn = h('button', { class: 'btn primary', 'data-testid': 'export', style: { minHeight: '38px', padding: '0 12px' }, onclick: async () => {
    save.flush();
    const { choose } = await import('../ui');
    const fmt = await choose(t('saveShare'), [{ value: 'pptx', label: 'PowerPoint (.pptx)', hint: t('exportPptxHint') }, { value: 'pdf', label: 'PDF', hint: t('exportSlidesPdfHint') }]);
    if (fmt === 'pptx') exportFile(api.meta.name, 'pptx', () => presToPptx(pres));
    if (fmt === 'pdf') exportFile(api.meta.name, 'pdf', async () => { const [{ presToPdf }, { loadFonts }] = await Promise.all([import('../core/office2pdf'), import('../fonts')]); return presToPdf(pres, await loadFonts()); });
  } }, t('saveExport'));
  const slideText = (s: typeof pres.slides[number], idx: number) => '[Slajd ' + (idx + 1) + ']\n' + s.elements.filter(e => e.type === 'text' && e.text).map(e => e.text).join('\n');
  const aiCtrl = attachAiControls(root, {
    title: () => api.meta.name,
    getSelectedOrCurrentText: async () => slideText(slide(), cur),
    getDocumentText: async () => pres.slides.map((s, i) => slideText(s, i)).join('\n\n'),
    getDocumentFile: async () => ({
      filename: safeName(api.meta.name, 'pptx'),
      mime: MIME.pptx,
      bytes: await presToPptx(pres),
    }),
  });
  const printBtn = h('button', { class: 'icon-btn', title: t('print'), 'aria-label': t('print'), 'data-testid': 'pptx-print-btn', onclick: async () => {
    save.flush();
    const [{ presToPdf }, { loadFonts }] = await Promise.all([import('../core/office2pdf'), import('../fonts')]);
    await printPdfBytes(await presToPdf(pres, await loadFonts()), api.meta.name);
  } }, '🖨️');
  root.append(topbar(api, [...aiCtrl.buttons, playBtn, printBtn, exportBtn]), elBar, main, thumbs);
  const onResize = debounce(() => { draw(); }, 150);
  window.addEventListener('resize', onResize);
  requestAnimationFrame(() => { draw(); drawBar(); drawThumbs(); });
  return () => { save.flush(); window.removeEventListener('resize', onResize); aiCtrl.dispose(); };
}
