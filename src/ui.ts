import { t, getLang } from './i18n';
type Child = Node | string | number | null | undefined | false | Child[];
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}
function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}
export const svgNS = 'http://www.w3.org/2000/svg';
export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, any> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(svgNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, String(v));
  return el;
}

export function toast(msg: string, ms = 2200) {
  document.querySelectorAll('.toast').forEach(x => x.remove());
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, ms);
}

export function modal(title: string, body: Child, opts: { wide?: boolean; onClose?: () => void } = {}) {
  const close = () => { wrap.remove(); opts.onClose?.(); };
  const panel = h('div', { class: 'modal' + (opts.wide ? ' wide' : ''), role: 'dialog', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('h2', {}, title), h('button', { class: 'icon-btn', 'aria-label': t('close'), onclick: close }, '✕')),
    h('div', { class: 'modal-body' }, body));
  const wrap = h('div', { class: 'backdrop', onclick: (e: Event) => { if (e.target === wrap) close(); } }, panel);
  document.body.appendChild(wrap);
  return { close, panel, wrap };
}

export function ask(title: string, opts: { value?: string; multiline?: boolean; ok?: string; placeholder?: string } = {}): Promise<string | null> {
  return new Promise(resolve => {
    let done = false;
    const input = opts.multiline
      ? h('textarea', { class: 'input', rows: 4, placeholder: opts.placeholder ?? '' }) as HTMLTextAreaElement
      : h('input', { class: 'input', type: 'text', placeholder: opts.placeholder ?? '' }) as HTMLInputElement;
    input.value = opts.value ?? '';
    input.dir = 'auto';
    const finish = (v: string | null) => { if (done) return; done = true; m.close(); resolve(v); };
    const m = modal(title, h('form', { class: 'stack', onsubmit: (e: Event) => { e.preventDefault(); finish(input.value); } },
      input,
      h('div', { class: 'row end' }, h('button', { type: 'button', class: 'btn', onclick: () => finish(null) }, t('cancel')), h('button', { type: 'submit', class: 'btn primary' }, opts.ok ?? t('ok')))),
      { onClose: () => { if (!done) { done = true; resolve(null); } } });
    setTimeout(() => input.focus(), 50);
  });
}

export function confirmBox(title: string, text: string, ok = t('delete')): Promise<boolean> {
  return new Promise(resolve => {
    let done = false;
    const finish = (v: boolean) => { if (done) return; done = true; m.close(); resolve(v); };
    const m = modal(title, h('div', { class: 'stack' }, h('p', {}, text),
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => finish(false) }, t('cancel')), h('button', { class: 'btn danger', onclick: () => finish(true) }, ok))),
      { onClose: () => { if (!done) { done = true; resolve(false); } } });
  });
}

export function choose<T extends string>(title: string, options: { value: T; label: string; hint?: string }[]): Promise<T | null> {
  return new Promise(resolve => {
    let done = false;
    const finish = (v: T | null) => { if (done) return; done = true; m.close(); resolve(v); };
    const m = modal(title, h('div', { class: 'stack' }, options.map(o => h('button', { class: 'btn list-btn', onclick: () => finish(o.value) }, h('strong', {}, o.label), o.hint ? h('small', {}, o.hint) : null))),
      { onClose: () => { if (!done) { done = true; resolve(null); } } });
  });
}

export function pickFile(accept: string, multiple = false, capture?: 'environment' | 'user'): Promise<File[]> {
  return new Promise(resolve => {
    const input = h('input', { type: 'file', accept, style: { display: 'none' } }) as HTMLInputElement;
    input.multiple = multiple;
    if (capture) input.setAttribute('capture', capture);
    input.onchange = () => { resolve(Array.from(input.files ?? [])); input.remove(); };
    document.body.appendChild(input);
    input.click();
  });
}

export function debounce<A extends any[]>(fn: (...a: A) => void, ms: number) {
  let t: number | undefined;
  const d = (...a: A) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms) as unknown as number; };
  d.flush = (...a: A) => { clearTimeout(t); fn(...a); };
  return d;
}

export const fmtSize = (n: number) => n > 1e6 ? (n / 1e6).toFixed(1).replace('.', getLang() === 'sr' ? ',' : '.') + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';

export function readAsDataURL(f: Blob): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.onerror = () => rej(r.error); r.readAsDataURL(f); });
}

/** Downscale an image file to at most maxPx on its long side; returns PNG/JPEG data URL. */
export async function loadImageScaled(src: string, maxPx = 1600): Promise<{ url: string; w: number; h: number }> {
  const img = await loadImg(src);
  const scale = Math.min(1, maxPx / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale)), hh = Math.max(1, Math.round(img.naturalHeight * scale));
  if (scale === 1 && /^data:image\/(png|jpeg)/.test(src)) return { url: src, w, h: hh };
  const c = document.createElement('canvas'); c.width = w; c.height = hh;
  c.getContext('2d')!.drawImage(img, 0, 0, w, hh);
  const isPng = /^data:image\/png/.test(src);
  return { url: c.toDataURL(isPng ? 'image/png' : 'image/jpeg', 0.88), w, h: hh };
}
export function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(t('imageLoadFailed'))); i.src = src; });
}
