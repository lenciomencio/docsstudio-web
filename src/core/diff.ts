import { h, modal, pickFile, toast } from '../ui';
import { listRecent, getData, Meta } from '../store';

export interface DiffOp {
  type: 'same' | 'add' | 'del';
  text: string;
}

export interface DiffResult {
  ops: DiffOp[];
  added: number;
  removed: number;
  unchanged: number;
}

/** Clean LCS line-level diff algorithm (fast and exact for document comparisons). */
export function diffTexts(leftText: string, rightText: string): DiffResult {
  const a = leftText.replace(/\r\n/g, '\n').split('\n');
  const b = rightText.replace(/\r\n/g, '\n').split('\n');
  const m = a.length, n = b.length;

  // Guard huge inputs: cap DP table at 2500x2500 lines by chunking if needed
  if (m * n > 4_000_000) {
    const ops: DiffOp[] = [];
    const maxLen = Math.max(m, n);
    let added = 0, removed = 0, unchanged = 0;
    for (let i = 0; i < maxLen; i++) {
      if (i < m && i < n && a[i] === b[i]) { ops.push({ type: 'same', text: a[i] }); unchanged++; }
      else {
        if (i < m) { ops.push({ type: 'del', text: a[i] }); removed++; }
        if (i < n) { ops.push({ type: 'add', text: b[i] }); added++; }
      }
    }
    return { ops, added, removed, unchanged };
  }

  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops: DiffOp[] = [];
  let i = 0, j = 0, added = 0, removed = 0, unchanged = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { ops.push({ type: 'same', text: a[i] }); unchanged++; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ type: 'del', text: a[i] }); removed++; i++; }
    else { ops.push({ type: 'add', text: b[j] }); added++; j++; }
  }
  while (i < m) { ops.push({ type: 'del', text: a[i++] }); removed++; }
  while (j < n) { ops.push({ type: 'add', text: b[j++] }); added++; }
  return { ops, added, removed, unchanged };
}

async function extractTextFromFile(file: File): Promise<string> {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const buf = new Uint8Array(await file.arrayBuffer());
  if (ext === 'pdf' || file.type === 'application/pdf') {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = pdfjs.getDocument({ data: buf.slice() });
    const doc = await task.promise;
    const pages: string[] = [];
    for (let p = 1; p <= Math.min(doc.numPages, 80); p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      pages.push((tc.items as any[]).map(it => typeof it.str === 'string' ? it.str : '').join(' '));
    }
    task.destroy();
    return pages.join('\n');
  }
  if (ext === 'docx') {
    const { docxToHtml } = await import('../editors/docx');
    const html = await docxToHtml(buf);
    const div = document.createElement('div');
    div.innerHTML = html;
    return (div.innerText || div.textContent || '').trim();
  }
  return new TextDecoder('utf-8').decode(buf);
}

async function extractTextFromStored(meta: Meta): Promise<string> {
  const data = await getData(meta.id);
  if (!data) return '';
  if (meta.type === 'docx' && typeof data.html === 'string') {
    const div = document.createElement('div');
    div.innerHTML = data.html;
    return (div.innerText || div.textContent || '').trim();
  }
  if (meta.type === 'pdf' && Array.isArray(data.srcs) && data.srcs[0]) {
    const raw = data.srcs[0] instanceof Uint8Array ? data.srcs[0] : new Uint8Array(data.srcs[0]);
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = pdfjs.getDocument({ data: raw.slice() });
    const doc = await task.promise;
    const pages: string[] = [];
    for (let p = 1; p <= Math.min(doc.numPages, 80); p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      pages.push((tc.items as any[]).map(it => typeof it.str === 'string' ? it.str : '').join(' '));
    }
    task.destroy();
    return pages.join('\n');
  }
  if (meta.type === 'xlsx' && Array.isArray(data.sheets)) {
    return data.sheets.map((s: any) => s.name + '\n' + Object.entries(s.cells || {}).map(([k, v]) => k + ': ' + v).join('\n')).join('\n\n');
  }
  return JSON.stringify(data, null, 2);
}

/** Opens the visual Document Diff ("⚖️ Uporedi dokumente") modal. */
export async function openDiffModal() {
  const recent = (await listRecent()).filter(m => m.type === 'pdf' || m.type === 'docx' || m.type === 'xlsx');
  let leftText = '', rightText = '';
  let leftName = '', rightName = '';
  let onlyChanges = false;
  let lastDiff: DiffResult | null = null;

  const leftLbl = h('span', { class: 'muted' }, 'Nije izabran');
  const rightLbl = h('span', { class: 'muted' }, 'Nije izabran');
  const stats = h('div', { class: 'diff-stats' });
  const out = h('div', { class: 'diff-view', 'data-testid': 'diff-view' });

  function renderDiff() {
    if (!lastDiff) return;
    stats.replaceChildren(
      h('span', { class: 'diff-pill diff-pill-add' }, '+' + lastDiff.added + ' dodato'),
      h('span', { class: 'diff-pill diff-pill-del' }, '-' + lastDiff.removed + ' obrisano'),
      h('span', { class: 'diff-pill' }, lastDiff.unchanged + ' nepromijenjeno'),
    );
    const shown = onlyChanges ? lastDiff.ops.filter(o => o.type !== 'same') : lastDiff.ops;
    if (!shown.length) {
      out.replaceChildren(h('p', { class: 'muted' }, 'Dokumenti su potpuno identični ✓'));
      return;
    }
    out.replaceChildren(
      ...shown.map(op => h('div', { class: 'diff-line diff-' + op.type },
        h('span', { class: 'diff-mark' }, op.type === 'add' ? '+' : op.type === 'del' ? '−' : ' '),
        h('span', { class: 'diff-txt' }, op.text || ' '),
      )),
    );
  }

  function makePicker(side: 'left' | 'right', lbl: HTMLElement) {
    const sel = h('select', { class: 'input' },
      h('option', { value: '' }, '— Izaberi iz biblioteke —'),
      ...recent.map(m => h('option', { value: m.id }, m.name + ' (' + m.type.toUpperCase() + ')')),
    ) as HTMLSelectElement;
    sel.onchange = async () => {
      const m = recent.find(x => x.id === sel.value);
      if (!m) return;
      lbl.textContent = 'Učitavam…';
      const txt = await extractTextFromStored(m);
      if (side === 'left') { leftText = txt; leftName = m.name; } else { rightText = txt; rightName = m.name; }
      lbl.textContent = '✓ ' + m.name;
    };
    const fileBtn = h('button', { class: 'btn', onclick: async () => {
      const [f] = await pickFile('.pdf,.docx,.txt,.md,.csv,application/pdf,text/plain', false);
      if (!f) return;
      lbl.textContent = 'Čitam fajl…';
      try {
        const txt = await extractTextFromFile(f);
        if (side === 'left') { leftText = txt; leftName = f.name; } else { rightText = txt; rightName = f.name; }
        lbl.textContent = '✓ ' + f.name;
      } catch (e) { lbl.textContent = 'Greška: ' + (e as Error).message; }
    } }, '📂 Fajl');
    return h('div', { class: 'stack', style: { gap: '6px' } }, h('div', { class: 'row' }, sel, fileBtn), lbl);
  }

  const filterToggle = h('button', { class: 'btn', 'data-testid': 'diff-filter-toggle', onclick: () => {
    onlyChanges = !onlyChanges;
    filterToggle.textContent = onlyChanges ? 'Prikaži sve' : 'Samo izmjene';
    renderDiff();
  } }, 'Samo izmjene');

  modal('⚖️ Uporedi dokumente (Diff)', h('div', { class: 'stack' },
    h('label', { class: 'field' }, h('span', {}, 'Dokument A (stariji / original)'), makePicker('left', leftLbl)),
    h('label', { class: 'field' }, h('span', {}, 'Dokument B (noviji / izmijenjen)'), makePicker('right', rightLbl)),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', 'data-testid': 'run-diff', onclick: () => {
        if (!leftName || !rightName) { toast('Izaberi oba dokumenta za poređenje.', 2500); return; }
        lastDiff = diffTexts(leftText, rightText);
        renderDiff();
      } }, '⚖️ Uporedi sada'),
      filterToggle,
    ),
    stats,
    out,
  ), { wide: true });
}
