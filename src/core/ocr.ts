// On-device OCR helpers: language choice, text-quality check and a cache of recognised words.
import { kvGet, kvSet } from '../store';
import type { OcrWord } from './pdftools';

const UI_TO_OCR: Record<string, string> = { sr: 'srp_latn', 'sr-Cyrl': 'srp', bs: 'bos', hr: 'hrv', en: 'eng', de: 'deu', fr: 'fra', es: 'spa', it: 'ita', ar: 'ara' };

/** German (the certificate language Dario uses most) plus the app language. */
export function autoOcrLangs(uiLang: string): string[] {
  const l = UI_TO_OCR[uiLang] ?? 'eng';
  return l === 'deu' ? ['deu'] : ['deu', l];
}

/**
 * 'none': (almost) no text, e.g. a scanned page.
 * 'garbled': text exists but cannot be decoded to real characters (fonts without ToUnicode,
 *   custom encodings): replacement chars, private-use codes, control chars, or no real letters.
 * 'ok': usable text.
 */
export function textQuality(text: string): 'ok' | 'none' | 'garbled' {
  const chars = Array.from(text).filter(c => !/\s/.test(c));
  if (chars.length < 12) return 'none';
  let bad = 0, letters = 0;
  for (const c of chars) {
    const cp = c.codePointAt(0)!;
    if (cp === 0xfffd || (cp >= 0xe000 && cp <= 0xf8ff) || cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0xf0000 && cp <= 0x10fffd)) bad++;
    else if (/\p{L}|\p{N}/u.test(c)) letters++;
  }
  if (bad / chars.length > 0.2) return 'garbled';
  if (letters / chars.length < 0.4) return 'garbled';
  return 'ok';
}

export interface OcrPage { words: OcrWord[]; w: number; h: number; langs: string }

export async function hashBytes(b: Uint8Array): Promise<string> {
  try {
    const d = await crypto.subtle.digest('SHA-1', b as unknown as BufferSource);
    return Array.from(new Uint8Array(d)).map(x => x.toString(16).padStart(2, '0')).join('');
  } catch {
    let x = 2166136261;
    for (let i = 0; i < b.length; i += 7) { x ^= b[i]; x = Math.imul(x, 16777619); }
    return (x >>> 0).toString(16) + '-' + b.length;
  }
}

export const ocrCacheKey = (hash: string, index: number, rot: number, langs: string[]) => 'ocr:' + hash + ':' + index + ':' + rot + ':' + langs.join('+');
export const ocrCacheGet = (k: string) => kvGet<OcrPage>(k).catch(() => undefined);
export const ocrCacheSet = (k: string, v: OcrPage) => kvSet(k, v).catch(() => undefined);

type Worker = { recognize: (c: HTMLCanvasElement, o?: object, out?: object) => Promise<any>; terminate: () => Promise<any> };
let workerP: Promise<Worker> | null = null;
let workerLangs = '';
let progressCb: ((p: number, status: string) => void) | null = null;

async function getWorker(langs: string[]): Promise<Worker> {
  const key = langs.join('+');
  if (workerP && workerLangs === key) return workerP;
  if (workerP) { const old = workerP; workerP = null; old.then(w => w.terminate()).catch(() => undefined); }
  workerLangs = key;
  workerP = (async () => {
    const T = await import('tesseract.js');
    return (await T.createWorker(langs, 1, { logger: (m: any) => progressCb?.(m.progress ?? 0, m.status ?? '') })) as unknown as Worker;
  })();
  workerP.catch(() => { workerP = null; });
  return workerP;
}

/** Recognises one rendered page image; returns words with boxes in canvas pixels. */
export async function ocrCanvas(canvas: HTMLCanvasElement, langs: string[], onProgress?: (p: number, status: string) => void): Promise<OcrWord[]> {
  const w = await getWorker(langs);
  progressCb = onProgress ?? null;
  try {
    const r = await w.recognize(canvas, {}, { blocks: true, text: true });
    const words: OcrWord[] = [];
    for (const b of r.data.blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) for (const wd of l.words ?? []) {
      if (wd.text?.trim() && (wd.confidence ?? 100) > 20) words.push({ text: wd.text, x0: wd.bbox.x0, y0: wd.bbox.y0, x1: wd.bbox.x1, y1: wd.bbox.y1 });
    }
    return words;
  } finally { progressCb = null; }
}
