// DocsStudio Phase 2 AI core:
// - Variant A: "Pošalji Grok Botu" (1-tap native share / Web Share, 100% free, zero keys)
// - Variant B: Built-in AI Assistant (BYOK: Google Gemini, Groq, Grok/xAI)
// SECURITY: User API keys are stored ONLY in localStorage on this device.
// They are NEVER stored in IndexedDB, NEVER synced to Google Drive, and NEVER embedded in builds.

import { bridge, bytesToBase64 } from '../android';
import { toast } from '../ui';

export type AiProviderId = 'gemini' | 'groq' | 'xai';

export interface AiProviderInfo {
  id: AiProviderId;
  name: string;
  badge: string;
  defaultModel: string;
  keyPlaceholder: string;
  helpUrl: string;
}

export const AI_PROVIDERS: Record<AiProviderId, AiProviderInfo> = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini (besplatni tier)',
    badge: 'Gemini',
    defaultModel: 'gemini-3.5-flash-lite',
    keyPlaceholder: 'AIza...',
    helpUrl: 'https://aistudio.google.com/apikey',
  },
  groq: {
    id: 'groq',
    name: 'Groq (besplatni tier)',
    badge: 'Groq',
    defaultModel: 'llama-3.3-70b-versatile',
    keyPlaceholder: 'gsk_...',
    helpUrl: 'https://console.groq.com/keys',
  },
  xai: {
    id: 'xai',
    name: 'Grok / xAI',
    badge: 'Grok',
    defaultModel: 'grok-3-mini',
    keyPlaceholder: 'xai-...',
    helpUrl: 'https://console.x.ai/',
  },
};

export interface AiSettings {
  provider: AiProviderId;
  model: string;
  apiKeys: Partial<Record<AiProviderId, string>>;
}

export const AI_STORAGE_KEY = 'ds_ai_settings_v1';

export function loadAiSettings(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): AiSettings {
  const fallback: AiSettings = { provider: 'gemini', model: AI_PROVIDERS.gemini.defaultModel, apiKeys: {} };
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(AI_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const provider: AiProviderId = parsed?.provider in AI_PROVIDERS ? parsed.provider : 'gemini';
    const model = typeof parsed?.model === 'string' && parsed.model.trim() ? parsed.model.trim() : AI_PROVIDERS[provider].defaultModel;
    const apiKeys: Partial<Record<AiProviderId, string>> = {};
    if (parsed?.apiKeys && typeof parsed.apiKeys === 'object') {
      for (const id of Object.keys(AI_PROVIDERS) as AiProviderId[]) {
        if (typeof parsed.apiKeys[id] === 'string' && parsed.apiKeys[id].trim()) {
          apiKeys[id] = parsed.apiKeys[id].trim();
        }
      }
    }
    return { provider, model, apiKeys };
  } catch {
    return fallback;
  }
}

export function saveAiSettings(settings: AiSettings, storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  if (!storage) return;
  storage.setItem(AI_STORAGE_KEY, JSON.stringify(settings));
}

export function clearAiKey(provider: AiProviderId, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): AiSettings {
  const cur = loadAiSettings(storage);
  delete cur.apiKeys[provider];
  saveAiSettings(cur, storage);
  return cur;
}

export interface AiMessage {
  role: 'user' | 'assistant';
  content: string;
}

export function extractSafeContext(text: string, maxChars = 18_000): { text: string; truncated: boolean } {
  const clean = (text || '').replace(/\r\n/g, '\n').trim();
  if (clean.length <= maxChars) return { text: clean, truncated: false };
  return {
    text: clean.slice(0, maxChars) + '\n\n[… ostatak dokumenta je skraćen radi brze obrade …]',
    truncated: true,
  };
}

export interface BuiltRequest {
  url: string;
  init: RequestInit;
}

const SYSTEM_PROMPT = 'Ti si ugrađeni AI pomoćnik u aplikaciji DocsStudio. Odgovaraj jasno, tačno i sažeto na jeziku na kojem ti se korisnik obraća (podrazumijevano srpski, ijekavica). Kada analiziraš dokument, oslanjaj se na dostavljeni tekst dokumenta.';

export function buildAiRequest(
  provider: AiProviderId,
  apiKey: string,
  model: string,
  messages: AiMessage[],
  docContext?: string,
): BuiltRequest {
  const cleanModel = (model || AI_PROVIDERS[provider].defaultModel).trim();
  const sysText = docContext
    ? SYSTEM_PROMPT + '\n\n--- TEKST OTVORENOG DOKUMENTA ---\n' + extractSafeContext(docContext).text
    : SYSTEM_PROMPT;

  if (provider === 'gemini') {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(cleanModel) + ':generateContent?key=' + encodeURIComponent(apiKey);
    const body = {
      system_instruction: { parts: [{ text: sysText }] },
      contents: messages.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      generationConfig: { temperature: 0.3 },
    };
    return {
      url,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    };
  }

  const endpoint = provider === 'groq'
    ? 'https://api.groq.com/openai/v1/chat/completions'
    : 'https://api.x.ai/v1/chat/completions';

  const body = {
    model: cleanModel,
    temperature: 0.3,
    messages: [
      { role: 'system', content: sysText },
      ...messages.map(m => ({ role: m.role, content: m.content })),
    ],
  };
  return {
    url: endpoint,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
      },
      body: JSON.stringify(body),
    },
  };
}

export function parseAiResponse(provider: AiProviderId, json: any): string {
  if (provider === 'gemini') {
    const parts = json?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const txt = parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('').trim();
      if (txt) return txt;
    }
    throw new Error(json?.error?.message || 'Prazan odgovor od Gemini API-ja');
  }
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content === 'string' && content.trim()) return content.trim();
  throw new Error(json?.error?.message || 'Prazan odgovor od AI API-ja');
}

export async function callAi(
  provider: AiProviderId,
  apiKey: string,
  model: string,
  messages: AiMessage[],
  docContext?: string,
): Promise<string> {
  if (!apiKey.trim()) throw new Error('Unesi API ključ u podešavanjima.');
  const req = buildAiRequest(provider, apiKey.trim(), model, messages, docContext);
  const res = await fetch(req.url, req.init);
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const errMsg = json?.error?.message || json?.message || ('HTTP ' + res.status);
    throw new Error(errMsg);
  }
  return parseAiResponse(provider, json);
}

/** Variant A: 1-tap share to Grok Bot (Android Intent.ACTION_SEND via bridge, or Web Share / clipboard fallback). */
export async function shareTextToGrokBot(text: string, title = 'DocsStudio'): Promise<void> {
  const clean = text.trim();
  if (!clean) { toast('Nema teksta za slanje.', 2500); return; }
  if (bridge?.shareText) {
    bridge.shareText(clean);
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({ title, text: clean });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(clean);
    toast('Tekst je kopiran u clipboard — zalijepi ga u Grok Bot chat ✓', 3500);
  } catch {
    toast('Kopiraj tekst ručno i pošalji Grok Botu.', 3500);
  }
}

export async function shareFileToGrokBot(filename: string, mime: string, bytes: Uint8Array): Promise<void> {
  if (bridge?.saveFile) {
    bridge.saveFile(filename, mime, bytesToBase64(bytes), 'share');
    return;
  }
  const file = new File([bytes as BlobPart], filename, { type: mime });
  if (typeof navigator !== 'undefined' && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ title: filename, files: [file] });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  // Fallback: trigger download with helpful hint
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.style.display = 'none';
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 30_000);
  toast('Fajl je preuzet — priloži ga direktno u Grok Bot chat ✓', 3500);
}

export const OFFICIAL_LETTER_PROMPT =
  'Analiziraj ovaj dopis / račun / ugovor na jednostavnom srpskom (ijekavica) i jasno izdvoji:\n' +
  '1) Šta tačno traže od mene (jednostavnim jezikom)\n' +
  '2) Rokovi (svi važni datumi)\n' +
  '3) Iznosi, IBAN i poziv na broj / Verwendungszweck (ako postoje)\n' +
  '4) Preporučeni sljedeći korak.';

export function buildLetterDeadlinePrompt(docText?: string): string {
  const ctx = docText ? extractSafeContext(docText, 12_000).text : '';
  return ctx ? OFFICIAL_LETTER_PROMPT + '\n\n--- DOPIS ---\n' + ctx : OFFICIAL_LETTER_PROMPT;
}
