import { describe, it, expect } from 'vitest';
import { DICTS, KEYS, LANGS, detectLang, type Lang } from '../src/i18n';

const LANG_IDS: Lang[] = ['sr', 'sr-Cyrl', 'bs', 'hr', 'en', 'de', 'fr', 'es', 'it', 'ar'];
const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');
const BRANDS = /DocsStudio( Web)?|Word|Excel|PowerPoint|PDF|CSV|iPhone|Safari|Pages|Google|Drive|Docs|OCR|PNG|JPG|ZIP|AES|MB|dpi|SUM|AVERAGE|MIN|MAX|COUNT|xlsx?|docx?|pptx?|csv|pdf|px/g;

describe('i18n: all ten languages', () => {
  it('offers every language in its own name', () => {
    expect(LANGS.map(l => l.id)).toEqual(LANG_IDS);
    expect(LANGS.map(l => l.label)).toEqual(['Srpski (latinica)', 'Српски (ћирилица)', 'Bosanski', 'Hrvatski', 'English', 'Deutsch', 'Français', 'Español', 'Italiano', 'العربية']);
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
  for (const [l, re] of [['ar', /[A-Za-z]{4,}/], ['sr-Cyrl', /[A-Za-zčćžšđČĆŽŠĐ]{3,}/]] as const) {
    it(l + ' strings are written in their own script', () => {
      const leftovers = KEYS.filter(k => re.test(DICTS[l][k].replace(/\{\w+\}/g, '').replace(BRANDS, '')));
      expect(leftovers, l + ' latin leftovers: ' + leftovers.map(k => k + '=' + DICTS[l][k]).join(' | ')).toEqual([]);
    });
  }
  it('Croatian and Bosnian use their own vocabulary', () => {
    expect(DICTS.hr.save).toBe('Spremi');
    expect(DICTS.hr.fileName).toContain('datoteke');
    expect(DICTS.hr.addCol).toContain('Stupac');
    expect(DICTS.bs.fileName).toContain('datoteke');
    expect(DICTS.sr.fileName).toContain('fajla');
    expect(DICTS['sr-Cyrl'].save).toBe('Сачувај');
  });
  it('formula function names stay English', () => {
    for (const l of LANG_IDS) for (const k of ['fxPlaceholder', 'fnSumHint', 'fnAvgHint'] as const) expect(DICTS[l][k]).toMatch(/SUM|AVERAGE/);
  });
  it('auto-detects from navigator languages', () => {
    for (const n of ['sr', 'sr-Latn-RS', 'sh', 'me', 'cnr']) expect(detectLang([n]), n).toBe('sr');
    expect(detectLang(['sr-Cyrl-RS'])).toBe('sr-Cyrl');
    for (const [n, l] of [['hr-HR', 'hr'], ['bs-BA', 'bs'], ['de-AT', 'de'], ['fr-FR', 'fr'], ['es-ES', 'es'], ['it-IT', 'it'], ['ar-MA', 'ar']]) expect(detectLang([n]), n).toBe(l);
    for (const n of ['en-US', 'tr', 'pl-PL']) expect(detectLang([n]), n).toBe('en');
    expect(detectLang([])).toBe('en');
  });
});
