import './style.css';
import { h, toast, confirmBox, pickFile, ask, fmtSize } from './ui';
import { LANGS, isLang, t, getLang, setLang, onLangChange, locale, Lang } from './i18n';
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
export const APP_VERSION = '1.1';

function langSwitch() {
  const sel = h('select', { class: 'lang-select', 'data-testid': 'lang-select', 'aria-label': t('language') },
    LANGS.map(l => h('option', { value: l.id, selected: getLang() === l.id, lang: l.id === 'sr' ? 'sr-Latn' : l.id }, l.label))) as HTMLSelectElement;
  sel.addEventListener('change', () => { if (isLang(sel.value)) setLang(sel.value); });
  return sel;
}
let cleanup: (() => void) | void;

function badge(t: DocType) { const i = TYPE_INFO[t]; return h('span', { class: 'badge', style: { background: i.color } }, i.icon); }

export async function createDoc(type: DocType, name: string, state: unknown) {
  const meta: Meta = { id: newId(), name, type, updated: Date.now() };
  await saveDoc(meta, state);
  location.hash = '#/edit/' + meta.id;
}

async function newOf(type: DocType) {
  if (type === 'docx') return createDoc('docx', t('defDocx'), { html: '<h1>' + t('defDocx') + '</h1><p><br></p>' });
  if (type === 'xlsx') { const { newWorkbook } = await import('./core/xlsxio'); return createDoc('xlsx', t('defXlsx'), { sheets: newWorkbook(t('defSheet')), active: 0 }); }
  if (type === 'pptx') { const { newPres } = await import('./core/pptmodel'); return createDoc('pptx', t('defPptx'), newPres({ title: t('slideTitleText'), subtitle: t('slideSubtitleText'), heading: t('slideHeadingText'), body: t('slideBodyText') })); }
  if (type === 'pdf') { const { blankPdf } = await import('./core/pdfops'); const b = await blankPdf(); return createDoc('pdf', t('defPdf'), { srcs: [b], pages: [{ src: 0, index: 0, rot: 0, key: newId() }], annots: {}, flatten: false }); }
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
    if (ext === 'doc' || ext === 'ppt') toast(t('oldFormat', { ext }), 4000);
    else toast(t('unsupportedType', { ext }), 3500);
  } catch (e) {
    console.error(e);
    toast(t('cannotOpen', { msg: (e as Error).message === 'INVALID_PPTX' ? t('invalidPptx') : (e as Error).message }), 4000);
  }
}

async function home() {
  document.title = 'DocsStudio';
  const list = h('div', { class: 'recent-list' }, h('p', { class: 'muted' }, t('loading')));
  const openBtn = h('button', { class: 'btn primary big', 'data-testid': 'open-file', onclick: async () => {
    const files = await pickFile('.pdf,.docx,.xlsx,.xls,.csv,.ods,.pptx,application/pdf');
    if (files[0]) await importFile(files[0]);
  } }, t('openFile'));
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;
  const page = h('div', { class: 'home' },
    h('header', { class: 'home-head' }, h('div', { class: 'logo' }, 'D'), h('div', {}, h('h1', {}, 'DocsStudio'), h('p', { class: 'muted' }, t('tagline'))), langSwitch()),
    openBtn,
    h('h2', { class: 'section' }, t('newDocument')),
    h('div', { class: 'new-grid' },
      (['docx', 'xlsx', 'pptx', 'pdf'] as DocType[]).map(ty => h('button', { class: 'new-card', 'data-testid': 'new-' + ty, onclick: () => newOf(ty) }, badge(ty),
        h('span', {}, ty === 'docx' ? t('wordDoc') : ty === 'xlsx' ? t('excelSheet') : ty === 'pptx' ? t('presentation') : t('blankPdf'))))),
    h('h2', { class: 'section' }, t('recentFiles')),
    list,
    isIos && !standalone ? h('div', { class: 'hint' }, h('strong', {}, t('installHintTitle')), t('installHint1'), h('b', {}, t('installHintShare')), t('installHint2'), h('b', {}, t('installHintAdd')), t('installHint3')) : null,
    h('p', { class: 'foot muted' }, t('footer', { v: APP_VERSION })));
  app.replaceChildren(page);
  const recent = await listRecent();
  list.replaceChildren(...(recent.length ? recent.map(m => h('div', { class: 'recent' },
    h('button', { class: 'recent-open', onclick: () => { location.hash = '#/edit/' + m.id; } }, badge(m.type),
      h('span', { class: 'recent-text' }, h('strong', {}, m.name), h('small', {}, TYPE_INFO[m.type].label + ' · ' + new Date(m.updated).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) + (m.size ? ' · ' + fmtSize(m.size) : '')))),
    h('button', { class: 'icon-btn', 'aria-label': t('rename'), onclick: async () => { const n = await ask(t('rename'), { value: m.name }); if (n) { await renameDoc(m.id, n.trim()); home(); } } }, '✎'),
    h('button', { class: 'icon-btn', 'aria-label': t('delete'), onclick: async () => { if (await confirmBox(t('deleteFileTitle'), t('deleteFileText', { name: m.name }))) { await deleteDoc(m.id); home(); } } }, '🗑')))
    : [h('p', { class: 'muted empty' }, t('noFiles'))]));
}

async function openEditor(id: string) {
  const meta = await getMeta(id);
  if (!meta) { toast(t('fileNotFound')); location.hash = '#/'; return; }
  const state = await getData(id);
  app.replaceChildren(h('div', { class: 'loading' }, t('opening')));
  const { mount } = await loaders[meta.type]();
  document.title = meta.name + ' · DocsStudio';
  const root = h('div', { class: 'editor editor-' + meta.type });
  app.replaceChildren(root);
  const api: EditorApi = {
    meta,
    persist: async (s) => { try { await saveDoc(meta, s); } catch (e) { console.error(e); toast(t('saveFailed', { msg: (e as Error).message })); } },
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
onLangChange(() => { route(); });
route();
requestPersistence();

// Files dropped on desktop
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) importFile(f); });

// Service worker (offline)
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  import('virtual:pwa-register').then(({ registerSW }) => {
    let reg: ServiceWorkerRegistration | undefined;
    registerSW({
      immediate: true,
      onRegisteredSW(_url, r) {
        reg = r;
        if (r) setInterval(() => r.update().catch(() => { /* offline */ }), 60 * 60 * 1000);
      },
      onOfflineReady() { toast(t('offlineReady')); },
    });
    // Check for a new version whenever the app comes back to the foreground (reopening an installed PWA).
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg?.update().catch(() => { /* */ }); });
  }).catch(() => { /* */ });
}

export { app };
