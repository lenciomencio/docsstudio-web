// Light / dark theme. Light is the default; inside the Android app the first start follows the phone setting.
import { bridge } from '../android';

export const THEME_KEY = 'ds_theme_v1';
export type Theme = 'light' | 'dark';

export function getTheme(): Theme {
  try { const v = localStorage.getItem(THEME_KEY); if (v === 'light' || v === 'dark') return v; } catch { /* private mode */ }
  return bridge && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
export function applyTheme(t: Theme = getTheme()): void {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0f1115' : '#ffffff');
}
export function setTheme(t: Theme): void {
  try { localStorage.setItem(THEME_KEY, t); } catch { /* private mode */ }
  applyTheme(t);
}
