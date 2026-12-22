import { tr, trx } from './i18n6';
import { t7 } from './i18n7';
import { openCommandPalette } from './utils/commandPalette';
import './style.css';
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
export const APP_VERSION = '3.0';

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

const IMG_EXT = /^(jpe?g|png|webp|gif|bmp|heic|heif|avif)$/;
const isImage = (f: File) => IMG_EXT.test((f.name.split('.').pop() || '').toLowerCase()) || f.type.startsWith('image/');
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
  const name = file.name.replace(/\.[^.]+$/, '');
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  let buf: Uint8Array = new Uint8Array(await file.arrayBuffer());
  try {
    if (IMG_EXT.test(ext) || file.type.startsWith('image/')) return importImages([file]);
    if (ext === 'pdf' || file.type === 'application/pdf') {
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
    if (ext === 'xml' || file.type === 'application/xml' || file.type === 'text/xml') {
      const xmlText = new TextDecoder('utf-8', { fatal: false }).decode(buf);
      const { parseEInvoiceXml, openEInvoiceModal } = await import('./utils/einvoice');
      const inv = await parseEInvoiceXml(xmlText, false);
      if (inv) { openEInvoiceModal(inv, file.name); return; }
      toast('XML fajl nije prepoznat kao XRechnung / ZUGFeRD e-račun.', 3500);
      return;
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
  const wifiBtn = bridge?.startWifiTransfer ? h('button', { class: 'btn big scan-btn', 'data-testid': 'home-wifi', onclick: async () => {
    const { modal } = await import('./ui');
    const QRCode = (await import('qrcode')).default;
    const statusBox = h('div', { class: 'stack' });
    const m = modal(t7('wifiTitle'), statusBox);
    const renderWifi = async () => {
      try {
        const raw = bridge!.startWifiTransfer!();
        const info = JSON.parse(raw || '{}');
        if (!info.running || !info.url) {
          statusBox.replaceChildren(h('p', { class: 'error' }, info.error || 'Poveži telefon i računar na istu Wi-Fi mrežu i pokušaj ponovo.'));
          return;
        }
        const qrUrl = await QRCode.toDataURL(info.url, { width: 220, margin: 2 });
        statusBox.replaceChildren(
          h('p', { class: 'ai-privacy' }, '🔒 Radi samo na tvojoj lokalnoj Wi-Fi mreži (bez interneta), zaštićeno jednokratnim 6-cifrenim PIN-om.'),
          h('div', { style: { display: 'flex', justifyContent: 'center' } }, h('img', { src: qrUrl, alt: 'Wi-Fi QR', style: { width: '180px', height: '180px', borderRadius: '8px', background: '#fff', padding: '6px' } })),
          h('div', { class: 'einvoice-grid' },
            h('div', { class: 'einvoice-row' }, h('span', { class: 'muted' }, 'Adresa u pregledniku'), h('strong', {}, info.url)),
            h('div', { class: 'einvoice-row' }, h('span', { class: 'muted' }, '6-cifreni PIN'), h('strong', { style: { fontSize: '18px', letterSpacing: '2px' } }, info.pin)),
          ),
          h('div', { class: 'row end' },
            h('button', { class: 'btn danger', onclick: () => { bridge?.stopWifiTransfer?.(); toast('Wi-Fi server zaustavljen.'); m.close(); } }, '⏹ Zaustavi Wi-Fi prenos'),
          ),
        );
      } catch (e) {
        statusBox.replaceChildren(h('p', { class: 'error' }, 'Greška: ' + (e as Error).message));
      }
    };
    await renderWifi();
  } }, tr('wifi')) : null;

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
        h('span', {}, `🪪 ${alerts.length} dokument(a) u Novčaniku uskoro ističe: ${alerts[0].card.title} (${alerts[0].info.badge})`),
        h('button', { class: 'btn', onclick: () => openDocWalletModal((id) => { location.hash = '#/edit/' + id; }, () => home()) }, tr('wallet')),
      );
    }
  });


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
  );

  const page = h('div', { class: 'home' },
    h('header', { class: 'home-head' }, h('div', { class: 'logo' }, h('img', { class: 'logo-img', src: './icons/icon-192.png', alt: 'DocsStudio' })), h('div', {}, h('h1', {}, 'DocsStudio'), h('p', { class: 'muted' }, t('tagline'))), syncChip(), langSwitch()),
    walletBanner,
    v6Hub,
    h('div', { class: 'home-actions' }, openBtn, scanBtn, pdfToolsBtn, diffBtn, vaultBtn, giroBtn, trashBtn, backupBtn, wifiBtn),
    globalSearchInput,
    globalSearchResults,
    h('h2', { class: 'section' }, t('newDocument')),
    h('div', { class: 'new-grid' },
      (['docx', 'xlsx', 'pptx', 'pdf'] as DocType[]).map(ty => h('button', { class: 'new-card', 'data-testid': 'new-' + ty, onclick: () => newOf(ty) }, badge(ty),
        h('span', {}, ty === 'docx' ? t('wordDoc') : ty === 'xlsx' ? t('excelSheet') : ty === 'pptx' ? t('presentation') : t('blankPdf'))))),
    h('h2', { class: 'section' }, tr('templates')),
    h('div', { class: 'tpl-grid', 'data-testid': 'home-templates' },
      ...((await import('./core/templates')).TEMPLATES.map(tpl =>
        h('button', { class: 'tpl-card', 'data-testid': 'tpl-' + tpl.id, onclick: () => createDoc(tpl.type, tpl.title, tpl.buildState()) },
          h('span', { class: 'tpl-icon' }, tpl.icon),
          h('span', { class: 'tpl-meta' }, h('strong', {}, trx(tpl.id + ':t', tpl.title)), h('small', { class: 'muted' }, trx(tpl.id + ':s', tpl.subtitle))),
        ),
      )),
    ),
    h('h2', { class: 'section' }, t('recentFiles')),
    filter,
    list,
    isIos && !standalone ? h('div', { class: 'hint' }, h('strong', {}, t('installHintTitle')), t('installHint1'), h('b', {}, t('installHintShare')), t('installHint2'), h('b', {}, t('installHintAdd')), t('installHint3')) : null,
    h('p', { class: 'foot muted' }, t('footer', { v: APP_VERSION }) + ' · ' + tr('offline')));
  page.addEventListener('dragover', e => { e.preventDefault(); page.classList.add('drop-active'); });
  page.addEventListener('dragleave', e => { if (e.target === page) page.classList.remove('drop-active'); });
  page.addEventListener('drop', async e => {
    e.preventDefault();
    page.classList.remove('drop-active');
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length) await importFiles(files);
  });
  app.replaceChildren(page);
  const [recent, clouds] = await Promise.all([listRecent(), cloudAll()]);
  const tagsMap = loadDocTags();
  let activeTag: DocTag | 'ALL' = 'ALL';
  const tagBar = h('div', { class: 'tag-bar', 'data-testid': 'tag-bar' });
  list.before(tagBar);

  function renderRecentList() {
    const vNow = loadVault();
    const unlockedNow = isVaultSessionUnlocked();
    const visible = recent.filter(m => {
      if (vNow && !unlockedNow && isDocLocked(m.id)) return false;
      if (activeTag !== 'ALL' && tagsMap[m.id] !== activeTag) return false;
      return true;
    });
    const hiddenLockedCount = recent.filter(m => vNow && !unlockedNow && isDocLocked(m.id)).length;

    const nodes: HTMLElement[] = [];
    if (hiddenLockedCount > 0) {
      nodes.push(h('button', { class: 'recent recent-open drive-import-row', 'data-testid': 'vault-locked-banner', onclick: () => openVaultModal(() => home()) },
        h('span', { class: 'badge', style: { background: '#475569' } }, '🔒'),
        h('span', { class: 'recent-text' },
          h('strong', {}, '🔒 ' + hiddenLockedCount),
          h('small', { class: 'muted' }, t7('vaultUnlockTitle')),
        ),
      ));
    }

    for (const m of visible) {
      const curTag = tagsMap[m.id];
      const locked = isDocLocked(m.id);
      const inb = inboxMapNow[m.id];
      nodes.push(h('div', { class: 'recent', 'data-doc-id': m.id },
        h('button', { class: 'recent-open', onclick: () => { location.hash = '#/edit/' + m.id; } }, badge(m.type),
          h('span', { class: 'recent-text' },
            h('strong', {}, (locked ? '🔒 ' : '') + m.name, curTag ? h('span', { class: 'doc-tag-badge' }, trx('tag:' + curTag, curTag)) : null, inb ? h('span', { class: 'doc-status-badge', style: { background: statusMeta(inb.status).color } }, statusMeta(inb.status).label) : null),
            h('small', {}, TYPE_INFO[m.type].label + ' · ' + new Date(m.updated).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) + (m.size ? ' · ' + fmtSize(m.size) : '') + (clouds[m.id]?.pending ? ' · ☁️ ' + t('syncCloudOnly') : '')))),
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
        h('button', { class: 'icon-btn', 'aria-label': t('delete'), onclick: async () => { if (await confirmBox(t('deleteFileTitle'), t('deleteFileText', { name: m.name }))) { const prevData = await getData(m.id); await moveToTrash(m, prevData); await deleteDoc(m.id); await removeFromSearchIndex(m.id); scheduleSync(); toast(t7('trashTitle') + ' ✓', 2200); home(); } } }, '🗑')));
    }

    if (!nodes.length) nodes.push(h('p', { class: 'muted empty' }, t('noFiles')));
    list.replaceChildren(...nodes);
  }

  function renderTagBar() {
    tagBar.replaceChildren(
      h('button', { class: 'tag-pill' + (activeTag === 'ALL' ? ' on' : ''), onclick: () => { activeTag = 'ALL'; renderTagBar(); renderRecentList(); } }, trx('tag:ALL', 'Sve')),
      ...DOC_TAGS.map(tg => h('button', {
        class: 'tag-pill' + (activeTag === tg ? ' on' : ''),
        onclick: () => { activeTag = tg; renderTagBar(); renderRecentList(); },
      }, trx('tag:' + tg, tg))),
    );
  }
  renderTagBar();
  renderRecentList();
  if (recent.length > 3) {
    const { foldText } = await import('./core/fold');
    const rows = Array.from(list.querySelectorAll<HTMLElement>('.recent'));
    const none = h('p', { class: 'muted empty', 'data-testid': 'recent-none', style: { display: 'none' } }, t('noMatches'));
    list.append(none);
    filter.style.display = '';
    filter.oninput = () => {
      const q = foldText(filter.value.trim());
      let shown = 0;
      rows.forEach((r, i) => { const ok = !q || foldText(recent[i].name).includes(q); r.style.display = ok ? '' : 'none'; if (ok) shown++; });
      none.style.display = shown ? 'none' : '';
    };
  }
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

/** Inside the Android app: language comes from the app, the launch request decides what to open. */
async function androidBoot() {
  if (!bridge) return;
  document.documentElement.classList.add('android');
  const l = bridge.getLang();
  if (isLang(l)) setLang(l);
  try { for (const id of JSON.parse(bridge.pendingDeletes() || '[]')) await deleteDoc(String(id)); } catch (e) { console.error(e); }
  await initSync(refreshHome);
  const launch = JSON.parse(bridge.getLaunch() || '{}');
  // system back button from the native side
  // back closes an open dialog / reading view first; only then leaves the document
  (window as any).__dsBack = () => { if (closeTopOverlay()) return; if (/^#\/edit\//.test(location.hash)) location.hash = '#/'; else { saving.then(() => bridge!.close()); } };
  if (launch.mode === 'home') { androidHome = true; await route(); return; }
  if (launch.mode === 'resume' && launch.id) {
    if (await getMeta(launch.id)) { location.hash = '#/edit/' + launch.id; return; }
    toast(t('fileNotFound')); setTimeout(() => bridge!.close(), 1500); return;
  }
  if (launch.mode === 'new' && (launch.type === 'xlsx' || launch.type === 'pptx')) { await newOf(launch.type); return; }
  if (launch.mode === 'open') {
    if (launch.ext === 'pdf' && launch.streamUrl) {
      await openStreamPdf(launch.name || 'document', String(launch.streamUrl), typeof launch.size === 'number' ? launch.size : undefined);
      return;
    }
    const bytes = base64ToBytes(bridge.readLaunchFile());
    const file = new File([bytes as BlobPart], (launch.name || 'file') + '.' + (launch.ext || 'xlsx'));
    await importFile(file);
    if (!/^#\/edit\//.test(location.hash) && !document.querySelector('body > .backdrop')) setTimeout(() => bridge!.close(), 2500);
    return;
  }
  bridge.close();
}

window.addEventListener('hashchange', route);
onLangChange(() => { route(); });
/** Google Drive brought new or changed documents: refresh the recents list if it is on screen and no dialog is open. */
function refreshHome() {
  if (/^#\/edit\//.test(location.hash) || (bridge && !androidHome)) return;
  if (document.querySelector('body > .backdrop')) { setTimeout(refreshHome, 400); return; } // after the dialog closes
  home();
}
if (bridge) { history.replaceState(null, '', location.pathname + location.search); androidBoot().catch(e => { console.error(e); toast(String(e), 4000); }); }
else finishRedirectSignIn().finally(() => { route(); initSync(refreshHome); });
requestPersistence();

// Files dropped on desktop
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer?.files?.[0]; if (f) importFile(f); });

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
