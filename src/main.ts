import './style.css';
import { h, toast, confirmBox, pickFile, ask, fmtSize } from './ui';
import { listRecent, getMeta, getData, saveDoc, deleteDoc, newId, Meta, DocType, renameDoc, requestPersistence } from './store';

export interface EditorApi {
  meta: Meta;
  persist: (state: unknown) => Promise<void>;
  rename: (name: string) => Promise<void>;
  back: () => void;
}
type Mount = (root: HTMLElement, state: any, api: EditorApi) => (() => void) | void;

const loaders: Record<DocType, () => Promise<{ mount: Mount }>> = {
  pdf: () => import('./editors/pdf'),
  docx: () => import('./editors/docx'),
  xlsx: () => import('./editors/xlsx'),
  pptx: () => import('./editors/pptx'),
};
export const TYPE_INFO: Record<DocType, { label: string; icon: string; color: string }> = {
  pdf: { label: 'PDF', icon: 'PDF', color: '#e5484d' },
  docx: { label: 'Word', icon: 'W', color: '#2f5bea' },
  xlsx: { label: 'Excel', icon: 'X', color: '#1f9d55' },
  pptx: { label: 'PowerPoint', icon: 'P', color: '#e2733b' },
};

const app = document.getElementById('app')!;
let cleanup: (() => void) | void;

function badge(t: DocType) { const i = TYPE_INFO[t]; return h('span', { class: 'badge', style: { background: i.color } }, i.icon); }

export async function createDoc(type: DocType, name: string, state: unknown) {
  const meta: Meta = { id: newId(), name, type, updated: Date.now() };
  await saveDoc(meta, state);
  location.hash = '#/edit/' + meta.id;
}

async function newOf(type: DocType) {
  if (type === 'docx') return createDoc('docx', 'Novi dokument', { html: '<h1>Novi dokument</h1><p><br></p>' });
  if (type === 'xlsx') { const { newWorkbook } = await import('./core/xlsxio'); return createDoc('xlsx', 'Nova tabela', { sheets: newWorkbook(), active: 0 }); }
  if (type === 'pptx') { const { newPres } = await import('./core/pptmodel'); return createDoc('pptx', 'Nova prezentacija', newPres()); }
  if (type === 'pdf') { const { blankPdf } = await import('./core/pdfops'); const b = await blankPdf(); return createDoc('pdf', 'Novi PDF', { srcs: [b], pages: [{ src: 0, index: 0, rot: 0, key: newId() }], annots: {}, flatten: false }); }
}

export async function importFile(file: File) {
  const name = file.name.replace(/\.[^.]+$/, '');
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const buf = new Uint8Array(await file.arrayBuffer());
  try {
    if (ext === 'pdf' || file.type === 'application/pdf') {
      const { PDFDocument } = await import('pdf-lib');
      const d = await PDFDocument.load(buf, { ignoreEncryption: true });
      const pages = d.getPages().map((_, i) => ({ src: 0, index: i, rot: 0, key: newId() }));
      return createDoc('pdf', name, { srcs: [buf], pages, annots: {}, flatten: false });
    }
    if (ext === 'docx') {
      const { docxToHtml } = await import('./editors/docx');
      return createDoc('docx', name, { html: await docxToHtml(buf) });
    }
    if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'ods') {
      const { fromXlsx } = await import('./core/xlsxio');
      return createDoc('xlsx', name, { sheets: fromXlsx(buf, ext === 'csv'), active: 0 });
    }
    if (ext === 'pptx') {
      const { pptxToPres } = await import('./core/pptmodel');
      return createDoc('pptx', name, await pptxToPres(buf));
    }
    if (ext === 'doc' || ext === 'ppt') toast('Stari .' + ext + ' format nije podržan. Sačuvaj ga kao .' + ext + 'x pa probaj ponovo.', 4000);
    else toast('Ovaj tip fajla nije podržan: .' + ext, 3500);
  } catch (e) {
    console.error(e);
    toast('Fajl se ne može otvoriti: ' + (e as Error).message, 4000);
  }
}

async function home() {
  document.title = 'DocsStudio';
  const list = h('div', { class: 'recent-list' }, h('p', { class: 'muted' }, 'Učitavam…'));
  const openBtn = h('button', { class: 'btn primary big', 'data-testid': 'open-file', onclick: async () => {
    const files = await pickFile('.pdf,.docx,.xlsx,.xls,.csv,.ods,.pptx,application/pdf');
    if (files[0]) await importFile(files[0]);
  } }, '📂 Otvori fajl');
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;
  const page = h('div', { class: 'home' },
    h('header', { class: 'home-head' }, h('div', { class: 'logo' }, 'D'), h('div', {}, h('h1', {}, 'DocsStudio'), h('p', { class: 'muted' }, 'Tvoji dokumenti ostaju na ovom uređaju.'))),
    openBtn,
    h('h2', { class: 'section' }, 'Novi dokument'),
    h('div', { class: 'new-grid' },
      (['docx', 'xlsx', 'pptx', 'pdf'] as DocType[]).map(t => h('button', { class: 'new-card', 'data-testid': 'new-' + t, onclick: () => newOf(t) }, badge(t),
        h('span', {}, t === 'docx' ? 'Word dokument' : t === 'xlsx' ? 'Excel tabela' : t === 'pptx' ? 'Prezentacija' : 'Prazan PDF')))),
    h('h2', { class: 'section' }, 'Nedavni fajlovi'),
    list,
    isIos && !standalone ? h('div', { class: 'hint' }, h('strong', {}, 'Instaliraj na iPhone: '), 'u Safariju dodirni ', h('b', {}, 'Podijeli'), ' (kvadrat sa strelicom), pa ', h('b', {}, 'Dodaj na početni ekran'), '. Nakon toga radi i bez interneta.') : null,
    h('p', { class: 'foot muted' }, 'DocsStudio Web 1.0 · radi offline · ništa se ne šalje na server'));
  app.replaceChildren(page);
  const recent = await listRecent();
  list.replaceChildren(...(recent.length ? recent.map(m => h('div', { class: 'recent' },
    h('button', { class: 'recent-open', onclick: () => { location.hash = '#/edit/' + m.id; } }, badge(m.type),
      h('span', { class: 'recent-text' }, h('strong', {}, m.name), h('small', {}, TYPE_INFO[m.type].label + ' · ' + new Date(m.updated).toLocaleString('sr-Latn', { dateStyle: 'medium', timeStyle: 'short' }) + (m.size ? ' · ' + fmtSize(m.size) : '')))),
    h('button', { class: 'icon-btn', 'aria-label': 'Preimenuj', onclick: async () => { const n = await ask('Preimenuj', { value: m.name }); if (n) { await renameDoc(m.id, n.trim()); home(); } } }, '✎'),
    h('button', { class: 'icon-btn', 'aria-label': 'Obriši', onclick: async () => { if (await confirmBox('Obriši fajl', 'Obrisati "' + m.name + '" iz DocsStudio? Fajl će nestati sa ovog uređaja.')) { await deleteDoc(m.id); home(); } } }, '🗑')))
    : [h('p', { class: 'muted empty' }, 'Još nema fajlova. Otvori fajl iz aplikacije Fajlovi ili napravi novi.')]));
}

async function openEditor(id: string) {
  const meta = await getMeta(id);
  if (!meta) { toast('Fajl nije pronađen'); location.hash = '#/'; return; }
  const state = await getData(id);
  app.replaceChildren(h('div', { class: 'loading' }, 'Otvaram…'));
  const { mount } = await loaders[meta.type]();
  document.title = meta.name + ' · DocsStudio';
  const root = h('div', { class: 'editor editor-' + meta.type });
  app.replaceChildren(root);
  const api: EditorApi = {
    meta,
    persist: async (s) => { try { await saveDoc(meta, s); } catch (e) { console.error(e); toast('Čuvanje nije uspjelo: ' + (e as Error).message); } },
    rename: async (n) => { meta.name = n; document.title = n + ' · DocsStudio'; await renameDoc(meta.id, n); },
    back: () => { location.hash = '#/'; },
  };
  cleanup = mount(root, state, api);
}

async function route() {
  try { if (typeof cleanup === 'function') cleanup(); } catch (e) { console.error(e); }
  cleanup = undefined;
  const m = /^#\/edit\/(.+)$/.exec(location.hash);
  if (m) await openEditor(decodeURIComponent(m[1]));
  else await home();
}
window.addEventListener('hashchange', route);
route();
requestPersistence();

// Files dropped on desktop
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) importFile(f); });

// Service worker (offline)
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  import('virtual:pwa-register').then(({ registerSW }) => {
    const update = registerSW({
      onNeedRefresh() { toast('Nova verzija je spremna, osvježavam…'); setTimeout(() => update(true), 1200); },
      onOfflineReady() { toast('DocsStudio sada radi i bez interneta ✓'); },
    });
  }).catch(() => { /* */ });
}

export { app };
