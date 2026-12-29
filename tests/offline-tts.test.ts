import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  chunks, guessLang, nativeTts, offlineLanguages, hasOfflineVoiceFor,
  pickLocalWebVoice, noOfflineVoiceMessage, speak, stopSpeaking, lastSpeakFailure,
} from '../src/core/tts';

const DE = 'Sehr geehrter Herr Muster, aus Ihrer Jahresabrechnung ergibt sich eine Nachzahlung von 148,50 EUR. Bitte überweisen Sie den Betrag bis zum 15.01.2027.';
const SR = 'Poštovani, iz vašeg godišnjeg obračuna proizlazi doplata od 148,50 EUR. Molimo vas da iznos uplatite najkasnije do 15.01.2027. Hvala lijepo.';

describe('TTS chunking', () => {
  it('keeps short text in one chunk', () => {
    expect(chunks(DE)).toEqual([DE]);
  });
  it('splits long text on sentence boundaries and respects the limit', () => {
    const long = Array.from({ length: 400 }, (_, i) => 'Ovo je rečenica broj ' + i + ' u dokumentu.').join(' ');
    const parts = chunks(long, 3400);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(3400);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(long);
    for (const p of parts.slice(0, -1)) expect(p.endsWith('.')).toBe(true);
  });
  it('returns nothing for empty text', () => {
    expect(chunks('   ')).toEqual([]);
  });
});

describe('TTS language detection', () => {
  it('detects German', () => {
    expect(guessLang(DE, 'sr')).toBe('de');
  });
  it('detects Serbian/Bosnian/Croatian ijekavian text', () => {
    expect(['sr', 'bs', 'hr']).toContain(guessLang(SR, 'sr'));
  });
  it('detects BCS typed without diacritics', () => {
    const l = guessLang('Postovani, molimo vas da platite racun za struju i posaljete stanje brojila. Hvala.', 'de');
    expect(['sr', 'bs', 'hr']).toContain(l);
  });
});

describe('offline-only guard', () => {
  it('never picks a network voice in the browser', () => {
    const voices = [
      { lang: 'de-DE', localService: false, name: 'cloud de' },
      { lang: 'en-US', localService: true, name: 'local en' },
    ];
    expect(pickLocalWebVoice(voices, 'de-DE')).toBeNull();
    expect(pickLocalWebVoice(voices, 'en-US')?.name).toBe('local en');
  });
  it('falls back among local sr/hr/bs voices', () => {
    const voices = [{ lang: 'hr-HR', localService: true, name: 'local hr' }];
    expect(pickLocalWebVoice(voices, 'sr-RS')?.name).toBe('local hr');
    expect(pickLocalWebVoice(voices, 'bs-BA')?.name).toBe('local hr');
  });
  it('treats sr/hr/bs offline voices as interchangeable', () => {
    expect(hasOfflineVoiceFor('bs-BA', ['hr'])).toBe(true);
    expect(hasOfflineVoiceFor('sr', ['de'])).toBe(false);
    expect(hasOfflineVoiceFor('de-DE', ['de', 'en'])).toBe(true);
  });
  it('explains in ijekavian which voice pack to download', () => {
    const m = noOfflineVoiceMessage('de');
    expect(m).toContain('njemački');
    expect(m).toContain('Pretvaranje teksta u govor');
    expect(noOfflineVoiceMessage('sr')).toContain('hrvatski');
  });
});

describe('Android DocsStudioTts bridge', () => {
  const g = globalThis as any;
  beforeEach(() => { delete g.DocsStudioTts; });
  afterEach(() => { delete g.DocsStudioTts; stopSpeaking(); vi.useRealTimers(); });

  it('detects the native bridge', () => {
    expect(nativeTts()).toBeNull();
    g.DocsStudioTts = { isAvailable: () => true, getOfflineLanguagesJson: () => '[]', speak: () => '{"ok":true}', stop: () => true, isSpeaking: () => false };
    expect(nativeTts()).not.toBeNull();
  });

  it('reads offline languages from the bridge', () => {
    g.DocsStudioTts = { isAvailable: () => true, getOfflineLanguagesJson: () => JSON.stringify([{ lang: 'de', locale: 'de-DE', voice: 'de-de-x' }, { lang: 'hr', locale: 'hr-HR', voice: 'hr' }]), speak: () => '{"ok":true}', stop: () => true, isSpeaking: () => false };
    expect(offlineLanguages()).toEqual(['de', 'hr']);
  });

  it('sends the text and language to the native offline bridge', () => {
    const calls: any[] = [];
    g.DocsStudioTts = {
      isAvailable: () => true, getOfflineLanguagesJson: () => '[]',
      speak: (text: string, lang: string, rate: number) => { calls.push({ text, lang, rate }); return JSON.stringify({ ok: true, lang: 'de-DE', voice: 'de-de-x-local' }); },
      stop: () => true, isSpeaking: () => true,
    };
    expect(speak(DE, 'de', 1.25)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].lang).toBe('de-DE');
    expect(calls[0].rate).toBe(1.25);
    expect(calls[0].text).toContain('Jahresabrechnung');
  });

  it('reports no_offline_voice instead of using a cloud voice', () => {
    g.DocsStudioTts = {
      isAvailable: () => true, getOfflineLanguagesJson: () => '[]',
      speak: () => JSON.stringify({ ok: false, reason: 'no_offline_voice', message: 'Nema offline glasa.' }),
      stop: () => true, isSpeaking: () => false,
    };
    expect(speak(SR, 'sr')).toBe(false);
    expect(lastSpeakFailure()?.reason).toBe('no_offline_voice');
  });

  it('stops through the native bridge', () => {
    let stopped = 0;
    g.DocsStudioTts = { isAvailable: () => true, getOfflineLanguagesJson: () => '[]', speak: () => '{"ok":true}', stop: () => { stopped++; return true; }, isSpeaking: () => true };
    speak(DE, 'de');
    stopSpeaking();
    expect(stopped).toBeGreaterThan(0);
  });
});


