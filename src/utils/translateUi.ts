// Dialog for the layout-preserving PDF translation. The result is always a new document.
import { h, modal, toast } from '../ui';
import { t71 } from '../i18n71';
import { getLang, isLang, type Lang } from '../i18n';
import { AI_LANGUAGES, confirmAiExternalSendWithRedaction } from '../ai/panel';
import { AI_PROVIDERS, aiReady, callAi, loadAiSettings } from '../ai/ai';
import { maskForRoundTrip } from './piiCheck';
import { translatePdfLayout, translatedName, translatePrompt, parseNumbered, readBlocks, type BgSampler, type Translator } from '../core/pdfTranslate';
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

export function openPdfTranslateModal(o: { name: string; getBytes: () => Promise<Uint8Array> }) {
  const st = loadAiSettings();
  const ui = getLang();
  const langs = AI_LANGUAGES.filter(l => l.code !== 'zh' && l.code !== 'ja');
  const lang = sel('pdftr-lang', langs.map(l => ({ value: l.code, label: l.label })), ui === 'de' ? 'en' : ui);
  const engine = sel('pdftr-engine', [{ value: 'glossary', label: '📴 ' + t71('trGlossary') }, { value: 'ai', label: '✨ ' + t71('trAi') + ' (' + AI_PROVIDERS[st.provider].badge + ')' }], aiReady(st) ? 'ai' : 'glossary');
  const mode = sel('pdftr-mode', [{ value: 'overlay', label: t71('trOverlay') }, { value: 'bilingual', label: t71('trBilingual') }], 'overlay');
  const status = h('p', { class: 'muted', 'data-testid': 'pdftr-status' });
  const hint = muted('');
  const sync = () => { hint.textContent = t71(engine.value === 'glossary' ? 'trGlossaryHint' : st.provider === 'local' ? 'trLocalHint' : 'trAiHint'); };
  engine.onchange = sync; sync();
  let busy = false;
  const m = modal(t71('trTitle'), h('div', { class: 'stack', 'data-testid': 'pdftr-modal' }, h('div', { class: 'v6-alert ok' }, '🛟 ' + t71('trSafe')), field(t71('trLang'), lang), field(t71('trEngine'), engine), hint, field(t71('trMode'), mode), status,
    h('div', { class: 'row end' }, btn(t71('cancel'), 'pdftr-cancel', () => m.close()), btn('🌐 ' + t71('trStart'), 'pdftr-start', async () => {
      if (busy) return;
      busy = true;
      status.className = 'muted'; status.textContent = t71('working');
      let doc: any;
      try {
        const bytes = (await o.getBytes()).slice();
        let translate: Translator;
        if (engine.value === 'glossary') {
          if (!isLang(lang.value) || lang.value === 'de') throw new Error(t71('trGlossaryLang'));
          translate = async a => a.map(s => glossaryTranslate(s, lang.value as Lang));
        } else {
          const s = loadAiSettings();
          if (!aiReady(s)) throw new Error(t71('aiNeedKey'));
          let mask = false;
          if (s.provider !== 'local') {
            const all = (await readBlocks(bytes)).blocks.map(b => b.text).join('\n');
            const c = await confirmAiExternalSendWithRedaction(AI_PROVIDERS[s.provider].name, o.name, all);
            if (!c.approved) { status.textContent = ''; busy = false; return; }
            mask = c.redacted;
          }
          const target = langs.find(l => l.code === lang.value)!.value;
          translate = async a => {
            const r = mask ? maskForRoundTrip(a.map((x, i) => '[[' + (i + 1) + ']] ' + x).join('\n')) : null;
            const texts = r ? parseNumbered(r.masked, a.length) : a;
            const reply = await callAi(s.provider, s.apiKeys[s.provider] ?? '', s.model, [{ role: 'user', content: translatePrompt(texts, target) }]);
            return parseNumbered(r ? r.restore(reply) : reply, a.length);
          };
        }
        doc = await openPdf(bytes);
        const r = await translatePdfLayout(bytes, { translate, fonts: await loadFonts(), mode: mode.value as 'overlay' | 'bilingual', sampleBg: makeBgSampler(doc), annexTitle: t71('trAnnex'), onProgress: (a, b) => { status.textContent = t71('trProgress', { a, b }); } });
        if (r.pagesWithoutText.length === r.pages) throw new Error(t71('trScan'));
        if (!r.translated && !r.overflow.length) throw new Error(t71('trNothing'));
        const id = await storeNewPdf(r.bytes, translatedName(o.name));
        m.close();
        toast(t71('trDone', { n: r.translated }) + (r.overflow.length ? ' ' + t71('trOverflow', { n: r.overflow.length }) : ''), 5000);
        location.hash = '#/edit/' + id;
      } catch (e) { status.className = 'error'; status.textContent = (e as Error).message; }
      finally { busy = false; await doc?.loadingTask?.destroy?.(); }
    }, 'primary'))));
}
