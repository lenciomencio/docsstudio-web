import { h } from '../ui';
import type { EditorApi } from '../main';

export function topbar(api: EditorApi, actions: HTMLElement[]) {
  const title = h('input', { class: 'title-input', value: api.meta.name, 'aria-label': 'Naziv fajla', enterkeyhint: 'done' }) as HTMLInputElement;
  title.addEventListener('change', () => { const n = title.value.trim() || api.meta.name; title.value = n; api.rename(n); });
  title.addEventListener('keydown', e => { if (e.key === 'Enter') title.blur(); });
  return h('div', { class: 'topbar' }, h('button', { class: 'icon-btn', 'aria-label': 'Nazad', 'data-testid': 'back', onclick: () => api.back(), style: { fontSize: '26px' } }, '‹'), title, ...actions);
}

export function tb(label: string, title: string, onclick: () => void, extra: Record<string, any> = {}) {
  return h('button', { class: 'tb', title, 'aria-label': title, onclick, ...extra }, label);
}
