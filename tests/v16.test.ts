import { describe, it, expect } from 'vitest';
import { guessLang, chunks, bcp47 } from '../src/core/tts';
import { foldText } from '../src/core/fold';

describe('read aloud helpers', () => {
  it('guesses the language of the text for the voice', () => {
    expect(guessLang('Sehr geehrte Damen und Herren, wir bestätigen, dass die Zahlung eingegangen ist und nicht mehr offen ist.', 'sr')).toBe('de');
    expect(guessLang('Ovo je ugovor koji se odnosi na stan i nije moguće ga raskinuti za godinu.', 'sr')).toBe('sr');
    expect(guessLang('Ovo je ugovor koji se odnosi na stan i nije moguće ga raskinuti.', 'hr')).toBe('hr');
    expect(guessLang('Ово је уговор који се односи на стан.', 'en')).toBe('sr-Cyrl');
    expect(guessLang('هذا نص عربي للتجربة فقط', 'sr')).toBe('ar');
    expect(guessLang('The contract is valid for one year and you have to pay on time.', 'de')).toBe('en');
    expect(guessLang('123 456', 'it')).toBe('it');
  });
  it('splits long text into sentence chunks', () => {
    const long = Array.from({ length: 200 }, (_, i) => 'Rečenica broj ' + i + '.').join(' ');
    const c = chunks(long, 300);
    expect(c.length).toBeGreaterThan(5);
    expect(c.every(x => x.length <= 300)).toBe(true);
    expect(c.join(' ')).toBe(long);
    expect(chunks('   ')).toEqual([]);
    expect(chunks('x'.repeat(5000), 1500).length).toBe(4);
  });
  it('maps app languages to voice tags', () => {
    expect(bcp47('sr')).toBe('sr-Latn-RS');
    expect(bcp47('de')).toBe('de-DE');
  });
});

describe('search folding', () => {
  it('ignores case and accents and keeps positions', () => {
    const s = 'Čovjek ĐAK Äpfel straße 😀 ok';
    const f = foldText(s);
    expect(f.length).toBe(s.length);
    expect(f.startsWith('covjek dak apfel strasse'.slice(0, 16))).toBe(true);
    expect(f.indexOf('ok')).toBe(s.indexOf('ok'));
  });
});
