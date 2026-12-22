import { printDocument } from '../android';
import { t } from '../i18n';
import { h, debounce, ask, confirmBox, choose, toast } from '../ui';
import { topbar, tb } from './common';
import { exportFile, safeName, MIME } from '../share';
import { attachAiControls } from '../ai/panel';
import type { EditorApi } from '../main';
import { Engine, addr, indexToCol, isError, displayValue, parseAddr } from '../core/formula';
import { SheetModel, usedRange, shiftSheet, toXlsxBytes, toCsv } from '../core/xlsxio';

interface State { sheets: SheetModel[]; active: number }

/** Computes optimal column widths (px) based on displayed cell text length. */
export function computeAutoFitWidths(sh: SheetModel, engine: Engine): Record<number, number> {
  const { maxC, maxR } = usedRange(sh.cells);
  const widths: Record<number, number> = { ...(sh.colWidths ?? {}) };
  for (let c = 0; c <= Math.max(maxC, 0); c++) {
    let maxLen = 6;
    for (let r = 0; r <= Math.max(maxR, 0); r++) {
      const raw = sh.cells[addr(c, r)];
      if (!raw) continue;
      const shown = displayValue(engine.get(sh.name, addr(c, r)));
      if (shown.length > maxLen) maxLen = shown.length;
    }
    widths[c] = Math.max(76, Math.min(300, maxLen * 9 + 24));
  }
  return widths;
}

export function mount(root: HTMLElement, state: State, api: EditorApi) {
  if (!state.sheets?.length) state.sheets = [{ name: 'List1', cells: {} }];
  state.active = Math.min(state.active ?? 0, state.sheets.length - 1);
  const engine = new Engine(state.sheets);
  let sel = { c: 0, r: 0 };
  let editing = false;
  const save = debounce(() => api.persist(state), 500);
  const sheet = () => state.sheets[state.active];
  const undoStack: string[] = [];
  const snapshot = () => { undoStack.push(JSON.stringify(state.sheets)); if (undoStack.length > 60) undoStack.shift(); };

  const nameBox = h('div', { class: 'fx-name', 'data-testid': 'cell-name' }, 'A1');
  const fx = h('input', { class: 'fx-input', 'data-testid': 'fx', placeholder: t('fxPlaceholder'), autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', spellcheck: false, enterkeyhint: 'enter', dir: 'auto' }) as HTMLInputElement;
  const okBtn = h('button', { class: 'icon-btn', 'aria-label': t('confirm'), onclick: () => commit(1) }, '✓');
  const gridWrap = h('div', { class: 'grid-scroll', 'data-testid': 'grid' });
  const tabs = h('div', { class: 'sheet-tabs' });
  let tds: HTMLTableCellElement[][] = [];
  let colHeads: HTMLElement[] = [], rowHeads: HTMLElement[] = [];
  let nRows = 0, nCols = 0;

  function buildGrid() {
    const { maxC, maxR } = usedRange(sheet().cells);
    nRows = Math.max(maxR + 30, 60, sel.r + 10);
    nCols = Math.max(maxC + 5, 12, sel.c + 3);
    const widths = sheet().colWidths ?? {};
    const colgroup = h('colgroup', {}, h('col', { style: { width: '40px' } }), Array.from({ length: nCols }, (_, c) => h('col', { style: { width: (widths[c] ?? 88) + 'px' } })));
    colHeads = Array.from({ length: nCols }, (_, c) => h('th', { onclick: () => select(c, sel.r) }, indexToCol(c)));
    const thead = h('thead', {}, h('tr', {}, h('th', { class: 'rh corner' }, ''), colHeads));
    tds = []; rowHeads = [];
    const tbody = h('tbody');
    for (let r = 0; r < nRows; r++) {
      const rh = h('th', { class: 'rh', onclick: () => select(sel.c, r) }, String(r + 1));
      rowHeads.push(rh);
      const row: HTMLTableCellElement[] = [];
      const tr = h('tr', {}, rh);
      for (let c = 0; c < nCols; c++) { const td = h('td', { 'data-c': c, 'data-r': r, dir: 'auto' }); row.push(td); tr.appendChild(td); }
      tds.push(row); tbody.appendChild(tr);
    }
    const table = h('table', { class: 'grid', style: { width: (40 + Array.from({ length: nCols }, (_, c) => widths[c] ?? 88).reduce((a, b) => a + b, 0)) + 'px' } }, colgroup, thead, tbody);
    table.addEventListener('click', e => {
      const td = (e.target as HTMLElement).closest('td');
      if (!td) return;
      const c = +td.dataset.c!, r = +td.dataset.r!;
      if (c === sel.c && r === sel.r) { startEdit(); return; }
      if (editing && fx.value.startsWith('=')) { insertRef(addr(c, r)); return; }
      if (editing) commit(0);
      select(c, r);
    });
    table.addEventListener('dblclick', e => { if ((e.target as HTMLElement).closest('td')) startEdit(); });
    gridWrap.replaceChildren(table);
    paint();
    select(sel.c, sel.r, false);
  }

  function paint() {
    engine.setSheets(state.sheets);
    const name = sheet().name;
    for (let r = 0; r < nRows; r++) for (let c = 0; c < nCols; c++) {
      const td = tds[r][c];
      const raw = sheet().cells[addr(c, r)];
      if (raw === undefined || raw === '') { if (td.textContent) { td.textContent = ''; td.className = td.className.replace(/\b(num|err)\b/g, '').trim(); } continue; }
      const v = engine.get(name, addr(c, r));
      td.textContent = displayValue(v);
      td.classList.toggle('num', typeof v === 'number');
      td.classList.toggle('err', isError(v));
    }
  }

  function select(c: number, r: number, scroll = true) {
    tds[sel.r]?.[sel.c]?.classList.remove('sel');
    colHeads[sel.c]?.classList.remove('hl'); rowHeads[sel.r]?.classList.remove('hl');
    sel = { c: Math.max(0, c), r: Math.max(0, r) };
    if (sel.r >= nRows - 2 || sel.c >= nCols - 1) { buildGrid(); return; }
    const td = tds[sel.r][sel.c];
    td.classList.add('sel'); colHeads[sel.c].classList.add('hl'); rowHeads[sel.r].classList.add('hl');
    nameBox.textContent = addr(sel.c, sel.r);
    fx.value = sheet().cells[addr(sel.c, sel.r)] ?? '';
    editing = false;
    if (scroll) td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function startEdit() { editing = true; fx.focus(); const n = fx.value.length; fx.setSelectionRange(n, n); }
  function insertRef(ref: string) {
    const pos = fx.selectionStart ?? fx.value.length;
    fx.value = fx.value.slice(0, pos) + ref + fx.value.slice(fx.selectionEnd ?? pos);
    fx.focus(); fx.setSelectionRange(pos + ref.length, pos + ref.length);
  }
  function commit(move: 0 | 1 | 2) {
    const key = addr(sel.c, sel.r);
    const v = fx.value;
    if ((sheet().cells[key] ?? '') !== v) {
      snapshot();
      if (v === '') delete sheet().cells[key]; else sheet().cells[key] = v;
      paint(); save();
    }
    editing = false;
    if (move === 1) select(sel.c, sel.r + 1); else if (move === 2) select(sel.c + 1, sel.r); else select(sel.c, sel.r, false);
    if (move) fx.blur();
  }
  fx.addEventListener('focus', () => { editing = true; });
  fx.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); commit(1); }
    else if (e.key === 'Tab') { e.preventDefault(); commit(2); }
    else if (e.key === 'Escape') { fx.value = sheet().cells[addr(sel.c, sel.r)] ?? ''; editing = false; fx.blur(); }
  });
  const onKey = (e: KeyboardEvent) => {
    if (document.activeElement === fx || document.querySelector('.backdrop')) return;
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    const k = e.key;
    if (k === 'ArrowDown') { select(sel.c, sel.r + 1); e.preventDefault(); }
    else if (k === 'ArrowUp') { select(sel.c, sel.r - 1); e.preventDefault(); }
    else if (k === 'ArrowLeft') { select(sel.c - 1, sel.r); e.preventDefault(); }
    else if (k === 'ArrowRight' || k === 'Tab') { select(sel.c + 1, sel.r); e.preventDefault(); }
    else if (k === 'Enter' || k === 'F2') { startEdit(); e.preventDefault(); }
    else if (k === 'Delete' || k === 'Backspace') { fx.value = ''; commit(0); e.preventDefault(); }
    else if ((e.metaKey || e.ctrlKey) && k === 'z') { undo(); e.preventDefault(); }
    else if (k.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) { fx.value = ''; startEdit(); }
  };
  document.addEventListener('keydown', onKey);

  function undo() {
    const s = undoStack.pop();
    if (!s) { toast(t('nothingToUndo')); return; }
    state.sheets.splice(0, state.sheets.length, ...JSON.parse(s));
    state.active = Math.min(state.active, state.sheets.length - 1);
    buildGrid(); renderTabs(); save();
  }
  const rowsCols = async (op: 'addRow' | 'delRow' | 'addCol' | 'delCol') => {
    snapshot();
    const name = sheet().name;
    if (op === 'addRow') shiftSheet(state.sheets, name, 'row', sel.r, 1);
    if (op === 'delRow') shiftSheet(state.sheets, name, 'row', sel.r, -1);
    if (op === 'addCol') shiftSheet(state.sheets, name, 'col', sel.c, 1);
    if (op === 'delCol') shiftSheet(state.sheets, name, 'col', sel.c, -1);
    buildGrid(); save();
  };
  const autoSum = () => {
    // Sum contiguous numbers above (or to the left)
    let r = sel.r - 1; while (r >= 0 && typeof engine.get(sheet().name, addr(sel.c, r)) === 'number') r--;
    if (r < sel.r - 1) { fx.value = '=SUM(' + addr(sel.c, r + 1) + ':' + addr(sel.c, sel.r - 1) + ')'; commit(0); return; }
    let c = sel.c - 1; while (c >= 0 && typeof engine.get(sheet().name, addr(c, sel.r)) === 'number') c--;
    if (c < sel.c - 1) { fx.value = '=SUM(' + addr(c + 1, sel.r) + ':' + addr(sel.c - 1, sel.r) + ')'; commit(0); return; }
    fx.value = '=SUM()'; startEdit(); fx.setSelectionRange(5, 5);
  };
  const toolbar = h('div', { class: 'toolbar' },
    tb('↶', t('undo'), undo),
    tb('Σ', t('autoSum'), autoSum, { 'data-testid': 'autosum' }),
    tb('fx', t('functions'), async () => {
      const f = await choose(t('insertFunction'), [
        { value: 'SUM', label: 'SUM', hint: t('fnSumHint') }, { value: 'AVERAGE', label: 'AVERAGE', hint: t('fnAvgHint') },
        { value: 'MIN', label: 'MIN', hint: t('fnMinHint') }, { value: 'MAX', label: 'MAX', hint: t('fnMaxHint') },
        { value: 'COUNT', label: 'COUNT', hint: t('fnCountHint') }, { value: 'IF', label: 'IF', hint: '=IF(A1>100;"Da";"Ne")' }, { value: 'ROUND', label: 'ROUND', hint: '=ROUND(A1;2)' }]);
      if (f) { fx.value = '=' + f + '()'; startEdit(); fx.setSelectionRange(f.length + 2, f.length + 2); }
    }),
    h('span', { class: 'sep' }),
    tb(t('addRow'), t('insertRowAbove'), () => rowsCols('addRow'), { 'data-testid': 'add-row' }), tb(t('delRow'), t('deleteRow'), () => rowsCols('delRow'), { 'data-testid': 'del-row' }),
    tb(t('addCol'), t('insertColLeft'), () => rowsCols('addCol'), { 'data-testid': 'add-col' }), tb(t('delCol'), t('deleteCol'), () => rowsCols('delCol')),
    h('span', { class: 'sep' }),
    tb(t('colWidthBtn'), t('colWidth'), async () => {
      const cur = sheet().colWidths?.[sel.c] ?? 88;
      const v = await ask(t('colWidthAsk', { col: indexToCol(sel.c) }), { value: String(cur) });
      const n = v ? parseInt(v, 10) : NaN;
      if (n >= 30 && n <= 600) { sheet().colWidths = { ...(sheet().colWidths ?? {}), [sel.c]: n }; buildGrid(); save(); }
    }),
    tb('↔', 'Auto-širina kolona', () => {
      snapshot();
      sheet().colWidths = computeAutoFitWidths(sheet(), engine);
      buildGrid(); save();
      toast('Širina kolona prilagođena ✓');
    }, { 'data-testid': 'autofit-cols' }),
    tb('📌', 'Zamrzni 1. red (zaglavlje)', () => {
      const on = gridWrap.classList.toggle('freeze-head');
      toast(on ? 'Zaglavlje zamrznuto ✓' : 'Zaglavlje odmrznuto');
    }, { 'data-testid': 'freeze-row' }),
    tb('⌫', t('clearCell'), () => { fx.value = ''; commit(0); }),
  );

  function renderTabs() {
    tabs.replaceChildren(
      ...state.sheets.map((s, i) => {
        const b = h('button', { class: 'sheet-tab' + (i === state.active ? ' on' : ''), onclick: async () => {
          if (i === state.active) {
            const act = await choose(t('sheetTitle', { name: s.name }), [{ value: 'rename', label: t('rename') }, { value: 'delete', label: t('deleteSheet') }]);
            if (act === 'rename') {
              const n = (await ask(t('newSheetName'), { value: s.name }))?.trim();
              if (n && !state.sheets.some(x => x !== s && x.name.toLowerCase() === n.toLowerCase())) {
                const old = s.name;
                for (const sh of state.sheets) for (const [k, v] of Object.entries(sh.cells)) if (v.startsWith('=')) sh.cells[k] = v.split(old + '!').join((/^[\p{L}_][\p{L}\p{N}_.]*$/u.test(n) ? n : "'" + n.replace(/'/g, "''") + "'") + '!');
                s.name = n; renderTabs(); paint(); save();
              }
            } else if (act === 'delete') {
              if (state.sheets.length === 1) { toast(t('needOneSheet')); return; }
              if (await confirmBox(t('deleteSheet'), t('deleteSheetText', { name: s.name }))) { snapshot(); state.sheets.splice(i, 1); state.active = Math.max(0, i - 1); buildGrid(); renderTabs(); save(); }
            }
            return;
          }
          if (editing) commit(0);
          state.active = i; sel = { c: 0, r: 0 }; buildGrid(); renderTabs(); save();
        } }, s.name);
        return b;
      }),
      h('button', { class: 'sheet-tab', 'aria-label': t('newSheet'), 'data-testid': 'add-sheet', onclick: () => {
        const pre = t('defSheet'); let n = state.sheets.length + 1; while (state.sheets.some(s => s.name === pre + n)) n++;
        state.sheets.push({ name: pre + n, cells: {} }); state.active = state.sheets.length - 1; sel = { c: 0, r: 0 }; buildGrid(); renderTabs(); save();
      } }, '+'),
    );
  }

  const exportBtn = h('button', { class: 'btn primary', 'data-testid': 'export', style: { minHeight: '38px', padding: '0 12px' }, onclick: async () => {
    if (editing) commit(0);
    save.flush();
    const fmt = await choose(t('saveShare'), [{ value: 'xlsx', label: 'Excel (.xlsx)', hint: t('exportXlsxHint') }, { value: 'csv', label: 'CSV (.csv)', hint: t('exportCsvHint') }, { value: 'pdf', label: 'PDF', hint: t('exportSheetPdfHint') }]);
    if (fmt === 'pdf') exportFile(api.meta.name, 'pdf', async () => { const [{ sheetsToBlocks }, { blocksToPdf }, { loadFonts }] = await Promise.all([import('../core/office2pdf'), import('../core/docmodel'), import('../fonts')]); return blocksToPdf(sheetsToBlocks(state.sheets), await loadFonts()); });
    if (fmt === 'xlsx') exportFile(api.meta.name, 'xlsx', async () => toXlsxBytes(state.sheets));
    if (fmt === 'csv') exportFile(api.meta.name + (state.sheets.length > 1 ? ' - ' + sheet().name : ''), 'csv', async () => new Blob(['\ufeff' + toCsv(sheet(), state.sheets)], { type: 'text/csv;charset=utf-8' }));
  } }, t('saveExport'));

  const fxChips = h('div', { class: 'fx-chips', 'data-testid': 'fx-chips' },
    ...(['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'IF'] as const).map(fn =>
      h('button', { class: 'fx-chip', onclick: () => {
        fx.value = '=' + fn + '()';
        startEdit();
        fx.setSelectionRange(fn.length + 2, fn.length + 2);
      } }, '=' + fn),
    ),
  );
  const aiCtrl = attachAiControls(root, {
    title: () => api.meta.name,
    getSelectedOrCurrentText: async () => toCsv(sheet(), state.sheets),
    getDocumentText: async () => state.sheets.map(s => '=== ' + s.name + ' ===\n' + toCsv(s, state.sheets)).join('\n\n'),
    getDocumentFile: async () => ({
      filename: safeName(api.meta.name, 'xlsx'),
      mime: MIME.xlsx,
      bytes: toXlsxBytes(state.sheets),
    }),
  });
  const printBtn = h('button', { class: 'icon-btn', title: t('print'), 'aria-label': t('print'), 'data-testid': 'xlsx-print-btn', onclick: () => printDocument(api.meta.name) }, '🖨️');
  root.append(topbar(api, [...aiCtrl.buttons, printBtn, exportBtn]), h('div', { class: 'fx-bar' }, nameBox, fx, okBtn), fxChips, toolbar, gridWrap, tabs);
  buildGrid(); renderTabs();
  void parseAddr;
  return () => { save.flush(); document.removeEventListener('keydown', onKey); aiCtrl.dispose(); };
}
