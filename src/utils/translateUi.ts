// Dialog for the layout-preserving PDF translation. The result is always a new document.
import { h, modal, toast } from '../ui';
import { t71 } from '../i18n71';
import { getLang, isLang, type Lang } from '../i18n';
import { AI_LANGUAGES, confirmAiExternalSendWithRedaction } from '../ai/panel';
import { AI_PROVIDERS, aiReady, configuredProviders, loadAiSettings, modelFor, type AiProviderId } from '../ai/ai';
import { aiTranslator } from './aiTranslator';
import { translatePdfLayout, translatedName, parsePageRange, parseCustomRange, formatPages, readBlocks, type BgSampler, type Translator } from '../core/pdfTranslate';
import { recordTranslated, translateProgress } from '../core/translateProgress';
import { glossaryTranslate } from '../core/glossaryDe';
import { openPdf, renderPdfPage } from '../core/pdftext';
import { loadFonts } from '../fonts';
import { btn, field, muted, sel, storeNewPdf } from './kit71';

/** Reads the paper colour around a text box from the rendered page. */
export function makeBgSampler(doc: any): BgSampler {
  let cur: { n: number; width: number; height: number; data: Uint8ClampedArray | null; vp: any } | null = null;
  return async (n, corners) => {
    if (cur?.n !== n) {
      cur = null;
      const c = await renderPdfPage(doc, n, 1.5);
      try {
        if (!c.width || !c.height) {
          cur = { n, width: 0, height: 0, data: null, vp: null };
        } else {
          const vp = (await doc.getPage(n)).getViewport({ scale: 1.5 });
          const g = c.getContext('2d', { willReadFrequently: true })!;
          const img = g.getImageData(0, 0, c.width, c.height);
          cur = { n, width: c.width, height: c.height, data: img.data, vp };
        }
      } finally {
        c.width = 0; c.height = 0;
      }
    }
    if (!cur || !cur.data) return null;
    const { width, height, data, vp } = cur;
    const p = corners.map(([x, y]) => vp.convertToViewportPoint(x, y) as [number, number]);
    const x0 = Math.min(p[0][0], p[1][0]) - 1, x1 = Math.max(p[0][0], p[1][0]) + 1, y0 = Math.min(p[0][1], p[1][1]), y1 = Math.max(p[0][1], p[1][1]);
    const px: [number, number, number][] = [];
    const xa = Math.max(0, Math.min(width - 1, Math.round(x0))), xb = Math.max(0, Math.min(width - 1, Math.round(x1)));
    const ya = Math.max(0, Math.min(height - 1, Math.round(Math.min(y0, y1)))), yb = Math.max(0, Math.min(height - 1, Math.round(Math.max(y0, y1))));
    for (let y = ya; y <= yb; y += Math.max(1, Math.round((yb - ya) / 4) || 1)) {
      for (let x = xa; x <= xb; x += Math.max(1, Math.round((xb - xa) / 8) || 1)) {
        const idx = (y * width + x) * 4;
        px.push([data[idx], data[idx + 1], data[idx + 2]]);
      }
    }
    // Glyph pixels are a minority if the window includes paper. The dominant bucket is the background.
    const buckets = new Map<string, [number, number, number][]>();
    for (const rgbPx of px) {
      const key = rgbPx.map(c => Math.round(c / 16)).join(',');
      const list = buckets.get(key) ?? [];
      list.push(rgbPx);
      buckets.set(key, list);
    }
    let best: [number, number, number][] = [];
    for (const list of buckets.values()) if (list.length > best.length) best = list;
    if (!best.length) best = px;
    const avg = (k: number) => best.reduce((s, rgbPx) => s + rgbPx[k], 0) / best.length / 255;
    return [avg(0), avg(1), avg(2)];
  };
}

export interface PdfTranslateModalOptions {
  name: string;
  getBytes: () => Promise<Uint8Array>;
  initialLang?: string;
  initialMode?: 'overlay' | 'bilingual';
  initialPages?: string;
  currentPage?: number;
  pageCount?: number;
  autoStart?: boolean;
}

const ENGINE_KEY = 'ds_translate_engine_v1';

export function openPdfTranslateModal(o: PdfTranslateModalOptions) {
  const st = loadAiSettings();
  const ui = getLang();
  const langs = AI_LANGUAGES.filter(l => l.code !== 'zh' && l.code !== 'ja');
  const knownTotal = o.pageCount && o.pageCount > 0 ? Math.round(o.pageCount) : 0;
  const lastLang = translateProgress(o.name, knownTotal)?.lang;
  const defaultLang = o.initialLang && langs.some(l => l.code === o.initialLang)
    ? o.initialLang
    : lastLang && langs.some(l => l.code === lastLang) ? lastLang : (ui === 'de' ? 'en' : ui);
  const lang = sel('pdftr-lang', langs.map(l => ({ value: l.code, label: l.label })), defaultLang);
  // every provider with a saved key is one tap away; without any key the AI entry still explains what is missing
  const providers = configuredProviders(st);
  let savedEngine = '';
  try { savedEngine = localStorage.getItem(ENGINE_KEY) ?? ''; } catch { /* private mode */ }
  const engines = [
    { value: 'glossary', label: '📴 ' + t71('trGlossary') },
    ...(providers.length ? providers : [st.provider]).map(p => ({ value: 'ai:' + p, label: (p === 'local' ? '🖥️ ' : '✨ ') + AI_PROVIDERS[p].badge + ' · ' + modelFor(st, p) })),
  ];
  const engine = sel('pdftr-engine', engines, engines.some(e => e.value === savedEngine) && (providers.length > 0 || savedEngine === 'glossary')
    ? savedEngine : aiReady(st) ? 'ai:' + st.provider : providers.length ? 'ai:' + providers[0] : 'glossary');
  const engineProvider = (): AiProviderId | null => (engine.value.startsWith('ai:') ? engine.value.slice(3) as AiProviderId : null);
  const mode = sel('pdftr-mode', [{ value: 'overlay', label: t71('trOverlay') }, { value: 'bilingual', label: t71('trBilingual') }], o.initialMode ?? 'overlay');

  const curPage = Math.max(1, Math.round(o.currentPage ?? 1));
  const isLarge = knownTotal > 25;
  let initPagesMode: 'all' | 'current' | 'custom' = 'all';
  let initCustomRange = isLarge ? `${curPage}-${Math.min(knownTotal, curPage + 9)}` : '1-10';
  if (o.initialPages) {
    const spec = o.initialPages.trim().toLowerCase();
    if (spec === 'all' || spec === 'sve' || spec === 'alle') initPagesMode = 'all';
    else if (spec === 'current' || spec === 'trenutna' || spec === 'ova') initPagesMode = 'current';
    else { initPagesMode = 'custom'; initCustomRange = o.initialPages.trim(); }
  } else if (isLarge) {
    initPagesMode = 'custom';
  }

  const pagesMode = sel('pdftr-pages-mode', [
    { value: 'all', label: t71('trPagesAll') + (knownTotal ? ` (${knownTotal})` : '') },
    { value: 'current', label: t71('trPagesCur') + (o.currentPage ? ` (${curPage})` : '') },
    { value: 'custom', label: t71('trPagesRange') },
  ], initPagesMode);
  const pagesCustom = h('input', {
    type: 'text',
    class: 'input',
    'data-testid': 'pdftr-pages-custom',
    placeholder: '1-10, 15',
    value: initCustomRange,
  }) as HTMLInputElement;
  const pagesHint = isLarge ? h('div', { class: 'v6-alert', 'data-testid': 'pdftr-pages-hint' }, '📄 ' + t71('trPagesHint', { n: knownTotal })) : null;
  const syncPages = () => { pagesCustom.style.display = pagesMode.value === 'custom' ? '' : 'none'; };
  pagesMode.onchange = syncPages; syncPages();

  const status = h('p', { class: 'muted', role: 'status', 'data-testid': 'pdftr-status' });

  // continue where the last translation of this document stopped
  const progressBox = h('div', { class: 'v6-alert info', 'data-testid': 'pdftr-progress' });
  const syncProgress = (prefill: boolean) => {
    const p = translateProgress(o.name, knownTotal, lang.value);
    progressBox.style.display = p ? '' : 'none';
    if (!p) return;
    const next = p.next && (p.next.from === p.next.to ? String(p.next.from) : p.next.from + '–' + p.next.to);
    const count = p.next ? p.next.to - p.next.from + 1 : 0;
    progressBox.replaceChildren(
      h('span', {}, '📌 ' + (next ? t71('trLastPage', { p: p.last, n: count, r: next }) : t71('trAllDone', { n: knownTotal }))),
      ...(next ? [btn('▶ ' + t71('trNextBtn', { n: count, r: next }), 'pdftr-next10', () => { useRange(p.next!); void runTranslation(); }, 'primary')] : []),
    );
    if (prefill && p.next) useRange(p.next);
  };
  const useRange = (r: { from: number; to: number }) => {
    pagesMode.value = 'custom';
    pagesCustom.value = r.from === r.to ? String(r.from) : r.from + '-' + r.to;
    syncPages();
  };
  lang.onchange = () => syncProgress(!o.initialPages);
  const hint = muted('');
  const sync = () => { hint.textContent = t71(engine.value === 'glossary' ? 'trGlossaryHint' : engineProvider() === 'local' ? 'trLocalHint' : 'trAiHint'); };
  engine.onchange = () => { sync(); try { localStorage.setItem(ENGINE_KEY, engine.value); } catch { /* private mode */ } };
  sync();

  let busy = false;
  const runTranslation = async () => {
    if (busy) return;
    // checked before anything is read or sent: an empty or unclear range must never mean "all pages"
    const badRange = () => {
      status.className = 'error'; status.textContent = t71('trPagesInvalid');
      pagesCustom.setAttribute('aria-invalid', 'true'); pagesCustom.focus();
    };
    pagesCustom.removeAttribute('aria-invalid');
    if (pagesMode.value === 'custom' && !parseCustomRange(pagesCustom.value, knownTotal || 100_000)) { badRange(); return; }
    busy = true; startBtn.disabled = true;
    status.className = 'muted'; status.textContent = t71('working');
    let doc: any;
    try {
      const bytes = (await o.getBytes()).slice();
      doc = await openPdf(bytes);
      const total = doc.numPages;
      const selectedPages = pagesMode.value === 'custom' ? parseCustomRange(pagesCustom.value, total) : parsePageRange(pagesMode.value === 'current' ? 'current' : 'all', total, curPage);
      if (!selectedPages?.length) { badRange(); return; }
      const range = formatPages(selectedPages), targetLang = lang.value;
      const isSubset = selectedPages.length < total;

      let translate: Translator;
      if (engine.value === 'glossary') {
        if (!isLang(lang.value) || lang.value === 'de') throw new Error(t71('trGlossaryLang'));
        translate = async a => a.map(s => glossaryTranslate(s, lang.value as Lang));
      } else {
        const s = loadAiSettings();
        const chosen = engineProvider()!;
        if (!aiReady({ ...s, provider: chosen })) throw new Error(t71('aiNeedKey'));
        let mask = false;
        if (chosen !== 'local') {
          const all = (await readBlocks(bytes, isSubset ? selectedPages : undefined)).blocks.map(b => b.text).join('\n');
          const c = await confirmAiExternalSendWithRedaction(AI_PROVIDERS[chosen].name, o.name, all);
          if (!c.approved) { status.textContent = ''; return; }
          mask = c.redacted;
        }
        const target = langs.find(l => l.code === lang.value)!.value;
        translate = aiTranslator({ provider: chosen, settings: s, target, mask });
      }
      const r = await translatePdfLayout(bytes, {
        translate,
        fonts: await loadFonts(),
        mode: mode.value as 'overlay' | 'bilingual',
        sampleBg: makeBgSampler(doc),
        annexTitle: t71('trAnnex'),
        pages: isSubset ? selectedPages : undefined,
        onProgress: (a, b) => { status.textContent = t71('trProgressPages', { r: range, a, b }); },
      });
      if (r.pagesWithoutText.length === selectedPages.length) throw new Error(t71('trScan'));
      if (!r.translated && !r.overflow.length) throw new Error(t71('trNothing'));
      recordTranslated(o.name, total, targetLang, selectedPages);
      const id = await storeNewPdf(r.bytes, translatedName(o.name));
      m.close();
      toast(t71('trDone', { n: r.translated }) + (r.overflow.length ? ' ' + t71('trOverflow', { n: r.overflow.length }) : ''), 5000);
      location.hash = '#/edit/' + id;
    } catch (e) { status.className = 'error'; status.textContent = (e as Error).message; }
    finally { busy = false; startBtn.disabled = false; await doc?.loadingTask?.destroy?.(); }
  };

  const startBtn = btn('🌐 ' + t71('trStart'), 'pdftr-start', runTranslation, 'primary') as HTMLButtonElement;
  syncProgress(!o.initialPages);
  const m = modal(t71('trTitle'), h('div', { class: 'stack', 'data-testid': 'pdftr-modal' },
    h('div', { class: 'v6-alert ok' }, '🛟 ' + t71('trSafe')),
    field(t71('trLang'), lang),
    progressBox,
    field(t71('trPages'), pagesMode),
    pagesCustom,
    pagesHint,
    field(t71('trEngine'), engine),
    hint,
    field(t71('trMode'), mode),
    status,
    h('div', { class: 'row end' },
      btn(t71('cancel'), 'pdftr-cancel', () => m.close()),
      startBtn,
    ),
  ));

  if (o.autoStart) {
    const canAutoRun = (!!engineProvider() && aiReady({ ...st, provider: engineProvider()! })) || (engine.value === 'glossary' && isLang(lang.value) && lang.value !== 'de');
    if (canAutoRun) setTimeout(() => { void runTranslation(); }, 0);
  }
}
