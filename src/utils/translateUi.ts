// Dialog for the layout-preserving PDF translation. The result is always a new document.
import { h, modal, toast } from '../ui';
import { t71 } from '../i18n71';
import { getLang, isLang, type Lang } from '../i18n';
import { AI_LANGUAGES, confirmAiExternalSendWithRedaction } from '../ai/panel';
import { AI_PROVIDERS, aiReady, callAi, loadAiSettings } from '../ai/ai';
import { maskForRoundTrip } from './piiCheck';
import { translatePdfLayout, translatedName, translatePrompt, parseNumbered, parsePageRange, readBlocks, type BgSampler, type Translator } from '../core/pdfTranslate';
import { glossaryTranslate } from '../core/glossaryDe';
import { openPdf, renderPdfPage } from '../core/pdftext';
import { loadFonts } from '../fonts';
import { btn, field, muted, sel, storeNewPdf } from './kit71';

/** Reads the paper colour around a text box from the rendered page. */
export function makeBgSampler(doc: any): BgSampler {
  let cur: { n: number; c: HTMLCanvasElement; vp: any } | null = null;
  return async (n, corners) => {
    if (cur?.n !== n) cur = { n, c: await renderPdfPage(doc, n, 1.5), vp: (await doc.getPage(n)).getViewport({ scale: 1.5 }) };
    const p = corners.map(([x, y]) => cur!.vp.convertToViewportPoint(x, y) as [number, number]);
    const x0 = Math.min(p[0][0], p[1][0]) - 1, x1 = Math.max(p[0][0], p[1][0]) + 1, y0 = Math.min(p[0][1], p[1][1]), y1 = Math.max(p[0][1], p[1][1]);
    const g = cur.c.getContext('2d', { willReadFrequently: true })!;
    const px: number[][] = [];
    for (let i = 0; i <= 8; i++) for (const y of [y0, y1]) px.push([...g.getImageData(Math.max(0, Math.min(cur.c.width - 1, Math.round(x0 + ((x1 - x0) * i) / 8))), Math.max(0, Math.min(cur.c.height - 1, Math.round(y))), 1, 1).data]);
    const med = (k: number) => px.map(a => a[k]).sort((a, b) => a - b)[px.length >> 1] / 255;
    return [med(0), med(1), med(2)];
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

export function openPdfTranslateModal(o: PdfTranslateModalOptions) {
  const st = loadAiSettings();
  const ui = getLang();
  const langs = AI_LANGUAGES.filter(l => l.code !== 'zh' && l.code !== 'ja');
  const defaultLang = o.initialLang && langs.some(l => l.code === o.initialLang)
    ? o.initialLang
    : (ui === 'de' ? 'en' : ui);
  const lang = sel('pdftr-lang', langs.map(l => ({ value: l.code, label: l.label })), defaultLang);
  const engine = sel('pdftr-engine', [{ value: 'glossary', label: '📴 ' + t71('trGlossary') }, { value: 'ai', label: '✨ ' + t71('trAi') + ' (' + AI_PROVIDERS[st.provider].badge + ')' }], aiReady(st) ? 'ai' : 'glossary');
  const mode = sel('pdftr-mode', [{ value: 'overlay', label: t71('trOverlay') }, { value: 'bilingual', label: t71('trBilingual') }], o.initialMode ?? 'overlay');

  const curPage = Math.max(1, Math.round(o.currentPage ?? 1));
  const knownTotal = o.pageCount && o.pageCount > 0 ? Math.round(o.pageCount) : 0;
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

  const status = h('p', { class: 'muted', 'data-testid': 'pdftr-status' });
  const hint = muted('');
  const sync = () => { hint.textContent = t71(engine.value === 'glossary' ? 'trGlossaryHint' : st.provider === 'local' ? 'trLocalHint' : 'trAiHint'); };
  engine.onchange = sync; sync();

  let busy = false;
  const runTranslation = async () => {
    if (busy) return;
    busy = true;
    status.className = 'muted'; status.textContent = t71('working');
    let doc: any;
    try {
      const bytes = (await o.getBytes()).slice();
      doc = await openPdf(bytes);
      const total = doc.numPages;
      const spec = pagesMode.value === 'all' ? 'all' : pagesMode.value === 'current' ? 'current' : pagesCustom.value.trim();
      const selectedPages = parsePageRange(spec, total, curPage);
      if (!selectedPages.length) throw new Error(t71('trPagesInvalid'));
      const isSubset = selectedPages.length < total;

      let translate: Translator;
      if (engine.value === 'glossary') {
        if (!isLang(lang.value) || lang.value === 'de') throw new Error(t71('trGlossaryLang'));
        translate = async a => a.map(s => glossaryTranslate(s, lang.value as Lang));
      } else {
        const s = loadAiSettings();
        if (!aiReady(s)) throw new Error(t71('aiNeedKey'));
        let mask = false;
        if (s.provider !== 'local') {
          const all = (await readBlocks(bytes, isSubset ? selectedPages : undefined)).blocks.map(b => b.text).join('\n');
          const c = await confirmAiExternalSendWithRedaction(AI_PROVIDERS[s.provider].name, o.name, all);
          if (!c.approved) { status.textContent = ''; busy = false; return; }
          mask = c.redacted;
        }
        const target = langs.find(l => l.code === lang.value)!.value;
        let active = s.provider; let activeModel = s.model;
        translate = async a => {
          const r = mask ? maskForRoundTrip(a.map((x, i) => '[[' + (i + 1) + ']] ' + x).join('\n')) : null;
          const texts = r ? parseNumbered(r.masked, a.length) : a;
          const reply = await callAi(active, s.apiKeys[active] ?? '', activeModel, [{ role: 'user', content: translatePrompt(texts, target) }], undefined, {
            onFailover: (from, to) => {
              active = to; activeModel = AI_PROVIDERS[to].defaultModel;
              toast(AI_PROVIDERS[from].badge + ' → ' + AI_PROVIDERS[to].badge, 3000);
            },
          });
          return parseNumbered(r ? r.restore(reply) : reply, a.length);
        };
      }
      const r = await translatePdfLayout(bytes, {
        translate,
        fonts: await loadFonts(),
        mode: mode.value as 'overlay' | 'bilingual',
        sampleBg: makeBgSampler(doc),
        annexTitle: t71('trAnnex'),
        pages: isSubset ? selectedPages : undefined,
        onProgress: (a, b) => { status.textContent = t71('trProgress', { a, b }); },
      });
      if (r.pagesWithoutText.length === selectedPages.length) throw new Error(t71('trScan'));
      if (!r.translated && !r.overflow.length) throw new Error(t71('trNothing'));
      const id = await storeNewPdf(r.bytes, translatedName(o.name));
      m.close();
      toast(t71('trDone', { n: r.translated }) + (r.overflow.length ? ' ' + t71('trOverflow', { n: r.overflow.length }) : ''), 5000);
      location.hash = '#/edit/' + id;
    } catch (e) { status.className = 'error'; status.textContent = (e as Error).message; }
    finally { busy = false; await doc?.loadingTask?.destroy?.(); }
  };

  const m = modal(t71('trTitle'), h('div', { class: 'stack', 'data-testid': 'pdftr-modal' },
    h('div', { class: 'v6-alert ok' }, '🛟 ' + t71('trSafe')),
    field(t71('trLang'), lang),
    field(t71('trPages'), pagesMode),
    pagesCustom,
    pagesHint,
    field(t71('trEngine'), engine),
    hint,
    field(t71('trMode'), mode),
    status,
    h('div', { class: 'row end' },
      btn(t71('cancel'), 'pdftr-cancel', () => m.close()),
      btn('🌐 ' + t71('trStart'), 'pdftr-start', runTranslation, 'primary'),
    ),
  ));

  if (o.autoStart) {
    const canAutoRun = (engine.value === 'ai' && aiReady(st)) || (engine.value === 'glossary' && isLang(lang.value) && lang.value !== 'de');
    if (canAutoRun) setTimeout(() => { void runTranslation(); }, 0);
  }
}
