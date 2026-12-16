import { describe, it, expect } from 'vitest';
import { DICTS, KEYS, LANGS, detectLang, type Lang } from '../src/i18n';

const LANG_IDS: Lang[] = ['sr', 'en', 'de', 'ar'];
const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');

describe('i18n: all four languages', () => {
  it('offers Srpski, English, Deutsch, العربية', () => {
    expect(LANGS.map(l => l.id)).toEqual(LANG_IDS);
    expect(LANGS.map(l => l.label)).toEqual(['Srpski', 'English', 'Deutsch', 'العربية']);
  });
  for (const l of LANG_IDS) {
    it(l + ': no missing or empty strings, same placeholders as sr', () => {
      const d = DICTS[l];
      const missing = KEYS.filter(k => typeof d[k] !== 'string' || !d[k].trim());
      expect(missing, l + ' missing: ' + missing.join(', ')).toEqual([]);
      const extra = Object.keys(d).filter(k => !(KEYS as string[]).includes(k));
      expect(extra).toEqual([]);
      const badPh = KEYS.filter(k => ph(d[k]) !== ph(DICTS.sr[k]));
      expect(badPh, l + ' placeholder mismatch: ' + badPh.join(', ')).toEqual([]);
    });
  }
  it('ar strings are written in Arabic script', () => {
    const latinOnly = KEYS.filter(k => /[A-Za-z]{4,}/.test(DICTS.ar[k].replace(/\{\w+\}/g, '').replace(/DocsStudio( Web)?|Word|Excel|PowerPoint|PDF|CSV|iPhone|Safari|SUM|AVERAGE|MIN|MAX|COUNT|Pages|Google|xlsx?|docx?|pptx?|csv|pdf/gi, '')));
    expect(latinOnly, 'ar latin leftovers: ' + latinOnly.map(k => k + '=' + DICTS.ar[k]).join(' | ')).toEqual([]);
  });
  it('formula function names stay English', () => {
    for (const l of LANG_IDS) for (const k of ['fxPlaceholder', 'fnSumHint', 'fnAvgHint'] as const) {
      expect(DICTS[l][k]).toMatch(/SUM|AVERAGE/);
    }
  });
  it('auto-detects from navigator languages', () => {
    for (const n of ['sr', 'sr-Latn-RS', 'hr-HR', 'bs', 'sh', 'me', 'cnr']) expect(detectLang([n]), n).toBe('sr');
    for (const n of ['de', 'de-DE', 'de-AT', 'de-CH']) expect(detectLang([n]), n).toBe('de');
    for (const n of ['ar', 'ar-MA', 'ar-EG']) expect(detectLang([n]), n).toBe('ar');
    for (const n of ['en-US', 'fr-FR', 'tr', 'es-ES']) expect(detectLang([n]), n).toBe('en');
    expect(detectLang(['fr-FR', 'de-DE'])).toBe('en');
    expect(detectLang([])).toBe('en');
  });
});
