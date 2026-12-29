// Read aloud with the device's own voices: Android TextToSpeech through the app bridge,
// otherwise the browser's speechSynthesis (iPhone Safari, desktop). Nothing is sent to a server.
// Supports ALL 21+ languages (incl. Serbian, German, English, Greek, Chinese, Japanese, etc.) + speed & pause.
import { bridge } from '../android';
import { h, toast as uiToast } from '../ui';

/** Toast that never throws outside a DOM (unit tests run in node). */
function toast(msg: string, ms = 2200) {
  if (typeof document === 'undefined') return;
  try { uiToast(msg, ms); } catch { /* ignore */ }
}

export const TTS_LANGUAGES: readonly { code: string; bcp47: string; label: string }[] = [
  { code: 'auto', bcp47: 'auto', label: '🌐 Automatski' },
  { code: 'sr', bcp47: 'sr-Latn-RS', label: 'SR · Srpski (latinica)' },
  { code: 'sr-Cyrl', bcp47: 'sr-RS', label: 'СР · Српски (ћирилица)' },
  { code: 'bs', bcp47: 'bs-BA', label: 'BS · Bosanski' },
  { code: 'hr', bcp47: 'hr-HR', label: 'HR · Hrvatski' },
  { code: 'de', bcp47: 'de-DE', label: 'DE · Deutsch' },
  { code: 'en', bcp47: 'en-GB', label: 'EN · English' },
  { code: 'fr', bcp47: 'fr-FR', label: 'FR · Français' },
  { code: 'es', bcp47: 'es-ES', label: 'ES · Español' },
  { code: 'it', bcp47: 'it-IT', label: 'IT · Italiano' },
  { code: 'tr', bcp47: 'tr-TR', label: 'TR · Türkçe' },
  { code: 'ar', bcp47: 'ar-SA', label: 'AR · العربية' },
  { code: 'ru', bcp47: 'ru-RU', label: 'RU · Русский' },
  { code: 'pl', bcp47: 'pl-PL', label: 'PL · Polski' },
  { code: 'uk', bcp47: 'uk-UA', label: 'UK · Українська' },
  { code: 'nl', bcp47: 'nl-NL', label: 'NL · Nederlands' },
  { code: 'pt', bcp47: 'pt-PT', label: 'PT · Português' },
  { code: 'sl', bcp47: 'sl-SI', label: 'SL · Slovenščina' },
  { code: 'sq', bcp47: 'sq-AL', label: 'SQ · Shqip' },
  { code: 'el', bcp47: 'el-GR', label: 'EL · Ελληνικά' },
  { code: 'zh', bcp47: 'zh-CN', label: 'ZH · 中文' },
  { code: 'ja', bcp47: 'ja-JP', label: 'JA · 日本語' },
];

const STOP: Record<string, string[]> = {
  de: [
    'und', 'der', 'die', 'das', 'ist', 'nicht', 'mit', 'für', 'sich', 'auf', 'ein', 'eine',
    'den', 'dem', 'von', 'zu', 'wir', 'sie', 'hat', 'wurde', 'ihres', 'ihr', 'ihre', 'ihren',
    'sehr', 'geehrte', 'geehrter', 'guten', 'tag', 'kundennummer', 'vertragskonto', 'rechnung',
    'bitte', 'zahlen', 'zum', 'zur', 'nach', 'bei', 'über', 'unser', 'unsere', 'lieferstelle',
    'tarifs', 'erhöhung', 'geändert', 'strom', 'frist', 'bescheid', 'antrag', 'betrag', 'was',
    'auch', 'noch', 'wird', 'werden', 'können', 'haben', 'sind', 'bis', 'aus', 'oder',
  ],
  en: ['the', 'and', 'of', 'to', 'is', 'in', 'that', 'for', 'with', 'you', 'this', 'are', 'was', 'have', 'be', 'on', 'please', 'dear', 'account', 'invoice'],
  sr: [
    'je', 'i', 'u', 'na', 'da', 'se', 'za', 'od', 'su', 'sa', 'koji', 'nije', 'ili', 'ali',
    'kao', 'što', 'biti', 'smo', 'poštovani', 'račun', 'ugovor', 'molimo', 'dokument',
    'stranica', 'iznos', 'rok', 'plaćanje', 'zahtjev', 'potvrda', 'obavještenje', 'adresa',
  ],
  fr: ['le', 'la', 'les', 'et', 'des', 'est', 'une', 'pour', 'dans', 'que', 'pas', 'avec', 'sur', 'nous', 'vous'],
  es: ['el', 'los', 'las', 'y', 'que', 'del', 'por', 'una', 'con', 'para', 'es', 'como', 'pero', 'muy'],
  it: ['il', 'di', 'che', 'e', 'non', 'per', 'una', 'sono', 'della', 'con', 'gli', 'anche', 'come', 'nel'],
  tr: ['ve', 'bir', 'bu', 'için', 'ile', 'olan', 'olarak', 'daha', 'çok', 'gibi'],
  nl: ['de', 'het', 'een', 'van', 'en', 'in', 'is', 'dat', 'op', 'te', 'voor', 'met'],
  pt: ['de', 'que', 'não', 'uma', 'para', 'com', 'por', 'mais', 'como', 'dos'],
  pl: ['nie', 'się', 'jest', 'oraz', 'przez', 'jego', 'jako', 'tylko', 'może'],
};

/**
 * Formats long numeric IDs, German postal codes, IBANs and phone numbers
 * so TTS engines read them digit-by-digit instead of as billions ("sedam milijardi"),
 * while keeping prices (115,37 €), years (2026), and dates (01.12.2026) natural.
 */
export function formatTextForSpeech(text: string): string {
  if (!text) return '';
  let out = text;

  // 1. IBANs (e.g. DE89 3704 0044 0532 0130 00 or DE89370400440532013000)
  out = out.replace(/\b([A-Z]{2}\d{2}(?:[ \t]?[A-Z0-9]{4}){2,7}(?:[ \t]?[A-Z0-9]{1,4})?)\b/g, (m) => {
    const compact = m.replace(/\s+/g, '');
    if (compact.length < 15 || compact.length > 34) return m;
    const groups = compact.match(/.{1,4}/g) || [compact];
    return groups.map(g => g.split('').join(' ')).join(', ');
  });

  // 2. International / German phone numbers (+49 711 123456, 0049 711 123456, Tel: 0711 / 123456)
  out = out.replace(/(?<!\d)(?:\+|00)\d{1,3}[ \t\-/().]+\d[\d \t\-/().]{4,}\d/g, (m) => {
    const lead = m.startsWith('+') ? '+' : '';
    const groups = m.replace(/^\+/, '').split(/[ \t\-/().]+/).filter(Boolean);
    return lead + groups.map(g => g.split('').join(' ')).join(', ');
  });

  // 3. German 5-digit postal codes (e.g. "70190 Stuttgart", "D-70190 Stuttgart", "PLZ 70190")
  out = out.replace(/\b(PLZ[:\s]+|Postleitzahl[:\s]+|D-)?(\d{5})\b(?=[ \t]+[A-ZÄÖÜ][a-zäöüß])/g, (_m, pre, digits: string) => {
    return (pre || '') + digits.split('').join(' ');
  });
  out = out.replace(/\b(PLZ[:\s]+|Postleitzahl[:\s]+)(\d{5})\b/gi, (_m, pre, digits: string) => {
    return pre + digits.split('').join(' ');
  });

  // 4. Long numeric IDs / customer numbers / contract numbers (6+ consecutive digits, e.g. 7131062219, 200501307265)
  // Skip if immediately followed by decimal comma/dot + digits + currency or EUR/€
  out = out.replace(/(?<!\d)(\d{6,})(?!\d|[.,]\d|\s*(?:€|EUR\b|USD\b))/g, (digits) => {
    return digits.split('').join(' ');
  });

  return out;
}

/** Guesses the language of a text (for choosing the voice); falls back to the app language. */
export function guessLang(text: string, fallback: string): string {
  const sample = text.slice(0, 4000);
  if (!sample.trim()) return fallback;
  if (/[\u3040-\u30FF]/.test(sample)) return 'ja';
  const cjk = (sample.match(/[\u4E00-\u9FFF]/g) || []).length;
  if (cjk > Math.max(4, sample.length * 0.1)) return 'zh';
  const grk = (sample.match(/[\u0370-\u03FF]/g) || []).length;
  if (grk > Math.max(4, sample.length * 0.15)) return 'el';
  if (/[\u0600-\u06FF]/.test(sample) && (sample.match(/[\u0600-\u06FF]/g)!.length > sample.length * 0.2)) return 'ar';
  const cyr = (sample.match(/[\u0400-\u04FF]/g) || []).length;
  if (cyr > sample.length * 0.2) {
    if (/[іїєґ]/i.test(sample)) return 'uk';
    if (/[ыэъё]/i.test(sample)) return 'ru';
    return 'sr-Cyrl';
  }
  const words = sample.toLowerCase().match(/\p{L}+/gu) || [];
  const scores: Record<string, number> = {};
  for (const [l, list] of Object.entries(STOP)) {
    const set = new Set(list);
    scores[l] = words.filter(w => set.has(w)).length;
  }
  // Strong diacritic signals for German (äöüß) and Serbian/Croatian/Bosnian (šđčćž)
  const deChars = (sample.match(/[äöüßÄÖÜ]/g) || []).length;
  const srChars = (sample.match(/[šđčćžŠĐČĆŽ]/g) || []).length;
  if (deChars > 0) scores.de = (scores.de || 0) + Math.min(8, deChars * 1.5);
  if (srChars > 0) scores.sr = (scores.sr || 0) + Math.min(8, srChars * 1.5);

  let best = '', bestN = 0;
  for (const [l, n] of Object.entries(scores)) {
    if (n > bestN) { best = l; bestN = n; }
  }
  if (best === 'sr') return ['hr', 'bs', 'sr'].includes(fallback) ? fallback : 'sr';
  return bestN >= 2 ? best : fallback;
}

/** BCP-47 tag for a language id of the app (supports all 21+ languages). */
export function bcp47(l: string): string {
  const map: Record<string, string> = {
    sr: 'sr-Latn-RS', 'sr-Cyrl': 'sr-RS', bs: 'bs-BA', hr: 'hr-HR',
    en: 'en-GB', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', it: 'it-IT',
    tr: 'tr-TR', ar: 'ar-SA', ru: 'ru-RU', pl: 'pl-PL', uk: 'uk-UA',
    nl: 'nl-NL', pt: 'pt-PT', sl: 'sl-SI', sq: 'sq-AL',
    el: 'el-GR', zh: 'zh-CN', ja: 'ja-JP', hu: 'hu-HU', ro: 'ro-RO',
  };
  return map[l] ?? l;
}

/** Splits long text into sentence chunks that TTS engines accept. */
export function chunks(text: string, max = 1500): string[] {
  const out: string[] = [];
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return out;
  for (let i = 0; i < clean.length;) {
    if (clean.length - i <= max) { out.push(clean.slice(i)); break; }
    let end = i + max;
    const cut = Math.max(clean.lastIndexOf('. ', end), clean.lastIndexOf('! ', end), clean.lastIndexOf('? ', end), clean.lastIndexOf('; ', end));
    if (cut > i + max * 0.4) end = cut + 1;
    else { const sp = clean.lastIndexOf(' ', end); if (sp > i + 20) end = sp; }
    out.push(clean.slice(i, end).trim());
    i = end;
    while (clean[i] === ' ') i++;
  }
  return out.filter(Boolean);
}

/** v7.2.11: native offline-only bridge exposed by the DocsStudio Android app (window.DocsStudioTts). */
export interface DocsStudioTtsBridge {
  isAvailable(): boolean;
  getOfflineLanguagesJson(): string;
  speak(text: string, langHint: string, rate: number): string;
  stop(): boolean;
  isSpeaking(): boolean;
}

export interface SpeakResult { ok: boolean; lang?: string; voice?: string; reason?: 'no_offline_voice' | 'empty' | 'not_ready' | string; message?: string }

export function nativeTts(): DocsStudioTtsBridge | null {
  const b = (globalThis as any).DocsStudioTts;
  return b && typeof b.speak === 'function' ? (b as DocsStudioTtsBridge) : null;
}

/** Languages (e.g. "de", "sr") that have an installed offline voice on the phone; null when unknown / not in the app. */
export function offlineLanguages(): string[] | null {
  const n = nativeTts();
  if (!n) return null;
  try {
    const arr = JSON.parse(n.getOfflineLanguagesJson() || '[]');
    return Array.isArray(arr) ? arr.map((x: any) => String(x.lang || '').toLowerCase()).filter(Boolean) : [];
  } catch { return []; }
}

const BCS = ['sr', 'hr', 'bs'];
/** True when [langs] contains an offline voice usable for [lang] (sr/hr/bs are interchangeable). */
export function hasOfflineVoiceFor(lang: string, langs: string[]): boolean {
  const l = lang.toLowerCase().replace('_', '-').split('-')[0];
  if (BCS.includes(l)) return langs.some(x => BCS.includes(x));
  return langs.includes(l);
}

/** Serbian ijekavian hint telling which offline voice pack to download (used when Android reports no_offline_voice). */
export function noOfflineVoiceMessage(lang: string, nativeMessage?: string): string {
  if (nativeMessage && nativeMessage.trim()) return nativeMessage;
  const l = lang.toLowerCase().split('-')[0];
  const what = l === 'de' ? 'njemački (Deutsch)' : BCS.includes(l) ? 'srpski, hrvatski ili bosanski' : l === 'en' ? 'engleski' : lang;
  return 'Na telefonu nema instaliranog offline glasa za ' + what + '. Otvori Podešavanja → Sistem → Jezici i unos → Pretvaranje teksta u govor → Google Speech Services → Instaliraj glasovne podatke i preuzmi taj jezik.';
}

/** Picks a browser voice that runs locally on the device (never a network/cloud voice). */
export function pickLocalWebVoice<T extends { lang: string; localService: boolean }>(voices: readonly T[], tag: string): T | null {
  const local = voices.filter(v => v.localService === true);
  const t = tag.toLowerCase();
  const base = t.split('-')[0];
  const bases = BCS.includes(base) ? [base, ...BCS.filter(x => x !== base)] : [base];
  const exact = local.find(v => v.lang.toLowerCase().replace('_', '-') === t);
  if (exact) return exact;
  for (const b of bases) {
    const v = local.find(x => x.lang.toLowerCase().split(/[-_]/)[0] === b);
    if (v) return v;
  }
  return null;
}

type Listener = (speaking: boolean) => void;
let listener: Listener | null = null;
let speakingNow = false;
let pausedNow = false;
let session = 0;
const setSpeaking = (v: boolean) => { speakingNow = v; if (!v) pausedNow = false; listener?.(v); };
export const isSpeaking = () => speakingNow;
export const isPaused = () => pausedNow;
export function onSpeakingChange(fn: Listener | null) { listener = fn; }

(globalThis as any).__dsTtsDone = (id?: string) => { if (!id || id === 'ds' + session) setSpeaking(false); };

export function canSpeak(): boolean {
  return !!nativeTts() || !!(bridge as any)?.speak || (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined');
}

let lastFailure: SpeakResult | null = null;
/** True when the failed speak() call already told the user why (so the caller must not replace that toast). */
export function speakFailureWasExplained(failure: SpeakResult | null): boolean {
  if (!failure) return false;
  if (failure.reason === 'no_offline_voice') return true;
  return !!(failure.message && failure.message.trim()) && failure.reason !== 'empty';
}

/** Why the last speak() call did not start (e.g. no_offline_voice), or null. */
export const lastSpeakFailure = () => lastFailure;

function parseResult(raw: unknown): SpeakResult {
  if (typeof raw !== 'string') return { ok: !!raw };
  try { const o = JSON.parse(raw); return o && typeof o === 'object' ? o : { ok: false, reason: 'not_ready' }; }
  catch { return { ok: false, reason: 'not_ready' }; }
}

/**
 * Reads the text aloud with optional speech rate (0.75..1.5). Returns false when the device has no voice output.
 * Inside the Android app only installed offline voices are used (never a cloud voice).
 */
export function speak(text: string, lang: string, rate = 1.0): boolean {
  stopSpeaking();
  lastFailure = null;
  const formatted = formatTextForSpeech(text);
  const parts = chunks(formatted, nativeTts() ? 3400 : 1500);
  if (!parts.length) { lastFailure = { ok: false, reason: 'empty' }; return false; }
  const id = ++session;
  const tag = bcp47(lang);
  const native = nativeTts();
  if (native) {
    let res = parseResult((() => { try { return native.speak(parts.join(' '), tag, rate); } catch { return '{"ok":false,"reason":"not_ready"}'; } })());
    if (!res.ok && res.reason === 'not_ready') {
      // Engine still starting: retry once shortly, without blocking the UI.
      setSpeaking(true);
      setTimeout(() => {
        if (id !== session) return;
        res = parseResult((() => { try { return native.speak(parts.join(' '), tag, rate); } catch { return '{"ok":false,"reason":"not_ready"}'; } })());
        if (!res.ok) { lastFailure = res; setSpeaking(false); toast(res.reason === 'no_offline_voice' ? noOfflineVoiceMessage(lang, res.message) : (res.message || 'Čitanje naglas trenutno nije dostupno.'), 7000); }
      }, 1200);
      return true;
    }
    if (!res.ok) {
      lastFailure = res;
      if (res.reason === 'no_offline_voice') toast(noOfflineVoiceMessage(lang, res.message), 8000);
      else if (res.message) toast(res.message, 4000);
      return false;
    }
    setSpeaking(true);
    // The native side reports completion through window.__dsTtsDone only for the legacy bridge;
    // poll the native speaking state so the button returns to "Čitaj naglas" when reading ends.
    let seen = false;
    let ticks = 0;
    const poll = setInterval(() => {
      if (id !== session) { clearInterval(poll); return; }
      ticks++;
      let on = true;
      try { on = native.isSpeaking(); } catch { on = false; }
      if (on) seen = true;
      // The native call is queued on the UI thread, so ignore "not speaking" until reading has started (max ~3.5 s).
      if (!on && (seen || ticks >= 5)) { clearInterval(poll); setSpeaking(false); }
    }, 700);
    return true;
  }
  const br = bridge as any;
  if (br?.speakWithRate) {
    try { br.speakWithRate(JSON.stringify(parts), tag, 'ds' + id, rate); setSpeaking(true); return true; } catch { /* fall back */ }
  }
  if (br?.speak) {
    try { br.speak(JSON.stringify(parts), tag, 'ds' + id); setSpeaking(true); return true; } catch { /* fall back */ }
  }
  if (typeof speechSynthesis === 'undefined') return false;
  const voices = speechSynthesis.getVoices();
  // Offline-only guard on the web too: use a local voice, never a network voice.
  const voice = pickLocalWebVoice(voices, tag) || (['sr', 'hr', 'bs'].includes(lang) ? pickLocalWebVoice(voices, 'sr-RS') : null);
  if (!voice && voices.length) {
    lastFailure = { ok: false, reason: 'no_offline_voice' };
    toast(noOfflineVoiceMessage(lang), 7000);
    return false;
  }
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p);
    u.lang = tag;
    u.rate = rate;
    if (voice) u.voice = voice;
    if (i === parts.length - 1) { u.onend = () => { if (id === session) setSpeaking(false); }; u.onerror = () => { if (id === session) setSpeaking(false); }; }
    speechSynthesis.speak(u);
  });
  setSpeaking(true);
  return true;
}

export function togglePauseSpeaking(): boolean {
  if (typeof speechSynthesis === 'undefined' || !speakingNow) return false;
  if (pausedNow) {
    speechSynthesis.resume();
    pausedNow = false;
  } else {
    speechSynthesis.pause();
    pausedNow = true;
  }
  return pausedNow;
}

export function stopSpeaking() {
  session++;
  pausedNow = false;
  const br = bridge as any;
  try { br?.stopSpeaking?.(); } catch { /* */ }
  try { nativeTts()?.stop(); } catch { /* */ }
  try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* */ }
  if (speakingNow) setSpeaking(false);
}

/** Opens a floating offline Read Aloud controller bar with all 21+ languages, speed (0.75x-1.5x), Play/Pause/Stop. */
export function openReadAloudBar(root: HTMLElement, getText: () => Promise<string>, fallbackLang = 'sr'): HTMLElement | null {
  const existing = root.querySelector('.tts-bar');
  if (existing) { existing.remove(); stopSpeaking(); return null; }

  const langSel = h('select', { class: 'tts-select', 'aria-label': 'Jezik čitanja', 'data-testid': 'tts-lang' },
    ...TTS_LANGUAGES.map(l => h('option', { value: l.code }, l.label)),
  ) as HTMLSelectElement;

  const rateSel = h('select', { class: 'tts-select', 'aria-label': 'Brzina čitanja', 'data-testid': 'tts-rate' },
    h('option', { value: '0.75' }, '0.75×'),
    h('option', { value: '1', selected: true }, '1×'),
    h('option', { value: '1.25' }, '1.25×'),
    h('option', { value: '1.5' }, '1.5×'),
  ) as HTMLSelectElement;

  const playBtn = h('button', { class: 'btn primary', 'data-testid': 'tts-play' }, '▶ Čitaj naglas') as HTMLButtonElement;
  const pauseBtn = h('button', { class: 'btn', 'data-testid': 'tts-pause', style: { display: 'none' } }, '⏸ Pauza') as HTMLButtonElement;
  const stopBtn = h('button', { class: 'btn', 'data-testid': 'tts-stop' }, '⏹ Zaustavi') as HTMLButtonElement;

  playBtn.onclick = async () => {
    const txt = (await getText()).trim();
    if (!txt) { toast('Nema teksta za čitanje na ovoj stranici.', 2500); return; }
    const chosen = langSel.value === 'auto' ? guessLang(txt, fallbackLang) : langSel.value;
    const rate = parseFloat(rateSel.value) || 1;
    if (!canSpeak()) {
      toast('Uređaj nema instaliran glas za čitanje naglas.', 3500);
      return;
    }
    if (!speak(txt, chosen, rate)) {
      // speak() already showed the detailed reason (e.g. the no_offline_voice download hint); do not overwrite it.
      if (!speakFailureWasExplained(lastFailure)) toast('Uređaj nema instaliran glas za čitanje naglas.', 3500);
      return;
    }
    if (!bridge) pauseBtn.style.display = '';
  };

  pauseBtn.onclick = () => {
    const p = togglePauseSpeaking();
    pauseBtn.textContent = p ? '▶ Nastavi' : '⏸ Pauza';
  };

  stopBtn.onclick = () => {
    stopSpeaking();
    pauseBtn.style.display = 'none';
    pauseBtn.textContent = '⏸ Pauza';
  };

  const closeBtn = h('button', { class: 'icon-btn', title: 'Zatvori čitanje naglas', onclick: () => { stopSpeaking(); bar.remove(); } }, '✕');

  const bar = h('div', { class: 'tts-bar', 'data-testid': 'tts-bar' },
    h('span', { class: 'tts-label' }, '🔊'),
    playBtn, pauseBtn, stopBtn, langSel, rateSel, closeBtn,
  );
  root.appendChild(bar);
  return bar;
}
