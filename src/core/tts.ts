// Read aloud with the device's own voices: Android TextToSpeech through the app bridge,
// otherwise the browser's speechSynthesis (iPhone Safari, desktop). Nothing is sent to a server.
import { bridge } from '../android';

const STOP: Record<string, string[]> = {
  de: ['und', 'der', 'die', 'das', 'ist', 'nicht', 'mit', 'für', 'sich', 'auf', 'ein', 'eine', 'den', 'dem', 'von', 'zu', 'wir', 'sie', 'hat', 'wurde'],
  en: ['the', 'and', 'of', 'to', 'is', 'in', 'that', 'for', 'with', 'you', 'this', 'are', 'was', 'have', 'be', 'on'],
  sr: ['je', 'i', 'u', 'na', 'da', 'se', 'za', 'od', 'su', 'sa', 'koji', 'nije', 'ili', 'ali', 'kao', 'što', 'biti', 'smo'],
  fr: ['le', 'la', 'les', 'et', 'des', 'est', 'une', 'pour', 'dans', 'que', 'pas', 'avec', 'sur', 'nous', 'vous'],
  es: ['el', 'los', 'las', 'y', 'que', 'del', 'por', 'una', 'con', 'para', 'es', 'como', 'pero', 'muy'],
  it: ['il', 'di', 'che', 'e', 'non', 'per', 'una', 'sono', 'della', 'con', 'gli', 'anche', 'come', 'nel'],
};

/** Guesses the language of a text (for choosing the voice); falls back to the app language. */
export function guessLang(text: string, fallback: string): string {
  const sample = text.slice(0, 4000);
  if (/[\u0600-\u06FF]/.test(sample) && (sample.match(/[\u0600-\u06FF]/g)!.length > sample.length * 0.2)) return 'ar';
  const cyr = (sample.match(/[\u0400-\u04FF]/g) || []).length;
  if (cyr > sample.length * 0.2) return 'sr-Cyrl';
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

/** BCP-47 tag for a language id of the app. */
export function bcp47(l: string): string {
  return ({ sr: 'sr-Latn-RS', 'sr-Cyrl': 'sr-RS', bs: 'bs-BA', hr: 'hr-HR', en: 'en-GB', de: 'de-DE', fr: 'fr-FR', es: 'es-ES', it: 'it-IT', ar: 'ar' } as Record<string, string>)[l] ?? l;
}

/** Splits long text into sentence chunks that TTS engines accept. */
export function chunks(text: string, max = 1500): string[] {
  const out: string[] = [];
  const parts = text.replace(/\s+\n/g, '\n').split(/(?<=[.!?…:;])\s+|\n{2,}/);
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
let session = 0;
const setSpeaking = (v: boolean) => { speakingNow = v; listener?.(v); };
export const isSpeaking = () => speakingNow;
export function onSpeakingChange(fn: Listener | null) { listener = fn; }

// Android calls this when its TextToSpeech queue is finished or stopped.
(globalThis as any).__dsTtsDone = (id?: string) => { if (!id || id === 'ds' + session) setSpeaking(false); };

export function canSpeak(): boolean {
  return !!(bridge as any)?.speak || (typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined');
}

/** Reads the text aloud. Returns false when the device has no voice output. */
export function speak(text: string, lang: string): boolean {
  stopSpeaking();
  const parts = chunks(text);
  if (!parts.length) return false;
  const id = ++session;
  const br = bridge as any;
  if (br?.speak) {
    try { br.speak(JSON.stringify(parts), bcp47(lang), 'ds' + id); setSpeaking(true); return true; } catch { /* fall back */ }
  }
  if (typeof speechSynthesis === 'undefined') return false;
  const tag = bcp47(lang);
  const voices = speechSynthesis.getVoices();
  const voice = voices.find(v => v.lang.toLowerCase() === tag.toLowerCase()) || voices.find(v => v.lang.toLowerCase().startsWith(tag.slice(0, 2).toLowerCase()));
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p);
    u.lang = tag; if (voice) u.voice = voice;
    if (i === parts.length - 1) { u.onend = () => { if (id === session) setSpeaking(false); }; u.onerror = () => { if (id === session) setSpeaking(false); }; }
    speechSynthesis.speak(u);
  });
  setSpeaking(true);
  return true;
}

export function stopSpeaking() {
  session++;
  const br = bridge as any;
  try { br?.stopSpeaking?.(); } catch { /* */ }
  try { if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel(); } catch { /* */ }
  if (speakingNow) setSpeaking(false);
}
