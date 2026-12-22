import { h, choose, toast } from '../ui';
import type { EditorApi } from '../main';
import { t, LANGS, isLang, getLang, setLang } from '../i18n';
import { syncChip } from '../sync/ui';
import { listRecent } from '../store';
import { searchDocuments } from '../utils/searchIndex';

const recentSessionIds: string[] = [];
export function recordOpenDoc(id: string) {
  if (!id || id.startsWith('stream-')) return;
  const idx = recentSessionIds.indexOf(id);
  if (idx >= 0) recentSessionIds.splice(idx, 1);
  recentSessionIds.unshift(id);
  if (recentSessionIds.length > 8) recentSessionIds.length = 8;
}

let activeSplitWrap: HTMLElement | null = null;
export function closeSplitView() {
  if (activeSplitWrap) {
    activeSplitWrap.remove();
    activeSplitWrap = null;
    document.body.classList.remove('split-view-active');
  }
}

async function pickOtherDoc(currentId: string, title: string): Promise<string | null> {
  const all = (await listRecent()).filter(m => m.id !== currentId);
  if (!all.length) { toast('Nema drugih sačuvanih dokumenata za prebacivanje.', 2500); return null; }
  // Put previously opened session doc first
  const prevId = recentSessionIds.find(id => id !== currentId);
  const ordered = prevId ? [...all.filter(m => m.id === prevId), ...all.filter(m => m.id !== prevId)] : all;
  return choose(title, [
    { value: '__search__', label: '🔍 Pretraži sve dokumente po sadržaju (OCR)', hint: 'Offline pretraga' },
    ...ordered.slice(0, 12).map(m => ({
      value: m.id,
      label: (m.id === prevId ? '⚡ ' : '') + m.name,
      hint: m.type.toUpperCase(),
    })),
  ]);
}

export function topbar(api: EditorApi, actions: HTMLElement[]) {
  const isSplitChild = location.search.includes('split=1') || location.hash.includes('?split=1');
  const title = h('input', { class: 'title-input', value: api.meta.name, 'aria-label': t('fileName'), enterkeyhint: 'done', dir: 'auto' }) as HTMLInputElement;
  title.addEventListener('change', () => { const n = title.value.trim() || api.meta.name; title.value = n; api.rename(n); });
  title.addEventListener('keydown', e => { if (e.key === 'Enter') title.blur(); });
  const lang = h('select', { class: 'lang-select', 'data-testid': 'lang-select', 'aria-label': t('language') },
    LANGS.map(l => h('option', { value: l.id, selected: getLang() === l.id, lang: l.id === 'sr' ? 'sr-Latn' : l.id }, l.label))) as HTMLSelectElement;
  lang.addEventListener('change', () => { title.dispatchEvent(new Event('change')); if (isLang(lang.value)) setLang(lang.value); });

  const switchBtn = !isSplitChild ? h('button', {
    class: 'icon-btn',
    title: 'Brzo prebacivanje između dokumenata',
    'aria-label': 'Brzo prebacivanje između dokumenata',
    'data-testid': 'quick-switch-doc',
    onclick: async () => {
      const prevId = recentSessionIds.find(id => id !== api.meta.id);
      if (prevId) {
        const all = await listRecent();
        if (all.some(m => m.id === prevId)) { location.hash = '#/edit/' + encodeURIComponent(prevId); return; }
      }
      const picked = await pickOtherDoc(api.meta.id, '⇄ Prebaci na dokument');
      if (picked === '__search__') {
        const { ask } = await import('../ui');
        const q = await ask('🔍 Pretraži sve dokumente (sadržaj + OCR)', { placeholder: 'npr. MONTANA, Kündigungsfrist…' });
        if (q) {
          const hits = await searchDocuments(q);
          if (!hits.length) { toast('Nema pogodaka za: ' + q, 2500); return; }
          const pickHit = await choose('🔍 Rezultati za „' + q + '“', hits.map(ht => ({ value: ht.id, label: ht.title, hint: ht.snippet })));
          if (pickHit) location.hash = '#/edit/' + encodeURIComponent(pickHit);
        }
        return;
      }
      if (picked) location.hash = '#/edit/' + encodeURIComponent(picked);
    },
  }, '⇄') : null;

  const splitBtn = !isSplitChild ? h('button', {
    class: 'icon-btn split-btn-desktop',
    title: 'Podijeljeni ekran (Split View)',
    'aria-label': 'Podijeljeni ekran',
    'data-testid': 'split-view-btn',
    onclick: async () => {
      if (activeSplitWrap) { closeSplitView(); return; }
      const picked = await pickOtherDoc(api.meta.id, '⧉ Izaberi drugi dokument za podijeljeni ekran');
      if (!picked) return;
      const base = location.href.split('#')[0].split('?')[0];
      const iframe = h('iframe', { class: 'split-iframe', src: base + '?split=1#/edit/' + encodeURIComponent(picked) });
      const wrap = h('div', { class: 'split-pane', 'data-testid': 'split-pane' },
        h('div', { class: 'split-pane-head' },
          h('strong', {}, '⧉ Podijeljeni ekran'),
          h('button', { class: 'icon-btn', onclick: () => closeSplitView() }, '✕'),
        ),
        iframe,
      );
      document.body.appendChild(wrap);
      document.body.classList.add('split-view-active');
      activeSplitWrap = wrap;
    },
  }, '⧉') : null;

  return h('div', { class: 'topbar' },
    !isSplitChild ? h('button', { class: 'icon-btn', 'aria-label': t('back'), 'data-testid': 'back', onclick: () => { closeSplitView(); api.back(); }, style: { fontSize: '26px' } }, '‹') : null,
    h('div', { class: 'topbar-actions', 'data-testid': 'topbar-actions' },
      title,
      switchBtn,
      splitBtn,
      lang,
      ...actions,
      ...[syncChip()].filter((x): x is HTMLElement => !!x),
    ),
  );
}

export function tb(label: string, title: string, onclick: () => void, extra: Record<string, any> = {}) {
  return h('button', { class: 'tb', title, 'aria-label': title, onclick, ...extra }, label);
}
