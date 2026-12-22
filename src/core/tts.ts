// Read aloud with the device's own voices: Android TextToSpeech through the app bridge,
// otherwise the browser's speechSynthesis (iPhone Safari, desktop). Nothing is sent to a server.
// Supports ALL 21+ languages (incl. Serbian, German, English, Greek, Chinese, Japanese, etc.) + speed & pause.
import { bridge } from '../android';
import { h, toast } from '../ui';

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
  de: ['und', 'der', 'die', 'das', 'ist', 'nicht', 'mit', 'für', 'sich', 'auf', 'ein', 'eine', 'den', 'dem', 'von', 'zu', 'wir', 'sie', 'hat', 'wurde'],
  en: ['the', 'and', 'of', 'to', 'is', 'in', 'that', 'for', 'with', 'you', 'this', 'are', 'was', 'have', 'be', 'on'],
  sr: ['je', 'i', 'u', 'na', 'da', 'se', 'za', 'od', 'su', 'sa', 'koji', 'nije', 'ili', 'ali', 'kao', 'što', 'biti', 'smo'],
  fr: ['le', 'la', 'les', 'et', 'des', 'est', 'une', 'pour', 'dans', 'que', 'pas', 'avec', 'sur', 'nous', 'vous'],
  es: ['el', 'los', 'las', 'y', 'que', 'del', 'por', 'una', 'con', 'para', 'es', 'como', 'pero', 'muy'],
  it: ['il', 'di', 'che', 'e', 'non', 'per', 'una', 'sono', 'della', 'con', 'gli', 'anche', 'come', 'nel'],
  tr: ['ve', 'bir', 'bu', 'için', 'ile', 'olan', 'olarak', 'daha', 'çok', 'gibi'],
  nl: ['de', 'het', 'een', 'van', 'en', 'in', 'is', 'dat', 'op', 'te', 'voor', 'met'],
  pt: ['de', 'que', 'não', 'uma', 'para', 'com', 'por', 'mais', 'como', 'dos'],
  pl: ['nie', 'się', 'jest', 'oraz', 'przez', 'jego', 'jako', 'tylko', 'może'],
};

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
  let best = '', bestN = 0;
  for (const [l, list] of Object.entries(STOP)) {
    const set = new Set(list);
    const n = words.filter(w => set.has(w)).length;
    if (n > bestN) { best = l; bestN = n; }
  }
  if (/[äöüß]/i.test(sample) && (best === '' || best === 'de' || bestN < 3)) return 'de';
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
  const parts = text.replace(/\s+\n/g, '\n').split(/(?<=[.!?…:;。！？])\s+|\n{2,}/);
  let cur = '';
  for (const p of parts) {
    const s = p.replace(/\s+/g, ' ').trim();
    if (!s) continue;
    if ((cur + ' ' + s).length > max && cur) { out.push(cur); cur = ''; }
    if (s.length > max) { for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max)); continue; }
    cur = cur ? cur + ' ' + s : s;
  }
  if (cur) out.push(cur);
  return out;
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
  return !!(bridge as any)?.speak || (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined');
}

/** Reads the text aloud with optional speech rate (0.75..1.5). Returns false when the device has no voice output. */
export function speak(text: string, lang: string, rate = 1.0): boolean {
  stopSpeaking();
  const parts = chunks(text);
  if (!parts.length) return false;
  const id = ++session;
  const tag = bcp47(lang);
  const br = bridge as any;
  if (br?.speakWithRate) {
    try { br.speakWithRate(JSON.stringify(parts), tag, 'ds' + id, rate); setSpeaking(true); return true; } catch { /* fall back */ }
  }
  if (br?.speak) {
    try { br.speak(JSON.stringify(parts), tag, 'ds' + id); setSpeaking(true); return true; } catch { /* fall back */ }
  }
  if (typeof speechSynthesis === 'undefined') return false;
  const voices = speechSynthesis.getVoices();
  const voice = voices.find(v => v.lang.toLowerCase() === tag.toLowerCase()) || voices.find(v => v.lang.toLowerCase().startsWith(tag.slice(0, 2).toLowerCase()));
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

  const playBtn = h('button', { class: 'btn primary', 'data-testid': 'tts-play' }, '▶ Čitaj') as HTMLButtonElement;
  const pauseBtn = h('button', { class: 'btn', 'data-testid': 'tts-pause', style: { display: 'none' } }, '⏸ Pauza') as HTMLButtonElement;
  const stopBtn = h('button', { class: 'btn', 'data-testid': 'tts-stop' }, '⏹') as HTMLButtonElement;

  playBtn.onclick = async () => {
    const txt = (await getText()).trim();
    if (!txt) { toast('Nema teksta za čitanje na ovoj stranici.', 2500); return; }
    const chosen = langSel.value === 'auto' ? guessLang(txt, fallbackLang) : langSel.value;
    const rate = parseFloat(rateSel.value) || 1;
    if (!canSpeak() || !speak(txt, chosen, rate)) {
      toast('Uređaj nema instaliran glas za čitanje naglas.', 3500);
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
