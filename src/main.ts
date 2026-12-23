import { tr, trx } from './i18n6';
import { t7 } from './i18n7';
import { t71 } from './i18n71';
import { migrate70to71 } from './utils/cases';
import { dashboardStrip, openCasesModal } from './utils/casesUi';
import { tools71, openToolsModal, openPhoneWifiModal } from './utils/safetyUi';
import { openCommandPalette } from './utils/commandPalette';
import './style.css';
import { applyTheme } from './utils/theme';
import { buildInboxHome, setHomeView } from './utils/inboxHome';
import { h, toast, confirmBox, pickFile, ask, fmtSize, closeTopOverlay, closeAllOverlays } from './ui';
import { LANGS, isLang, t, getLang, setLang, onLangChange, locale, Lang } from './i18n';
import { listRecent, getMeta, getData, saveDoc, putDoc, deleteDoc, newId, Meta, DocType, renameDoc, requestPersistence, cloudAll } from './store';
import { searchDocuments, removeFromSearchIndex, indexDocument } from './utils/searchIndex';
import { recordVersion, moveToTrash, openTrashModal } from './utils/versions';
import { loadInboxMap, countInboxAttention, statusMeta, openSmartInboxModal } from './utils/smartInbox';
import { loadWalletCards, getWalletExpiryAlerts, openDocWalletModal } from './utils/docWallet';
import { bridge, base64ToBytes } from './android';
import { initSync, scheduleSync, ensureLocal } from './sync';
import { syncChip, finishRedirectSignIn } from './sync/ui';
import { recordOpenDoc } from './editors/common';
import { DOC_TAGS, DocTag, loadDocTags, setDocTag, loadVault, isVaultSessionUnlocked, isDocLocked, toggleDocLock, openVaultModal } from './core/vault';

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
applyTheme();
import { IMG_EXT, buildLaunchFile, detectMagicFromBytes, mimeForImageExt } from './core/filedetect';

export const APP_VERSION = '4.2.10';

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
  void indexDocument({ id: meta.id, title: meta.name, type: meta.type, text: typeof (state as any)?.html === 'string' ? (state as any).html.replace(/<[^>]+>/g, ' ') : '' }).catch(() => undefined);
  bridge?.onSaved(meta.id, meta.name, meta.type);
  scheduleSync();
  location.hash = '#/edit/' + meta.id;
}

async function newOf(type: DocType) {
  if (type === 'docx') return createDoc('docx', t('defDocx'), { html: '<h1>' + t('defDocx') + '</h1><p><br></p>' });
  if (type === 'xlsx') { const { newWorkbook } = await import('./core/xlsxio'); return createDoc('xlsx', t('defXlsx'), { sheets: newWorkbook(t('defSheet')), active: 0 }); }
  if (type === 'pptx') { const { newPres } = await import('./core/pptmodel'); return createDoc('pptx', t('defPptx'), newPres({ title: t('slideTitleText'), subtitle: t('slideSubtitleText'), heading: t('slideHeadingText'), body: t('slideBodyText') })); }
  if (type === 'pdf') { const { blankPdf } = await import('./core/pdfops'); const b = await blankPdf(); return createDoc('pdf', t('defPdf'), { srcs: [b], pages: [{ src: 0, index: 0, rot: 0, key: newId() }], annots: {}, flatten: false }); }
}

const extOf = (name: string) => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : ''; };
const isImage = (f: File) => IMG_EXT.test(extOf(f.name)) || f.type.startsWith('image/');
/** One or more photos/scans -> a new PDF (one page per image). */
export async function importImages(files: File[]) {
  try {
    const { loadImageScaled, readAsDataURL } = await import('./ui');
    const { dataUrlBytes } = await import('./core/pdfops');
    const { imagesToPdf } = await import('./core/pdftools');
    const imgs = [];
    for (const f of files) { const { url, w, h: hh } = await loadImageScaled(await readAsDataURL(f), 2400); const { bytes, mime } = dataUrlBytes(url); imgs.push({ bytes, mime, w, h: hh }); }
    const b = await imagesToPdf(imgs, 'a4');
    return createDoc('pdf', files[0].name.replace(/\.[^.]+$/, '') || t('defPdf'), { srcs: [b], pages: imgs.map((_, i) => ({ src: 0, index: i, rot: 0, key: newId() })), annots: {}, flatten: false });
  } catch (e) { console.error(e); toast(t('cannotOpen', { msg: (e as Error).message }), 4000); }
}
export async function importFiles(files: File[]) {
  if (files.length > 1 && files.every(isImage)) return importImages(files);
  if (files[0]) return importFile(files[0]);
}
export async function importFile(file: File) {
  const name = file.name.replace(/\.[^.]+$/, '') || file.name;
  const ext = extOf(file.name);
  let buf: Uint8Array = new Uint8Array(await file.arrayBuffer());
  const detected = detectMagicFromBytes(buf);
  const detectedImg = detected && detected.mime.startsWith('image/') ? detected : null;
  try {
    if (IMG_EXT.test(ext) || file.type.startsWith('image/') || detectedImg) {
      const imgMime = file.type.startsWith('image/') ? file.type : (detectedImg?.mime || mimeForImageExt(ext));
      const imgFile = imgMime && imgMime !== file.type
        ? new File([buf as BlobPart], file.name, { type: imgMime })
        : file;
      return importImages([imgFile]);
    }
    if (ext === 'pdf' || file.type === 'application/pdf' || detected?.ext === 'pdf') {
      const { PDFDocument } = await import('pdf-lib');
      const { unlockPdf } = await import('./editors/pdftools-ui');
      const unlocked = await unlockPdf(buf, file.name);
      if (!unlocked) return;
      buf = unlocked;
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
    if (ext === 'xml' || file.type === 'application/xml' || file.type === 'text/xml' || detected?.ext === 'xml') {
      const xmlText = new TextDecoder('utf-8', { fatal: false }).decode(buf);
      const { parseEInvoiceXml, openEInvoiceModal } = await import('./utils/einvoice');
      const inv = await parseEInvoiceXml(xmlText, false);
      if (inv) { openEInvoiceModal(inv, file.name); return; }
      toast('XML fajl nije prepoznat kao XRechnung / ZUGFeRD e-račun.', 3500);
      return;
    }
    if (ext === 'doc' || ext === 'ppt') toast(t('oldFormat', { ext }), 4000);
    else toast(t('unsupportedType', { ext: ext || file.type || '?' }), 3500);
  } catch (e) {
    console.error(e);
    toast(t('cannotOpen', { msg: (e as Error).message === 'INVALID_PPTX' ? t('invalidPptx') : (e as Error).message }), 4000);
  }
}

let homeTurn = 0;
async function home() {
  const mine = ++homeTurn;
  document.title = 'DocsStudio';
  const openBtn = h('button', { class: 'btn primary big', 'data-testid': 'open-file', onclick: async () => {
    const files = await pickFile('.pdf,.docx,.xlsx,.xls,.csv,.ods,.pptx,.xml,application/pdf,application/xml,text/xml,image/*', true);
    if (files.length) await importFiles(files);
  } }, t('openFile'));
  const openPdfBytesDoc = async (bytes: Uint8Array, name: string) => {
    const { PDFDocument } = await import('pdf-lib');
    const d = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const pages = d.getPages().map((_, i) => ({ src: 0, index: i, rot: 0, key: newId() }));
    await createDoc('pdf', name, { srcs: [bytes], pages, annots: {}, flatten: false });
  };
  const launchScanner = async () => {
    const { openScannerModal } = await import('./core/scanner');
    openScannerModal(
      (bytes, name) => openPdfBytesDoc(bytes, name),
      (html, name) => createDoc('docx', name, { html }),
    );
  };
  // "Skeniraj kamerom & OCR": multi-page camera/photo scanner with document filters, PDF export & OCR
  const scanBtn = h('button', { class: 'btn big scan-btn', 'data-testid': 'scan-doc', onclick: () => launchScanner() }, '📷 ' + t('scanDoc') + ' / OCR');
  const pdfToolsBtn = h('button', { class: 'btn big scan-btn', 'data-testid': 'home-pdf-tools', onclick: async () => {
    const { openBatchPdfModal } = await import('./core/batchpdf');
    openBatchPdfModal({ onOpenPdfBytes: openPdfBytesDoc, onOpenScanner: () => launchScanner() });
  } }, tr('pdfTools'));
  const diffBtn = h('button', { class: 'btn big scan-btn', 'data-testid': 'home-diff', onclick: async () => {
    const { openDiffModal } = await import('./core/diff');
    await openDiffModal();
  } }, tr('compareDocs'));
  const vault = loadVault();
  const vaultUnlocked = isVaultSessionUnlocked();
  const vaultBtn = h('button', { class: 'btn big scan-btn', 'data-testid': 'home-vault', onclick: () => openVaultModal(() => home()) },
    !vault ? tr('vaultNew') : vaultUnlocked ? tr('vaultOpen') : tr('vaultLocked'));
  const giroBtn = h('button', { class: 'btn big scan-btn', 'data-testid': 'home-girocode', onclick: async () => {
    const { openGiroCodeModal } = await import('./utils/girocode');
    openGiroCodeModal();
  } }, tr('giro'));
  const trashBtn = h('button', { class: 'btn big scan-btn', 'data-testid': 'home-trash', onclick: () => openTrashModal(async (it) => {
    await putDoc(it.meta, it.data);
    bridge?.onSaved(it.meta.id, it.meta.name, it.meta.type);
    scheduleSync();
  }, () => home()) }, tr('trash'));
  const backupBtn = h('button', { class: 'btn big scan-btn', 'data-testid': 'home-backup', onclick: async () => {
    const { openBackupModal } = await import('./utils/backup');
    openBackupModal(() => home());
  } }, tr('backup'));
  const wifiBtn = bridge?.startWifiTransfer ? h('button', { class: 'btn big scan-btn', 'data-testid': 'home-wifi', onclick: () => openPhoneWifiModal() }, tr('wifi')) : null;

  const globalSearchInput = h('input', {
    class: 'recent-filter global-search',
    type: 'search',
    placeholder: tr('searchAll'),
    'aria-label': 'Pretraga svih dokumenata po sadržaju',
    'data-testid': 'global-search',
  }) as HTMLInputElement;
  const globalSearchResults = h('div', { class: 'search-results', 'data-testid': 'global-search-results', style: { display: 'none' } });
  let searchTimer: number | undefined;
  globalSearchInput.oninput = () => {
    clearTimeout(searchTimer);
    const q = globalSearchInput.value.trim();
    if (!q) { globalSearchResults.style.display = 'none'; globalSearchResults.replaceChildren(); return; }
    searchTimer = window.setTimeout(async () => {
      const hits = await searchDocuments(q);
      const vNow = loadVault();
      const unlockedNow = isVaultSessionUnlocked();
      const allowed = hits.filter(hit => !(vNow && !unlockedNow && isDocLocked(hit.id)));
      globalSearchResults.style.display = '';
      if (!allowed.length) {
        globalSearchResults.replaceChildren(h('p', { class: 'muted', style: { margin: '6px 0' } }, 'Nema pogodaka u indeksiranom sadržaju dokumenata.'));
        return;
      }
      globalSearchResults.replaceChildren(
        ...allowed.map(hit => h('button', {
          class: 'recent recent-open search-hit',
          'data-testid': 'search-hit',
          onclick: () => { location.hash = '#/edit/' + encodeURIComponent(hit.id); },
        },
          badge((hit.type as DocType) || 'pdf'),
          h('span', { class: 'recent-text' },
            h('strong', {}, hit.title + (hit.page ? ' (str. ' + hit.page + ')' : '')),
            h('small', { class: 'muted' }, hit.snippet),
          ),
        )),
      );
    }, 150);
  };
  const filter = h('input', { class: 'recent-filter', type: 'search', placeholder: t('filterFiles'), 'aria-label': t('filterFiles'), 'data-testid': 'recent-filter', style: { display: 'none' } }) as HTMLInputElement;
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;
  const inboxMapNow = loadInboxMap();
  const inboxAttn = countInboxAttention(inboxMapNow);
  const walletBanner = h('div', { style: { display: 'none' } });
  void loadWalletCards().then(cards => {
    const alerts = getWalletExpiryAlerts(cards);
    if (alerts.length > 0) {
      walletBanner.style.display = '';
      walletBanner.className = 'v6-alert warn';
      walletBanner.setAttribute('data-testid', 'home-wallet-expiry-banner');
      walletBanner.replaceChildren(
        h('span', {}, '🪪 ' + t71('walletSoon', { n: alerts.length }) + ' · ' + alerts[0].card.title),
        h('button', { class: 'btn', onclick: () => openDocWalletModal((id) => { location.hash = '#/edit/' + id; }, () => home()) }, tr('wallet')),
      );
    }
  });


  const tools = tools71({ onChanged: () => { if (!/^#\/edit\//.test(location.hash)) home(); }, onImport: f => importFile(f) });
  const strip = h('div', {});
  void dashboardStrip(() => { if (!/^#\/edit\//.test(location.hash)) home(); }).then(el => { if (el) strip.append(el); }).catch(e => console.error(e));
  const triggerCommandPalette = () => {
    void openCommandPalette({
      onNewDoc: (tp) => { void newOf(tp); },
      onOpenDoc: (id) => { location.hash = '#/edit/' + id; },
      onSmartInbox: () => { void openSmartInboxModal((id) => { location.hash = '#/edit/' + id; }, () => home()); },
      onBehoerden: async () => {
        const { openBehoerdenModal } = await import('./utils/behoerden');
        await openBehoerdenModal({ docName: 'Letter', text: '', onCreateReplyDoc: (title, html) => { void createDoc('docx', title, { html }); } });
      },
      onWallet: () => { void openDocWalletModal((id) => { location.hash = '#/edit/' + id; }, () => home()); },
      onBills: async () => {
        const { openBillsTrackerModal } = await import('./utils/billsTracker');
        await openBillsTrackerModal(() => home());
      },
      onArbeitszeit: async () => {
        const { openArbeitszeitModal } = await import('./utils/arbeitszeit');
        openArbeitszeitModal();
      },
      onConvert: async () => {
        const { openConvertCenterModal } = await import('./utils/convertCenter');
        openConvertCenterModal();
      },
      onVault: () => openVaultModal(() => home()),
      onBackup: async () => { const { openBackupModal } = await import('./utils/backup'); openBackupModal(() => home()); },
      onTrash: () => trashBtn.click(),
      extra: tools.map(x => ({ id: 'cmd-' + x.id, label: x.icon + ' ' + t71(x.label), keywords: x.keywords, run: x.run })),
      onRefreshHome: () => home(),
    });
  };
  (window as any).__dsOpenCommandPalette = triggerCommandPalette;

  const v6Hub = h('div', { class: 'v6-hub', 'data-testid': 'v6-hub' },
    h('button', { class: 'v6-hub-btn', 'data-testid': 'home-cmd-btn', title: 'Ctrl+K', onclick: triggerCommandPalette }, h('span', {}, t7('cmdTitle'))),
    h('button', { class: 'v6-hub-btn', 'data-testid': 'home-smart-inbox', onclick: () => openSmartInboxModal((id) => { location.hash = '#/edit/' + id; }, () => home()) },
      h('span', {}, tr('inbox')),
      inboxAttn > 0 ? h('span', { class: 'v6-badge-count', 'data-testid': 'inbox-badge-count' }, String(inboxAttn)) : null,
    ),
    h('button', { class: 'v6-hub-btn', 'data-testid': 'home-behoerden', onclick: async () => {
      const { openBehoerdenModal } = await import('./utils/behoerden');
      await openBehoerdenModal({
        docName: 'Letter',
        text: '',
        onCreateReplyDoc: (title, html) => { void createDoc('docx', title, { html }); },
      });
    } }, h('span', {}, tr('behoerden'))),
    h('button', { class: 'v6-hub-btn', 'data-testid': 'home-wallet', onclick: () => openDocWalletModal((id) => { location.hash = '#/edit/' + id; }, () => home()) },
      h('span', {}, tr('wallet'))),
    h('button', { class: 'v6-hub-btn', 'data-testid': 'home-bills', onclick: async () => {
      const { openBillsTrackerModal } = await import('./utils/billsTracker');
      await openBillsTrackerModal(() => home());
    } }, h('span', {}, tr('bills'))),
    h('button', { class: 'v6-hub-btn', 'data-testid': 'home-arbeitszeit', onclick: async () => {
      const { openArbeitszeitModal } = await import('./utils/arbeitszeit');
      openArbeitszeitModal();
    } }, h('span', {}, tr('work'))),
    h('button', { class: 'v6-hub-btn', 'data-testid': 'home-convert', onclick: async () => {
      const { openConvertCenterModal } = await import('./utils/convertCenter');
      openConvertCenterModal();
    } }, h('span', {}, tr('convert'))),
    h('button', { class: 'v6-hub-btn', 'data-testid': 'home-cases', onclick: () => openCasesModal({ onChanged: () => { if (!/^#\/edit\//.test(location.hash)) home(); } }) }, h('span', {}, '📂 ' + t71('hubCases'))),
    h('button', { class: 'v6-hub-btn', 'data-testid': 'home-tools71', onclick: () => openToolsModal(tools) }, h('span', {}, '🧩 ' + t71('hubTools'))),
  );

  const [recent, clouds, { TEMPLATES }] = await Promise.all([listRecent(), cloudAll(), import('./core/templates')]);
  // a newer refresh has started meanwhile, or a document was opened: do not put an old start screen on top of it
  if (mine !== homeTurn || /^#\/edit\//.test(location.hash)) return;
  const tagsMap = loadDocTags();
  let activeTag: DocTag | 'ALL' = 'ALL';
  const tagBar = h('div', { class: 'tag-bar', 'data-testid': 'tag-bar' });
  const isHidden = (id: string) => !!vault && !vaultUnlocked && isDocLocked(id);
  const lockedCount = recent.filter(m => isHidden(m.id)).length;
  const lockedRow = lockedCount ? h('button', { class: 'recent recent-open drive-import-row', 'data-testid': 'vault-locked-banner', onclick: () => openVaultModal(() => home()) },
    h('span', { class: 'badge', style: { background: '#475569' } }, '🔒'),
    h('span', { class: 'recent-text' }, h('strong', {}, '🔒 ' + lockedCount), h('small', { class: 'muted' }, t7('vaultUnlockTitle')))) : null;
  if (recent.length > 3) filter.style.display = '';

  const rowTools = (m: Meta): HTMLElement[] => {
    const curTag = tagsMap[m.id], locked = isDocLocked(m.id);
    return [
        h('button', { class: 'icon-btn', title: 'Tag / Sef', 'aria-label': 'Tag ili Sef', onclick: async () => {
          const { choose } = await import('./ui');
          const act = await choose(m.name, [
            ...DOC_TAGS.map(tg => ({ value: 'tag:' + tg, label: '🏷️ ' + trx('tag:' + tg, tg) + (curTag === tg ? ' ✓' : '') })),
            ...(curTag ? [{ value: 'tag:clear', label: t7('tagRemove') }] : []),
            { value: 'lock', label: locked ? '🔓 ' + t7('vaultUnlock') : t7('vaultLockNow') },
          ]);
          if (!act) return;
          if (act === 'lock') {
            if (!loadVault()) { openVaultModal(() => { toggleDocLock(m.id); home(); }); return; }
            const nowLocked = toggleDocLock(m.id);
            toast(nowLocked ? 'Dokument zaključan u Sef 🔒' : 'Dokument otključan 🔓');
            home();
          } else if (act === 'tag:clear') {
            setDocTag(m.id, null); home();
          } else if (act.startsWith('tag:')) {
            setDocTag(m.id, act.slice(4) as DocTag); home();
          }
        } }, '🏷️'),
        h('button', { class: 'icon-btn', 'aria-label': t('rename'), onclick: async () => { const n = await ask(t('rename'), { value: m.name }); if (n) { await renameDoc(m.id, n.trim()); home(); } } }, '✎'),
        h('button', { class: 'icon-btn', 'aria-label': t('delete'), onclick: async () => { if (await confirmBox(t('deleteFileTitle'), t('deleteFileText', { name: m.name }))) { const prevData = await getData(m.id); await moveToTrash(m, prevData); await deleteDoc(m.id); await removeFromSearchIndex(m.id); scheduleSync(); toast(t7('trashTitle') + ' ✓', 2200); home(); } } }, '🗑'),
    ];
  };
  const inboxHome = buildInboxHome({
    docs: recent.filter(m => !isHidden(m.id)),
    lockedRow,
    header: { sync: syncChip(), lang: langSwitch(), tagline: t('tagline'), offline: !!bridge || !!navigator.serviceWorker?.controller },
    search: { input: globalSearchInput, results: globalSearchResults },
    alerts: [walletBanner],
    openButton: openBtn,
    tagBar, filter,
    tagMatches: id => activeTag === 'ALL' || tagsMap[id] === activeTag,
    badge: m => badge(m.type),
    rowTitle: m => [(isDocLocked(m.id) ? '🔒 ' : '') + m.name, tagsMap[m.id] ? h('span', { class: 'doc-tag-badge' }, trx('tag:' + tagsMap[m.id], tagsMap[m.id]!)) : null],
    rowSub: m => TYPE_INFO[m.type].label + ' · ' + new Date(m.updated).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) + (m.size ? ' · ' + fmtSize(m.size) : '') + (clouds[m.id]?.pending ? ' · ☁️ ' + t('syncCloudOnly') : ''),
    rowTools,
    emptyText: t('noFiles'),
    noMatchText: t('noMatches'),
    extras: [
      v6Hub,
      strip,
      h('div', { class: 'home-actions' }, scanBtn, pdfToolsBtn, diffBtn, vaultBtn, giroBtn, trashBtn, backupBtn, wifiBtn),
    h('h2', { class: 'section' }, t('newDocument')),
    h('div', { class: 'new-grid' },
      (['docx', 'xlsx', 'pptx', 'pdf'] as DocType[]).map(ty => h('button', { class: 'new-card', 'data-testid': 'new-' + ty, onclick: () => newOf(ty) }, badge(ty),
        h('span', {}, ty === 'docx' ? t('wordDoc') : ty === 'xlsx' ? t('excelSheet') : ty === 'pptx' ? t('presentation') : t('blankPdf'))))),
    h('h2', { class: 'section' }, tr('templates')),
    h('div', { class: 'tpl-grid', 'data-testid': 'home-templates' },
      ...(TEMPLATES.map(tpl =>
        h('button', { class: 'tpl-card', 'data-testid': 'tpl-' + tpl.id, onclick: () => createDoc(tpl.type, tpl.title, tpl.buildState()) },
          h('span', { class: 'tpl-icon' }, tpl.icon),
          h('span', { class: 'tpl-meta' }, h('strong', {}, trx(tpl.id + ':t', tpl.title)), h('small', { class: 'muted' }, trx(tpl.id + ':s', tpl.subtitle))),
        ),
      )),
    ),
    ],
    foot: [
      ...(isIos && !standalone ? [h('div', { class: 'hint' }, h('strong', {}, t('installHintTitle')), t('installHint1'), h('b', {}, t('installHintShare')), t('installHint2'), h('b', {}, t('installHintAdd')), t('installHint3'))] : []),
      h('p', { class: 'foot muted' }, t('footer', { v: APP_VERSION }) + ' · ' + tr('offline')),
    ],
    openDoc: id => { location.hash = '#/edit/' + id; },
    importFiles,
    createReply: (title, html) => { void createDoc('docx', title, { html }); },
    nav: {
      wallet: () => { void openDocWalletModal((id) => { location.hash = '#/edit/' + id; }, () => home()); },
      compare: () => diffBtn.click(),
      convert: async () => { const { openConvertCenterModal } = await import('./utils/convertCenter'); openConvertCenterModal(); },
      scan: () => { void launchScanner(); },
      newPdf: () => { void newOf('pdf'); },
      backup: () => backupBtn.click(),
    },
  });
  const page = inboxHome.page;
  page.addEventListener('dragover', e => { e.preventDefault(); page.classList.add('drop-active'); });
  page.addEventListener('dragleave', e => { if (e.target === page) page.classList.remove('drop-active'); });
  page.addEventListener('drop', async e => {
    e.preventDefault();
    page.classList.remove('drop-active');
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length) await importFiles(files);
  });
  const renderTagBar = () => {
    tagBar.replaceChildren(...(['ALL', ...DOC_TAGS] as const).map(tg => h('button', {
      class: 'tag-pill' + (activeTag === tg ? ' on' : ''),
      onclick: () => { activeTag = tg; renderTagBar(); inboxHome.refreshRows(); },
    }, trx('tag:' + tg, tg === 'ALL' ? 'Sve' : tg))));
  };
  renderTagBar();
  const top = app.querySelector('.ib-main')?.scrollTop ?? 0;
  app.replaceChildren(page);
  if (top) page.querySelector('.ib-main')!.scrollTop = top; // a refresh keeps the place in the list
}

/** Opens a large PDF directly from a local byte-range stream URL without loading it into RAM or IndexedDB. */
export async function openStreamPdf(name: string, streamUrl: string, streamSize?: number) {
  app.replaceChildren(h('div', { class: 'loading' }, t('opening')));
  const { mount } = await loaders.pdf();
  const meta: Meta = { id: 'stream-' + newId(), name, type: 'pdf', updated: Date.now(), size: streamSize };
  document.title = meta.name + ' · DocsStudio';
  const root = h('div', { class: 'editor editor-pdf' });
  app.replaceChildren(root);
  const api: EditorApi = {
    meta,
    persist: async () => { /* streamed large PDFs stay disk-backed on the device */ },
    rename: async (n) => { meta.name = n; document.title = n + ' · DocsStudio'; },
    back: () => { if (bridge && !androidHome) bridge.close(); else location.hash = '#/'; },
  };
  cleanup = mount(root, { srcs: [], streamUrl, streamSize, pages: [], annots: {}, flatten: false }, api);
}

async function openEditor(id: string) {
  if (!(await getMeta(id))) { toast(t('fileNotFound')); location.hash = '#/'; return; }
  app.replaceChildren(h('div', { class: 'loading' }, t('opening')));
  const fresh = await ensureLocal(id); // newer version saved on another device -> download it first
  if (fresh === 'missing') { toast(t('syncNeedsNet'), 4000); location.hash = '#/'; return; }
  if (fresh === 'old') toast(t('syncOldCopy'), 3500);
  const meta = await getMeta(id);
  if (!meta) { toast(t('fileNotFound')); location.hash = '#/'; return; }
  const state = await getData(id);
  app.replaceChildren(h('div', { class: 'loading' }, t('opening')));
  const { mount } = await loaders[meta.type]();
  recordOpenDoc(meta.id);
  document.title = meta.name + ' · DocsStudio';
  const root = h('div', { class: 'editor editor-' + meta.type });
  app.replaceChildren(root);
  const api: EditorApi = {
    meta,
    persist: (s) => (saving = saving.then(async () => { try { await saveDoc(meta, s); await recordVersion(meta, s).catch(() => undefined); bridge?.onSaved(meta.id, meta.name, meta.type); scheduleSync(); } catch (e) { console.error(e); toast(t('saveFailed', { msg: (e as Error).message })); } })),
    rename: (n) => (saving = saving.then(async () => { meta.name = n; document.title = n + ' · DocsStudio'; await renameDoc(meta.id, n); meta.updated = Date.now(); bridge?.onSaved(meta.id, n, meta.type); scheduleSync(); })),
    back: () => { location.hash = '#/'; },
  };
  cleanup = mount(root, state, api);
}

async function route() {
  try { if (typeof cleanup === 'function') cleanup(); } catch (e) { console.error(e); }
  closeAllOverlays(); // dialogs live on <body>: never leave one behind when the screen changes
  cleanup = undefined;
  await saving; // the editor's final save (chained) must land before the document is read again
  const m = /^#\/edit\/([^?]+)/.exec(location.hash);
  if (m) await openEditor(decodeURIComponent(m[1]));
  else if (bridge && !androidHome) { await saving; bridge.close(); }
  else await home();
}
let saving: Promise<void> = Promise.resolve();
/** Android: the web home screen (recents incl. documents from Google Drive) was opened from the native app. */
let androidHome = false;
/** While the Android launch request is read, taking over the app language must not route (that would close the screen). */
let booting = false;

/** Inside the Android app: language comes from the app, the launch request decides what to open. */
async function androidBoot() {
  if (!bridge) return;
  document.documentElement.classList.add('android');
  const l = bridge.getLang();
  booting = true;
  try { if (isLang(l)) setLang(l); } finally { booting = false; }
  try { for (const id of JSON.parse(bridge.pendingDeletes() || '[]')) await deleteDoc(String(id)); } catch (e) { console.error(e); }
  await initSync(refreshHome);
  const launch = JSON.parse(bridge.getLaunch() || '{}');
  // system back button from the native side
  // back closes an open dialog / reading view first; only then leaves the document
  (window as any).__dsBack = () => { if (closeTopOverlay()) return; if (/^#\/edit\//.test(location.hash)) location.hash = '#/'; else { saving.then(() => bridge!.close()); } };
  if (launch.mode === 'home') {
    androidHome = true;
    // the native start screen can ask for a part of the workspace directly
    const want = String(launch.type || '');
    if (want === 'calendar' || want === 'categories') setHomeView(want);
    await route();
    const tap: Record<string, string> = { scan: 'quick-scanner', convert: 'quick-converter', ai: 'quick-ai', wallet: 'home-wallet', behoerden: 'home-behoerden', settings: 'bottom-settings' };
    if (tap[want]) document.querySelector<HTMLElement>('[data-testid="' + tap[want] + '"]')?.click();
    return;
  }
  if (launch.mode === 'resume' && launch.id) {
    if (await getMeta(launch.id)) { location.hash = '#/edit/' + launch.id; return; }
    toast(t('fileNotFound')); setTimeout(() => bridge!.close(), 1500); return;
  }
  if (launch.mode === 'new' && (launch.type === 'xlsx' || launch.type === 'pptx' || launch.type === 'pdf')) { await newOf(launch.type); return; }
  if (launch.mode === 'open') {
    if (launch.ext === 'pdf' && launch.streamUrl) {
      await openStreamPdf(launch.name || 'document', String(launch.streamUrl), typeof launch.size === 'number' ? launch.size : undefined);
      return;
    }
    const bytes = base64ToBytes(bridge.readLaunchFile());
    const file = buildLaunchFile(bytes, launch);
    await importFile(file);
    if (!/^#\/edit\//.test(location.hash) && !document.querySelector('body > .backdrop')) setTimeout(() => bridge!.close(), 2500);
    return;
  }
  bridge.close();
}

window.addEventListener('hashchange', route);
onLangChange(() => { if (!booting) route(); });
/** Google Drive brought new or changed documents: refresh the recents list if it is on screen and no dialog is open. */
function refreshHome() {
  if (/^#\/edit\//.test(location.hash) || (bridge && !androidHome)) return;
  if (document.querySelector('body > .backdrop')) { setTimeout(refreshHome, 400); return; } // after the dialog closes
  home();
}
if (bridge) { history.replaceState(null, '', location.pathname + location.search); androidBoot().catch(e => { console.error(e); toast(String(e), 4000); }); }
else finishRedirectSignIn().finally(() => { route(); initSync(refreshHome); });
requestPersistence();
try { migrate70to71(); } catch (e) { console.error(e); }

// Files dropped on desktop
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { if (e.defaultPrevented) return; /* the home page has imported it already */ e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) importFile(f); });

// Service worker (offline)
if ('serviceWorker' in navigator && import.meta.env.PROD && !bridge) {
  import('virtual:pwa-register').then(({ registerSW }) => {
    let reg: ServiceWorkerRegistration | undefined;
    registerSW({
      immediate: true,
      onRegisteredSW(_url, r) {
        reg = r;
        if (r) setInterval(() => r.update().catch(() => { /* offline */ }), 60 * 60 * 1000);
      },
      onOfflineReady() { toast(t('offlineReady')); },
      // a new version must not wipe a half-filled form: reload once the open window is closed
      onNeedReload() { const go = () => { if (document.querySelector('.modal')) setTimeout(go, 1000); else location.reload(); }; go(); },
    });
    // Check for a new version whenever the app comes back to the foreground (reopening an installed PWA).
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg?.update().catch(() => { /* */ }); });
  }).catch(() => { /* */ });
}

export { app };

// Desktop keyboard shortcuts (Ctrl/Cmd+S -> Save/Export, Ctrl/Cmd+P -> Export/Print)
const dsGlobalShortcuts = (e: KeyboardEvent) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  const k = e.key.toLowerCase();
  if (k === 's' || k === 'p') {
    const exp = document.querySelector<HTMLButtonElement>('[data-testid="export"]');
    if (exp) { e.preventDefault(); exp.click(); }
  }
};
window.addEventListener('keydown', dsGlobalShortcuts);

if (typeof window !== 'undefined' && !(window as any).__dsCmdKeyBound) {
  (window as any).__dsCmdKeyBound = true;
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      (window as any).__dsOpenCommandPalette?.();
    }
  });
}
