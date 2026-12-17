import { h } from '../ui';
import type { EditorApi } from '../main';
import { t, LANGS, isLang, getLang, setLang } from '../i18n';
import { syncChip } from '../sync/ui';

export function topbar(api: EditorApi, actions: HTMLElement[]) {
  const title = h('input', { class: 'title-input', value: api.meta.name, 'aria-label': t('fileName'), enterkeyhint: 'done', dir: 'auto' }) as HTMLInputElement;
  title.addEventListener('change', () => { const n = title.value.trim() || api.meta.name; title.value = n; api.rename(n); });
  title.addEventListener('keydown', e => { if (e.key === 'Enter') title.blur(); });
  const lang = h('select', { class: 'lang-select', 'data-testid': 'lang-select', 'aria-label': t('language') },
    LANGS.map(l => h('option', { value: l.id, selected: getLang() === l.id, lang: l.id === 'sr' ? 'sr-Latn' : l.id }, l.label))) as HTMLSelectElement;
  lang.addEventListener('change', () => { title.dispatchEvent(new Event('change')); if (isLang(lang.value)) setLang(lang.value); });
  return h('div', { class: 'topbar' }, h('button', { class: 'icon-btn', 'aria-label': t('back'), 'data-testid': 'back', onclick: () => api.back(), style: { fontSize: '26px' } }, '‹'), title, lang, ...actions, ...[syncChip()].filter((x): x is HTMLElement => !!x));
}

export function tb(label: string, title: string, onclick: () => void, extra: Record<string, any> = {}) {
  return h('button', { class: 'tb', title, 'aria-label': title, onclick, ...extra }, label);
}
