import mammoth from 'mammoth';
import { t } from '../i18n';
import { h, debounce, pickFile, readAsDataURL, loadImageScaled, loadImg, toast } from '../ui';
import { topbar, tb } from './common';
import { exportFile } from '../share';
import type { EditorApi } from '../main';
import type { Block, Run, Align } from '../core/docmodel';
import { dataUrlBytes } from '../core/pdfops';

export async function docxToHtml(buf: Uint8Array): Promise<string> {
  const res = await mammoth.convertToHtml({ arrayBuffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer }, { styleMap: ['u => u', "p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => h2:fresh"] });
  const tmp = document.createElement('div');
  tmp.innerHTML = res.value || '<p><br></p>';
  tmp.querySelectorAll('script,style,iframe,object').forEach(n => n.remove());
  tmp.querySelectorAll('*').forEach(n => { for (const a of Array.from(n.attributes)) if (a.name.startsWith('on')) n.removeAttribute(a.name); });
  return tmp.innerHTML;
}

/** Convert the editable DOM into the export block model. */
export async function domToBlocks(root: HTMLElement): Promise<Block[]> {
  const blocks: Block[] = [];
  let listCounter = 0;
  const alignOf = (el: Element): Align | undefined => {
    const a = ((el as HTMLElement).style?.textAlign || el.getAttribute('align') || '').toLowerCase();
    if (a === 'center' || a === 'right' || a === 'justify') return a;
    if (a === 'left' || a === 'start') return 'left';
    return undefined;
  };
  const runsOf = (node: Node, fmt: { b?: boolean; i?: boolean; u?: boolean } = {}, out: Run[] = [], imgs: HTMLImageElement[] = []): Run[] => {
    node.childNodes.forEach(c => {
      if (c.nodeType === 3) { const t = (c.textContent || '').replace(/[\r\n\t]+/g, ' '); if (t) out.push({ text: t, ...fmt }); return; }
      if (c.nodeType !== 1) return;
      const el = c as HTMLElement;
      const tag = el.tagName;
      if (tag === 'BR') { out.push({ text: '\n', ...fmt }); return; }
      if (tag === 'IMG') { imgs.push(el as HTMLImageElement); return; }
      if (['UL', 'OL', 'TABLE'].includes(tag)) return;
      const st = el.style;
      const f = {
        b: fmt.b || tag === 'B' || tag === 'STRONG' || st.fontWeight === 'bold' || +st.fontWeight >= 600 || undefined,
        i: fmt.i || tag === 'I' || tag === 'EM' || st.fontStyle === 'italic' || undefined,
        u: fmt.u || tag === 'U' || (st.textDecoration || st.textDecorationLine || '').includes('underline') || undefined,
      };
      runsOf(el, f, out, imgs);
    });
    return out;
  };
  const imgBlock = async (img: HTMLImageElement, align?: Align) => {
    try {
      let src = img.src;
      if (!/^data:image\/(png|jpeg)/.test(src)) src = (await loadImageScaled(src, 2000)).url;
      const el = await loadImg(src);
      const { bytes, mime } = dataUrlBytes(src);
      blocks.push({ kind: 'img', runs: [], align, img: { data: bytes, type: mime === 'image/png' ? 'png' : 'jpg', w: el.naturalWidth, h: el.naturalHeight } });
    } catch (e) { console.warn('image skipped', e); }
  };
  const trimRuns = (runs: Run[]) => { while (runs.length && runs[runs.length - 1].text === '\n') runs.pop(); return runs; };
  const walkList = async (list: HTMLElement, level: number) => {
    const kind = list.tagName === 'OL' ? 'ol' : 'ul';
    const id = ++listCounter;
    for (const li of Array.from(list.children)) {
      if (li.tagName !== 'LI') continue;
      const imgs: HTMLImageElement[] = [];
      blocks.push({ kind: 'li', list: kind, level, listId: id, align: alignOf(li), runs: trimRuns(runsOf(li, {}, [], imgs)) });
      for (const sub of Array.from(li.children)) if (sub.tagName === 'UL' || sub.tagName === 'OL') await walkList(sub as HTMLElement, level + 1);
      for (const im of imgs) await imgBlock(im);
    }
  };
  const BLOCK = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'TABLE', 'DIV', 'BLOCKQUOTE', 'PRE', 'SECTION', 'ARTICLE', 'HR']);
  const kindOf = (tag: string): Block['kind'] => tag === 'H1' ? 'h1' : tag === 'H2' ? 'h2' : /^H[3-6]$/.test(tag) ? 'h3' : 'p';
  // Walk a container, grouping inline content into paragraphs and recursing into block children.
  const walk = async (container: Element, kind: Block['kind'] = 'p', align?: Align) => {
    let pending: Node[] = [];
    const flush = async () => {
      if (!pending.length) return;
      const frag = document.createElement('span');
      pending.forEach(n => frag.appendChild(n.cloneNode(true)));
      pending = [];
      const imgs: HTMLImageElement[] = [];
      const runs = trimRuns(runsOf(frag, {}, [], imgs));
      if (runs.some(r => r.text.trim()) || (!imgs.length && runs.length)) blocks.push({ kind, align, runs });
      else if (!imgs.length && kind !== 'p') blocks.push({ kind, align, runs });
      for (const im of imgs) await imgBlock(im, align);
    };
    let sawBlock = false;
    for (const node of Array.from(container.childNodes)) {
      const el = node as HTMLElement;
      if (node.nodeType === 1 && BLOCK.has(el.tagName)) {
        sawBlock = true;
        await flush();
        const tag = el.tagName;
        if (tag === 'UL' || tag === 'OL') await walkList(el, 0);
        else if (tag === 'TABLE') blocks.push({ kind: 'table', runs: [], rows: Array.from(el.querySelectorAll('tr')).map(tr => Array.from(tr.children).map(td => trimRuns(runsOf(td)))) });
        else if (tag === 'HR') continue;
        else {
          const before = blocks.length;
          await walk(el, tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' ? kind : kindOf(tag), alignOf(el) ?? align);
          if (blocks.length === before && tag !== 'DIV') blocks.push({ kind: kindOf(tag), align: alignOf(el) ?? align, runs: [] });
        }
      } else pending.push(node);
    }
    if (!sawBlock && !pending.some(n => n.nodeType === 1 || (n.textContent || '').trim()) && container !== root) { pending = []; return; }
    await flush();
  };
  await walk(root);
  return blocks;
}

export function mount(root: HTMLElement, state: { html: string }, api: EditorApi) {
  const page = h('div', { class: 'doc-page', contenteditable: 'true', spellcheck: 'true', 'data-testid': 'doc-editor', dir: 'auto', html: state.html || '<p><br></p>' });
  const status = h('div', { class: 'status' }, '');
  const save = debounce(() => { state.html = page.innerHTML; api.persist(state); status.textContent = t('savedWords', { n: wordCount() }); }, 600);
  const wordCount = () => (page.innerText.match(/\S+/g) || []).length;
  page.addEventListener('input', () => { status.textContent = t('saving'); save(); });
  try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* */ }

  let range: Range | null = null;
  const onSel = () => { const s = getSelection(); if (s && s.rangeCount && page.contains(s.anchorNode)) range = s.getRangeAt(0).cloneRange(); };
  document.addEventListener('selectionchange', onSel);
  const restore = () => {
    page.focus({ preventScroll: true });
    const s = getSelection();
    if (range && s) { s.removeAllRanges(); s.addRange(range); }
  };
  const cmd = (c: string, v?: string) => () => { restore(); document.execCommand(c, false, v); onSel(); refresh(); save(); };
  const btns: Record<string, HTMLElement> = {};
  const mk = (key: string, label: string, title: string, fn: () => void, style: Record<string, string> = {}) => (btns[key] = tb(label, title, fn, { style }));
  const toolbar = h('div', { class: 'toolbar', role: 'toolbar' },
    mk('undo', '↶', t('undo'), cmd('undo')), mk('redo', '↷', t('redo'), cmd('redo')), h('span', { class: 'sep' }),
    tb('✂️', t('cut'), () => clipCmd('cut'), { 'data-testid': 'doc-cut' }), tb('⧉', t('copy'), () => clipCmd('copy'), { 'data-testid': 'doc-copy' }), tb('📥', t('paste'), () => pasteCmd(), { 'data-testid': 'doc-paste' }), h('span', { class: 'sep' }),
    mk('bold', 'B', t('bold'), cmd('bold'), { fontWeight: '800' }), mk('italic', 'I', t('italic'), cmd('italic'), { fontStyle: 'italic', fontFamily: 'Georgia, serif' }), mk('underline', 'U', t('underline'), cmd('underline'), { textDecoration: 'underline' }), h('span', { class: 'sep' }),
    mk('p', '¶', t('normalText'), cmd('formatBlock', '<p>')), mk('h1', 'H1', t('heading1'), cmd('formatBlock', '<h1>')), mk('h2', 'H2', t('heading2'), cmd('formatBlock', '<h2>')), mk('h3', 'H3', t('heading3'), cmd('formatBlock', '<h3>')), h('span', { class: 'sep' }),
    mk('ul', '• ≡', t('bulletList'), cmd('insertUnorderedList')), mk('ol', '1. ≡', t('numberedList'), cmd('insertOrderedList')), h('span', { class: 'sep' }),
    mk('left', '⬅︎', t('alignLeft'), cmd('justifyLeft')), mk('center', '↔︎', t('alignCenter'), cmd('justifyCenter')), mk('right', '➡︎', t('alignRight'), cmd('justifyRight')), mk('justify', '☰', t('alignJustify'), cmd('justifyFull')), h('span', { class: 'sep' }),
    tb('🖼', t('insertImage'), async () => {
      const saved = range;
      const [f] = await pickFile('image/*');
      if (!f) return;
      const { url } = await loadImageScaled(await readAsDataURL(f), 1400);
      range = saved; restore();
      document.execCommand('insertHTML', false, '<img src="' + url + '" alt="">');
      save();
    }),
    tb('▦', t('insertTable'), () => { restore(); document.execCommand('insertHTML', false, '<table><tr><td>&nbsp;</td><td>&nbsp;</td></tr><tr><td>&nbsp;</td><td>&nbsp;</td></tr></table><p><br></p>'); save(); }),
  );
  const refresh = () => {
    const q = (c: string) => { try { return document.queryCommandState(c); } catch { return false; } };
    btns.bold.classList.toggle('on', q('bold')); btns.italic.classList.toggle('on', q('italic')); btns.underline.classList.toggle('on', q('underline'));
    btns.ul.classList.toggle('on', q('insertUnorderedList')); btns.ol.classList.toggle('on', q('insertOrderedList'));
    let block = '';
    try { block = String(document.queryCommandValue('formatBlock')).toLowerCase(); } catch { /* */ }
    for (const k of ['p', 'h1', 'h2', 'h3']) btns[k].classList.toggle('on', block === k);
  };
  page.addEventListener('keyup', refresh); page.addEventListener('mouseup', refresh); page.addEventListener('touchend', () => setTimeout(refresh, 50));
  const insertCleanHtml = (html: string) => {
    const tmp = document.createElement('div'); tmp.innerHTML = html;
    tmp.querySelectorAll('script,style,meta,link,title,iframe,object,embed').forEach(n => n.remove());
    tmp.querySelectorAll('*').forEach(n => { for (const a of Array.from(n.attributes)) if (!['src', 'href', 'colspan', 'rowspan'].includes(a.name) || /^\s*javascript:/i.test(a.value)) n.removeAttribute(a.name); });
    document.execCommand('insertHTML', false, tmp.innerHTML);
    save();
  };
  const insertImageFile = async (f: Blob) => {
    const { url } = await loadImageScaled(await readAsDataURL(f), 1400);
    document.execCommand('insertHTML', false, '<img src="' + url + '" alt="">');
    save();
  };
  page.addEventListener('paste', e => {
    const cd = e.clipboardData;
    // pasted picture (e.g. a screenshot or a photo copied in another app)
    const img = cd && Array.from(cd.files ?? []).find(f => f.type.startsWith('image/'));
    if (img && !cd.getData('text/plain')) { e.preventDefault(); insertImageFile(img); return; }
    // Paste as clean HTML to avoid foreign styling; plain text uses the browser's own paste.
    const html = cd?.getData('text/html');
    if (!html) return;
    e.preventDefault();
    insertCleanHtml(html);
  });
  // Explicit Cut / Copy / Paste buttons (iPhone users often don't find the long-press menu).
  const clipCmd = async (c: 'cut' | 'copy') => {
    restore();
    const sel = getSelection();
    const text = sel ? sel.toString() : '';
    if (!text) { toast(t('selectTextFirst')); return; }
    let ok = false;
    try { ok = document.execCommand(c); } catch { ok = false; }
    if (!ok) {
      try { await navigator.clipboard.writeText(text); ok = true; if (c === 'cut') document.execCommand('delete'); } catch { ok = false; }
    }
    toast(ok ? t(c === 'cut' ? 'cutToast' : 'copiedToast') : t('copyManually'));
    save();
  };
  const pasteCmd = async () => {
    const saved = range;
    try {
      const nav = navigator.clipboard as any;
      if (nav?.read) {
        const items = await nav.read();
        for (const it of items) {
          const imgType = it.types.find((x: string) => x.startsWith('image/'));
          range = saved; restore();
          if (it.types.includes('text/html')) { insertCleanHtml(await (await it.getType('text/html')).text()); return; }
          if (it.types.includes('text/plain')) { document.execCommand('insertText', false, await (await it.getType('text/plain')).text()); save(); return; }
          if (imgType) { await insertImageFile(await it.getType(imgType)); return; }
        }
      }
      const txt = await navigator.clipboard.readText();
      range = saved; restore();
      document.execCommand('insertText', false, txt); save();
    } catch {
      toast(t('pasteHint'), 4000);
    }
  };

  const exportBtn = h('button', { class: 'btn primary', 'data-testid': 'export', style: { minHeight: '38px', padding: '0 12px' }, onclick: async () => {
    save.flush();
    const { choose } = await import('../ui');
    const fmt = await choose(t('saveShare'), [{ value: 'docx', label: 'Word (.docx)', hint: t('exportDocxHint') }, { value: 'pdf', label: 'PDF', hint: t('exportPdfHint') }]);
    if (!fmt) return;
    exportFile(api.meta.name, fmt, async () => {
      const blocks = await domToBlocks(page);
      const m = await import('../core/docmodel');
      if (fmt === 'docx') return m.blocksToDocx(blocks, api.meta.name);
      const { loadFonts } = await import('../fonts');
      return m.blocksToPdf(blocks, await loadFonts());
    });
  } }, t('saveExport'));
  root.append(topbar(api, [exportBtn]), toolbar, h('div', { class: 'doc-scroll' }, page), status);
  status.textContent = t('wordsAuto', { n: wordCount() });
  if (!state.html || state.html.length < 80) setTimeout(() => { page.focus(); }, 100);
  void toast;
  return () => { save.flush(); document.removeEventListener('selectionchange', onSel); };
}
