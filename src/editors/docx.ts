import { printDocument } from '../android';
import { tr as tr6 } from '../i18n6';
import mammoth from 'mammoth';
import { t } from '../i18n';
import { h, debounce, pickFile, readAsDataURL, loadImageScaled, loadImg, toast } from '../ui';
import { topbar, tb } from './common';
import { exportFile, safeName, MIME } from '../share';
import { attachAiControls } from '../ai/panel';
import { openReadAloudBar } from '../core/tts';
import { openDeadlinesModal } from '../utils/deadlines';
import { openBehoerdenModal } from '../utils/behoerden';
import { upsertInboxFromDoc } from '../utils/smartInbox';
import { openGiroCodeModal } from '../utils/girocode';
import { confirmShareWithPiiCheck } from '../utils/piiCheck';
import { indexDocument } from '../utils/searchIndex';
import { openVersionHistoryModal } from '../utils/versions';
import type { EditorApi } from '../main';
import type { Block, Run, Align } from '../core/docmodel';
import { dataUrlBytes } from '../core/pdfops';
import { speak, stopSpeaking, isSpeaking, onSpeakingChange, guessLang, canSpeak } from '../core/tts';
import { getLang } from '../i18n';

import { foldText } from '../core/fold';
export { foldChar, foldText } from '../core/fold';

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
  const save = debounce(() => { state.html = page.innerHTML; api.persist({ html: state.html }); void indexDocument({ id: api.meta.id, title: api.meta.name, type: 'docx', text: page.innerText || '' }).catch(() => undefined); upsertInboxFromDoc(api.meta.id, api.meta.name, page.innerText || ''); status.textContent = t('savedWords', { n: wordCount() }); }, 600);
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
  let readBtn!: HTMLElement;
  const mk = (key: string, label: string, title: string, fn: () => void, style: Record<string, string> = {}) => (btns[key] = tb(label, title, fn, { style }));
  const toolbar = h('div', { class: 'toolbar', role: 'toolbar' },
    mk('undo', '↶', t('undo'), cmd('undo')), mk('redo', '↷', t('redo'), cmd('redo')),
    tb('🔍', t('findReplace'), () => toggleFind(), { 'data-testid': 'doc-find' }),
    (readBtn = tb('🔊', t('readAloud'), () => toggleRead(), { 'data-testid': 'doc-read' })), h('span', { class: 'sep' }),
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
    tb(t('addRow'), t('addRow'), () => tableOp('addRow'), { 'data-testid': 'tbl-add-row', class: 'tb tb-text' }),
    tb(t('addCol'), t('addCol'), () => tableOp('addCol'), { 'data-testid': 'tbl-add-col', class: 'tb tb-text' }),
    tb(t('delRow'), t('delRow'), () => tableOp('delRow'), { 'data-testid': 'tbl-del-row', class: 'tb tb-text' }),
    tb(t('delCol'), t('delCol'), () => tableOp('delCol'), { 'data-testid': 'tbl-del-col', class: 'tb tb-text' }),
  );
  // ---------- table rows / columns ----------
  function tableOp(op: 'addRow' | 'addCol' | 'delRow' | 'delCol') {
    const node = range?.startContainer;
    const el = node ? (node.nodeType === 1 ? node as Element : node.parentElement) : null;
    const cell = el?.closest('td,th') as HTMLTableCellElement | null;
    if (!cell || !page.contains(cell)) { toast(t('notInTable')); return; }
    const row = cell.parentElement as HTMLTableRowElement;
    const table = cell.closest('table') as HTMLTableElement;
    const col = Array.from(row.children).indexOf(cell);
    const newCell = (tag = 'td') => { const c = document.createElement(tag); c.innerHTML = '&nbsp;'; return c; };
    let focusCell: Element | null = cell;
    if (op === 'addRow') {
      const nr = document.createElement('tr');
      for (const c of Array.from(row.children)) { const n = newCell(c.tagName === 'TH' ? 'th' : 'td'); const cs = c.getAttribute('colspan'); if (cs) n.setAttribute('colspan', cs); nr.appendChild(n); }
      row.after(nr); focusCell = nr.children[Math.min(col, nr.children.length - 1)];
    } else if (op === 'addCol') {
      for (const r of Array.from(table.rows)) { const ref = r.children[Math.min(col, r.children.length - 1)]; const n = newCell(ref?.tagName === 'TH' ? 'th' : 'td'); if (ref) ref.after(n); else r.appendChild(n); }
      focusCell = row.children[col + 1];
    } else if (op === 'delRow') {
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      focusCell = next ? next.children[Math.min(col, next.children.length - 1)] : null;
      if (!table.rows.length) { table.remove(); focusCell = null; }
    } else {
      for (const r of Array.from(table.rows)) r.children[Math.min(col, r.children.length - 1)]?.remove();
      for (const r of Array.from(table.rows)) if (!r.children.length) r.remove();
      if (!table.rows.length) { table.remove(); focusCell = null; }
      else focusCell = row.children[Math.max(0, col - 1)] ?? null;
    }
    if (focusCell) { const rg = document.createRange(); rg.selectNodeContents(focusCell); rg.collapse(true); range = rg; restore(); }
    save();
  }

  // ---------- read aloud ----------
  function toggleRead() {
    if (isSpeaking()) { stopSpeaking(); return; }
    const sel = getSelection();
    const picked = sel && page.contains(sel.anchorNode) ? sel.toString() : '';
    const text = picked.trim() ? picked : page.innerText;
    if (!text.trim()) return;
    openReadAloudBar(root, async () => {
      const s2 = getSelection();
      const p2 = s2 && page.contains(s2.anchorNode) ? s2.toString() : '';
      return p2.trim() ? p2 : page.innerText;
    }, getLang());
  }
  onSpeakingChange(on => { readBtn.textContent = on ? '⏹' : '🔊'; readBtn.title = on ? t('stopReading') : t('readAloud'); readBtn.classList.toggle('on', on); });

  // ---------- find & replace ----------
  const findIn = h('input', { class: 'find-input', type: 'search', placeholder: t('findLabel'), 'aria-label': t('findLabel'), 'data-testid': 'find-input', enterkeyhint: 'search' }) as HTMLInputElement;
  const replIn = h('input', { class: 'find-input', type: 'text', placeholder: t('replaceLabel'), 'aria-label': t('replaceLabel'), 'data-testid': 'replace-input' }) as HTMLInputElement;
  const findCount = h('span', { class: 'find-count', 'data-testid': 'find-count' }, '');
  let lastHit: { start: number; end: number } | null = null;
  const textMap = () => {
    const nodes: { n: Text; start: number }[] = [];
    let all = '';
    const w = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) { nodes.push({ n, start: all.length }); all += n.data; }
    return { nodes, all, folded: foldText(all) };
  };
  const posOf = (nodes: { n: Text; start: number }[], off: number, end = false) => {
    for (let i = 0; i < nodes.length; i++) {
      const { n, start } = nodes[i];
      if (off < start + n.data.length || (end && off === start + n.data.length) || i === nodes.length - 1) return { node: n, offset: Math.min(n.data.length, off - start) };
    }
    return null;
  };
  const allHits = (folded: string, q: string) => { const out: number[] = []; if (!q) return out; for (let i = folded.indexOf(q); i >= 0; i = folded.indexOf(q, i + Math.max(1, q.length))) out.push(i); return out; };
  const hl = (globalThis as any).CSS?.highlights as Map<string, any> | undefined;
  const HL = (globalThis as any).Highlight as (new (...r: Range[]) => any) | undefined;
  const rangeOf = (nodes: { n: Text; start: number }[], start: number, end: number) => {
    const a = posOf(nodes, start), b = posOf(nodes, end, true);
    if (!a || !b) return null;
    const rg = document.createRange(); rg.setStart(a.node, a.offset); rg.setEnd(b.node, b.offset);
    return rg;
  };
  const clearHl = () => { hl?.delete('ds-find'); hl?.delete('ds-find-cur'); };
  // focus=false: only highlight (keeps the keyboard on the search field); focus=true: real selection for editing
  const selectHit = (nodes: { n: Text; start: number }[], start: number, end: number, focus = false, all: number[] = [], qlen = 0) => {
    const rg = rangeOf(nodes, start, end);
    if (!rg) return;
    range = rg;
    if (focus || !hl || !HL) restore();
    else {
      hl.set('ds-find', new HL(...all.map(i => rangeOf(nodes, i, i + qlen)).filter((x): x is Range => !!x)));
      hl.set('ds-find-cur', new HL(rg));
    }
    (rg.startContainer.parentElement as HTMLElement | null)?.scrollIntoView({ block: 'center' });
    lastHit = { start, end };
  };
  function findNext(fromStart = false): boolean {
    const q = foldText(findIn.value);
    const { nodes, folded } = textMap();
    const hits = allHits(folded, q);
    if (!q) { findCount.textContent = ''; clearHl(); return false; }
    if (!hits.length) { findCount.textContent = t('notFound'); lastHit = null; clearHl(); return false; }
    const from = fromStart || !lastHit ? 0 : lastHit.start + 1;
    let idx = hits.findIndex(i => i >= from);
    if (idx < 0) idx = 0;
    selectHit(nodes, hits[idx], hits[idx] + q.length, false, hits, q.length);
    findCount.textContent = (idx + 1) + ' / ' + hits.length;
    return true;
  }
  function replaceOne() {
    const q = foldText(findIn.value);
    if (!q) return;
    const { nodes, folded } = textMap();
    if (!lastHit || folded.slice(lastHit.start, lastHit.end) !== q) { findNext(); return; }
    selectHit(nodes, lastHit.start, lastHit.end, true);
    clearHl();
    document.execCommand('insertText', false, replIn.value);
    lastHit = { start: lastHit.start + replIn.value.length - 1, end: lastHit.start + replIn.value.length - 1 };
    save();
    findNext();
  }
  function replaceAll() {
    const q = foldText(findIn.value);
    if (!q) return;
    let pos = 0, n = 0;
    while (n < 5000) {
      const { nodes, folded } = textMap();
      const i = folded.indexOf(q, pos);
      if (i < 0) break;
      selectHit(nodes, i, i + q.length, true);
      if (replIn.value) document.execCommand('insertText', false, replIn.value); else document.execCommand('delete');
      pos = i + replIn.value.length; n++;
    }
    lastHit = null;
    clearHl();
    save();
    findCount.textContent = t('replacedN', { n });
    toast(t('replacedN', { n }));
  }
  findIn.addEventListener('input', () => { lastHit = null; findNext(true); });
  findIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); findNext(); } });
  const findBar = h('div', { class: 'find-bar', 'data-testid': 'find-bar', style: { display: 'none' } },
    h('div', { class: 'find-row' }, findIn, findCount, tb('⌄', t('findNext'), () => findNext(), { 'data-testid': 'find-next' }), tb('✕', t('close'), () => toggleFind(false), { 'data-testid': 'find-close' })),
    h('div', { class: 'find-row' }, replIn, tb(t('replaceOne'), t('replaceOne'), () => replaceOne(), { 'data-testid': 'replace-one', class: 'tb tb-text' }), tb(t('replaceAll'), t('replaceAll'), () => replaceAll(), { 'data-testid': 'replace-all', class: 'tb tb-text' })));
  function toggleFind(show?: boolean) {
    const on = show ?? findBar.style.display === 'none';
    findBar.style.display = on ? '' : 'none';
    if (!on) clearHl();
    if (on) { const sel = getSelection()?.toString(); if (sel && sel.length < 80 && !sel.includes('\n')) findIn.value = sel; findIn.focus(); if (findIn.value) findNext(true); }
  }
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
    const fmt = await choose(t('saveShare'), [
      { value: 'docx', label: 'Word (.docx)', hint: t('exportDocxHint') },
      { value: 'docx-clean', label: '🧹 Podijeli čisto (.docx bez metapodataka)', hint: 'Briše autora i metapodatke prije slanja' },
      { value: 'pdf', label: 'PDF', hint: t('exportPdfHint') },
      { value: 'pdf-clean', label: '🧹 Podijeli čisto (PDF bez metapodataka)', hint: 'Briše sve metapodatke iz PDF-a' },
    ]);
    if (!fmt) return;
    const ext = fmt.startsWith('pdf') ? 'pdf' : 'docx';
    const isClean = fmt.endsWith('-clean');
    const runDocxExport = (cleanMode: boolean) => exportFile(api.meta.name + (cleanMode ? '-cisto' : ''), ext, async () => {
      const blocks = await domToBlocks(page);
      const m = await import('../core/docmodel');
      if (ext === 'docx') {
        const raw = await m.blocksToDocx(blocks, api.meta.name);
        if (cleanMode) {
          const { stripDocxMetadata } = await import('../core/cleanmeta');
          toast('Metapodaci uklonjeni ✓', 3000);
          return stripDocxMetadata(raw);
        }
        return raw;
      }
      const { loadFonts } = await import('../fonts');
      const rawPdf = await m.blocksToPdf(blocks, await loadFonts());
      if (cleanMode) {
        const { stripPdfMetadata } = await import('../core/cleanmeta');
        toast('Metapodaci uklonjeni ✓', 3000);
        return stripPdfMetadata(rawPdf);
      }
      return rawPdf;
    });
    confirmShareWithPiiCheck(page.innerText || '', {
      onCleanShare: () => runDocxExport(true),
      onContinue: () => runDocxExport(isClean),
    });
  } }, t('saveExport'));
  const aiCtrl = attachAiControls(root, {
    title: () => api.meta.name,
    getSelectedOrCurrentText: async () => {
      const sel = window.getSelection()?.toString().trim();
      return sel || (page.innerText || '').trim();
    },
    getDocumentText: async () => (page.innerText || '').trim(),
    getDocumentFile: async () => {
      const blocks = await domToBlocks(page);
      const m = await import('../core/docmodel');
      return { filename: safeName(api.meta.name, 'docx'), mime: MIME.docx, bytes: await m.blocksToDocx(blocks, api.meta.name) };
    },
    insertText: (txt: string) => {
      const p = document.createElement('p');
      p.textContent = txt;
      page.appendChild(p);
      save();
    },
  });
  const deadlinesBtn = h('button', { class: 'btn ai-top-btn', title: 'Rokovi → Kalendar (.ics)', 'data-testid': 'docx-deadlines-btn', onclick: () => openDeadlinesModal(api.meta.name, page.innerText || '') }, tr6('deadlines'));
  const behoerdenBtn = h('button', { class: 'btn ai-top-btn', title: 'Behörden-Assistent 2.0', 'data-testid': 'docx-behoerden-btn', onclick: () => openBehoerdenModal({ docId: api.meta.id, docName: api.meta.name, text: page.innerText || '' }) }, tr6('behBtn'));
  const giroBtn = h('button', { class: 'btn ai-top-btn', title: 'Dodaj GiroCode QR na fakturu', 'data-testid': 'docx-girocode-btn', onclick: () => openGiroCodeModal({}, (dataUrl, data) => {
    const fig = document.createElement('p');
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = 'GiroCode SEPA QR';
    img.style.width = '140px';
    img.style.height = '140px';
    const cap = document.createElement('span');
    cap.textContent = ' GiroCode SEPA QR (' + data.name + (data.amount ? ' · ' + data.amount + ' EUR' : '') + ')';
    fig.append(img, document.createElement('br'), cap);
    page.appendChild(fig);
    save();
    toast('GiroCode QR ubačen u dokument ✓', 2400);
  }) }, tr6('girocode'));
  const verBtn = h('button', { class: 'btn ai-top-btn', title: 'Historija verzija', 'data-testid': 'docx-versions-btn', onclick: () => openVersionHistoryModal(api.meta.id, async (v) => {
    const prev = v.data as any;
    if (typeof prev?.html === 'string') { page.innerHTML = prev.html; save(); }
  }) }, tr6('versions'));
  const printBtn = h('button', { class: 'icon-btn', title: t('print'), 'aria-label': t('print'), 'data-testid': 'docx-print-btn', onclick: () => printDocument(api.meta.name) }, '🖨️');
  root.append(topbar(api, [...aiCtrl.buttons, deadlinesBtn, behoerdenBtn, giroBtn, verBtn, printBtn, exportBtn]), toolbar, findBar, h('div', { class: 'doc-scroll' }, page), status);
  status.textContent = t('wordsAuto', { n: wordCount() });
  if (!state.html || state.html.length < 80) setTimeout(() => { page.focus(); }, 100);
  void toast;
  return () => { save.flush(); document.removeEventListener('selectionchange', onSel); stopSpeaking(); onSpeakingChange(null); clearHl(); aiCtrl.dispose(); };
}
