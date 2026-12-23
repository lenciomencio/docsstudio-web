// DocsStudio Phase 2 AI core:
// - Variant A: "Pošalji Grok Botu" (1-tap native share / Web Share, 100% free, zero keys)
// - Variant B: Built-in AI Assistant (BYOK: Google Gemini, Groq, Grok/xAI)
// SECURITY: User API keys are stored ONLY in localStorage on this device.
// They are NEVER stored in IndexedDB, NEVER synced to Google Drive, and NEVER embedded in builds.

import { bridge, bytesToBase64, copyTextToClipboard, getAndroidAiProxyUrl, getAndroidAiFetch } from '../android';
import { toast } from '../ui';
import { t71 } from '../i18n71';

import { isPrivateHost } from '../utils/wifiPairing';

export type AiProviderId = 'gemini' | 'groq' | 'xai' | 'openrouter' | 'deepseek' | 'mistral' | 'cerebras' | 'sambanova' | 'local';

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
    defaultModel: 'openai/gpt-oss-20b',
    keyPlaceholder: 'gsk_...',
    helpUrl: 'https://console.groq.com/keys',
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter (besplatni i plaćeni modeli)',
    badge: 'OpenRouter',
    defaultModel: 'openrouter/free',
    keyPlaceholder: 'sk-or-v1-...',
    helpUrl: 'https://openrouter.ai/keys',
  },
  mistral: { id: 'mistral', name: 'Mistral (besplatni tier)', badge: 'Mistral', defaultModel: 'mistral-small-latest', keyPlaceholder: '...', helpUrl: 'https://console.mistral.ai/api-keys/' },
  cerebras: { id: 'cerebras', name: 'Cerebras (besplatni tier)', badge: 'Cerebras', defaultModel: 'llama-3.3-70b', keyPlaceholder: 'csk-...', helpUrl: 'https://cloud.cerebras.ai/' },
  sambanova: { id: 'sambanova', name: 'SambaNova (besplatni tier)', badge: 'SambaNova', defaultModel: 'gpt-oss-120b', keyPlaceholder: '...', helpUrl: 'https://cloud.sambanova.ai/apis' },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek API',
    badge: 'DeepSeek',
    defaultModel: 'deepseek-chat',
    keyPlaceholder: 'sk-...',
    helpUrl: 'https://platform.deepseek.com/api_keys',
  },
  xai: {
    id: 'xai',
    name: 'Grok / xAI',
    badge: 'Grok',
    defaultModel: 'grok-3-mini',
    keyPlaceholder: 'xai-...',
    helpUrl: 'https://console.x.ai/',
  },
  // Runs on the user's own computer; needs a started server there. This is NOT the built-in offline assistant.
  local: {
    id: 'local',
    name: 'Local AI Server (PC / LAN)',
    badge: 'PC / LAN',
    defaultModel: 'llama3.2',
    keyPlaceholder: '',
    helpUrl: 'https://ollama.com/download',
  },
};

/** Order of the provider lists: Gemini, the other free tiers, paid-only APIs, the local server last. */
export const AI_PROVIDER_ORDER: readonly AiProviderId[] = ['gemini', 'groq', 'openrouter', 'sambanova', 'mistral', 'cerebras', 'deepseek', 'xai', 'local'];

/** Models a service has switched off. A saved copy of one of these falls back to the current default. */
const RETIRED_MODELS: Partial<Record<AiProviderId, readonly string[]>> = { groq: ['llama-3.3-70b-versatile'], sambanova: ['Meta-Llama-3.3-70B-Instruct'] };

export interface AiSettings {
  provider: AiProviderId;
  /** Model of the selected provider. */
  model: string;
  /** Own model per provider. A provider without an entry uses its default model. */
  models?: Partial<Record<AiProviderId, string>>;
  apiKeys: Partial<Record<AiProviderId, string>>;
  /** Address of the local AI server (OpenAI-compatible) */
  localUrl?: string;
}

export const DEFAULT_LOCAL_URL = 'http://localhost:11434/v1';
/** Only this device or the home network is accepted, so "local" can never mean a server on the internet. */
export function normalizeLocalUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim() || DEFAULT_LOCAL_URL);
    if (!/^https?:$/.test(u.protocol) || !isPrivateHost(u.hostname) || u.username || u.password) return null;
    return (u.origin + u.pathname).replace(/\/+$/, '');
  } catch { return null; }
}

export type AiPrivacy = 'local_only' | 'pii_masked' | 'manual_confirm';
export const AI_PRIVACY_KEY = 'ds_ai_privacy_v1';
export function getAiPrivacy(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): AiPrivacy {
  const v = storage?.getItem(AI_PRIVACY_KEY);
  return v === 'local_only' || v === 'pii_masked' ? v : 'manual_confirm';
}
export const setAiPrivacy = (v: AiPrivacy, storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined) => storage?.setItem(AI_PRIVACY_KEY, v);
/** Ready to send: a key for the online services, nothing for the local server. */
export const aiReady = (s: AiSettings) => s.provider === 'local' || !!s.apiKeys[s.provider];

export const AI_STORAGE_KEY = 'ds_ai_settings_v1';

/** The model a provider would use now: its own saved model, otherwise its default. */
export function modelFor(s: Pick<AiSettings, 'models'>, provider: AiProviderId): string {
  return s.models?.[provider]?.trim() || AI_PROVIDERS[provider].defaultModel;
}
/** Selects a provider and brings back its own saved model. Other providers stay untouched. */
export function selectProvider(s: AiSettings, provider: AiProviderId): AiSettings {
  s.provider = provider;
  s.model = modelFor(s, provider);
  return s;
}
/** Saves a model for one provider only. An empty value or the default removes the custom entry. */
export function setProviderModel(s: AiSettings, provider: AiProviderId, model: string): AiSettings {
  const m = model.trim();
  s.models = { ...s.models };
  if (m && m !== AI_PROVIDERS[provider].defaultModel) s.models[provider] = m; else delete s.models[provider];
  if (s.provider === provider) s.model = modelFor(s, provider);
  return s;
}
/** Providers that can be used right away: a saved key, or a local server the user has set up. */
export const configuredProviders = (s: AiSettings): AiProviderId[] =>
  AI_PROVIDER_ORDER.filter(p => (p === 'local' ? s.provider === 'local' || !!s.localUrl : !!s.apiKeys[p]?.trim()));

export function loadAiSettings(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): AiSettings {
  const fallback: AiSettings = { provider: 'gemini', model: AI_PROVIDERS.gemini.defaultModel, models: {}, apiKeys: {} };
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(AI_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const apiKeys: Partial<Record<AiProviderId, string>> = {};
    if (parsed?.apiKeys && typeof parsed.apiKeys === 'object') {
      for (const id of Object.keys(AI_PROVIDERS) as AiProviderId[]) {
        if (typeof parsed.apiKeys[id] === 'string' && parsed.apiKeys[id].trim()) {
          apiKeys[id] = parsed.apiKeys[id].trim();
        }
      }
    }
    const provider: AiProviderId = parsed?.provider in AI_PROVIDERS
      ? parsed.provider
      : (AI_PROVIDER_ORDER.find(id => id !== 'local' && !!apiKeys[id]) ?? 'gemini');
    const models: Partial<Record<AiProviderId, string>> = {};
    // settings from before 7.2.5 hold one model only; it belongs to the provider selected then
    const saved = parsed?.models && typeof parsed.models === 'object' ? parsed.models : (parsed?.provider in AI_PROVIDERS ? { [provider]: parsed?.model } : {});
    for (const id of Object.keys(AI_PROVIDERS) as AiProviderId[]) {
      const m = typeof saved[id] === 'string' ? saved[id].trim() : '';
      if (m && m !== AI_PROVIDERS[id].defaultModel && !RETIRED_MODELS[id]?.includes(m)) models[id] = m;
    }
    const model = modelFor({ models }, provider);
    return { provider, model, models, apiKeys, ...(typeof parsed?.localUrl === 'string' ? { localUrl: parsed.localUrl } : {}) };
  } catch {
    return fallback;
  }
}

export function saveAiSettings(settings: AiSettings, storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  if (!storage) return;
  const models = settings.models ?? { [settings.provider]: settings.model };
  storage.setItem(AI_STORAGE_KEY, JSON.stringify({ ...settings, models, model: modelFor({ models }, settings.provider) }));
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

/** Optional parts of a request: more instructions, a page picture (base64 JPEG) and a JSON answer. */
export interface AiExtra {
  system?: string; imageJpg?: string; json?: boolean;
  /** Called when the selected cloud provider hit a limit/outage and another saved key took over. */
  onFailover?: (from: AiProviderId, to: AiProviderId, reason: string) => void;
  /** Disable automatic failover (e.g. when testing one specific key). */
  noFailover?: boolean;
}
/** Whether the chosen model can look at pictures. Unknown models get the measured page layout as text instead. */
export function modelSeesImages(provider: AiProviderId, model: string): boolean {
  const m = (model || AI_PROVIDERS[provider].defaultModel).toLowerCase();
  if (provider === 'gemini') return m.startsWith('gemini');
  if (provider === 'deepseek') return /vision|-vl\b/.test(m);
  if (provider === 'openrouter') {
    if (m === 'openrouter/free' || m.startsWith('deepseek/')) return /vision|-vl\b/.test(m);
    return /vision|llava|llama-?4|-vl\b|vl:|scout|maverick|gemma-?3|gpt-4o|gpt-4\.1|gpt-5|claude|gemini|pixtral|qwen.*vl/.test(m);
  }
  if (provider === 'mistral') return /pixtral|mistral-(?:small|medium)-(?:latest|2[5-9])/.test(m);
  if (provider === 'cerebras') return /vision|-vl\b|scout|maverick|llama-?4/.test(m);
  if (provider === 'sambanova') return /vision|-vl\b|scout|maverick|llama-?4/.test(m);
  if (provider === 'xai') return /vision|grok-(?:[4-9]|\d{2})/.test(m);
  return /vision|llava|llama-?4|-vl\b|vl:|scout|maverick|gemma-?3|minicpm-v|moondream/.test(m);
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
  localUrl?: string,
  extra: AiExtra = {},
): BuiltRequest {
  const cleanModel = (model || AI_PROVIDERS[provider].defaultModel).trim();
  const base0 = extra.system ? SYSTEM_PROMPT + '\n\n' + extra.system : SYSTEM_PROMPT;
  const sysText = docContext
    ? base0 + '\n\n--- TEKST OTVORENOG DOKUMENTA ---\n' + extractSafeContext(docContext).text
    : base0;
  const imageAt = extra.imageJpg ? messages.length - 1 : -1;

  if (provider === 'gemini') {
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(cleanModel) + ':generateContent?key=' + encodeURIComponent(apiKey);
    const body = {
      system_instruction: { parts: [{ text: sysText }] },
      contents: messages.map((m, i) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }, ...(i === imageAt ? [{ inline_data: { mime_type: 'image/jpeg', data: extra.imageJpg } }] : [])],
      })),
      generationConfig: { temperature: extra.json ? 0.1 : 0.3, ...(extra.json && cleanModel.startsWith('gemini') ? { responseMimeType: 'application/json' } : {}) },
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

  const base = provider === 'local' ? normalizeLocalUrl(localUrl ?? DEFAULT_LOCAL_URL) : null;
  if (provider === 'local' && !base) throw new Error(t71('localUrlBad'));
  const endpoint = provider === 'local' ? base + '/chat/completions' : provider === 'groq'
    ? 'https://api.groq.com/openai/v1/chat/completions'
    : provider === 'openrouter' ? 'https://openrouter.ai/api/v1/chat/completions'
    : provider === 'deepseek' ? 'https://api.deepseek.com/chat/completions'
    : provider === 'mistral' ? 'https://api.mistral.ai/v1/chat/completions'
    : provider === 'cerebras' ? 'https://api.cerebras.ai/v1/chat/completions'
    : provider === 'sambanova' ? 'https://api.sambanova.ai/v1/chat/completions'
    : 'https://api.x.ai/v1/chat/completions';

  const body = {
    model: cleanModel,
    temperature: 0.3,
    messages: [
      { role: 'system', content: sysText },
      ...messages.map((m, i) => ({
        role: m.role,
        content: i === imageAt ? [{ type: 'text', text: m.content }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + extra.imageJpg } }] : m.content,
      })),
    ],
  };
  return {
    url: endpoint,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
        ...(provider === 'openrouter' ? { 'HTTP-Referer': 'https://lenciomencio.github.io/docsstudio-web/', 'X-Title': 'DocsStudio' } : {}),
      },
      body: JSON.stringify(body),
    },
  };
}

/** The service answered, but without any text. */
export class AiEmptyError extends Error {
  constructor(message: string) { super(message); this.name = 'AiEmptyError'; }
}
export class AiHttpError extends Error {
  constructor(message: string, public status: number) { super(message); this.name = 'AiHttpError'; }
}
export class AiCorsError extends Error {
  constructor(message: string) { super(message); this.name = 'AiCorsError'; }
}

/** Some services (OpenRouter) report a failure inside an HTTP 200 answer. */
function errorInBody(json: any): AiHttpError | null {
  if (!json?.error) return null;
  const code = Number(json.error.code);
  return new AiHttpError(json.error.message || String(json.error), code >= 400 && code < 600 ? code : 502);
}

export function parseAiResponse(provider: AiProviderId, json: any): string {
  if (provider === 'gemini') {
    const parts = json?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const txt = parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('').trim();
      if (txt) return txt;
    }
    throw errorInBody(json) ?? new AiEmptyError('Prazan odgovor od Gemini API-ja');
  }
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content === 'string' && content.trim()) return content.trim();
  throw errorInBody(json) ?? new AiEmptyError('Prazan odgovor od AI API-ja');
}

/** Cloud failover order: free-friendly tiers first. Never contains 'local'. */
export const AI_FAILOVER_ORDER: AiProviderId[] = ['gemini', 'groq', 'openrouter', 'sambanova', 'mistral', 'cerebras', 'deepseek', 'xai'];

const QUOTA_RE = /quota|rate.?limit|too many requests|credit|balance|exhaust|insufficient|billing|limit reached/i;

/** Groq and others answer 400 for a model that was switched off or never existed. */
const MODEL_GONE_RE = /decommission|deprecat|model[^.]{0,60}(?:not found|not exist|no longer|retired|unavailable|not supported)|no endpoints found|unknown model|invalid model/i;

/** Whether an error should make DocsStudio try the next saved cloud key. Other 400s and aborts never fail over. */
export function isFailoverError(e: unknown): boolean {
  const err = e as { name?: string; status?: number; message?: string } | null;
  if (!err) return false;
  if (err.name === 'AbortError') return false;
  if (err.name === 'AiEmptyError' || err.name === 'AiCorsError') return true;
  const msg = String(err.message ?? '');
  if (typeof err.status === 'number') {
    if ([402, 404, 410, 429, 500, 502, 503, 504].includes(err.status)) return true;
    if (err.status === 400) return MODEL_GONE_RE.test(msg);
    if (err.status === 403) return QUOTA_RE.test(msg);
    return false;
  }
  if (err.name === 'TypeError') return true; // fetch network failure
  return QUOTA_RE.test(msg);
}

/** Providers that block direct browser/WebView CORS requests and must use the native Android proxy when available. */
const ANDROID_PROXY_PROVIDERS: ReadonlySet<AiProviderId> = new Set(['sambanova']);

function toAndroidProxyRequest(req: BuiltRequest, proxyUrl: string): BuiltRequest {
  const headers: Record<string, string> = {
    ...((req.init.headers as Record<string, string>) || {}),
    'X-Target-Url': req.url,
  };
  return { url: proxyUrl, init: { ...req.init, headers } };
}

function isFetchNetworkError(e: unknown): boolean {
  const err = e as { name?: string; message?: string } | null;
  if (!err || err.name === 'AbortError') return false;
  if (err.name === 'TypeError') return true;
  return /failed to fetch|networkerror|load failed/i.test(String(err.message ?? ''));
}

/** How long one AI request may take before DocsStudio stops waiting (so "Testiraj vezu" never stays on "Radim…"). */
export const AI_REQUEST_TIMEOUT_MS = 60_000;
export class AiTimeoutError extends Error {
  constructor(message: string) { super(message); this.name = 'AiTimeoutError'; }
}
const timeoutMessage = () => 'AI servis nije odgovorio u roku od ' + Math.round(AI_REQUEST_TIMEOUT_MS / 1000) + ' sekundi. Provjeri internet vezu i pokušaj ponovo.';

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  if (typeof AbortController === 'undefined') return fetch(url, init);
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, AI_REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctl.signal });
  } catch (e) {
    if (timedOut) throw new AiTimeoutError(timeoutMessage());
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Sends the request through the native Android HTTPS call (no localhost HTTP, no CORS). */
function callViaNativeAndroid(nativeFetch: (u: string, h: string, b: string) => string, req: BuiltRequest): Response {
  let raw: string;
  try {
    raw = nativeFetch(req.url, JSON.stringify(req.init.headers ?? {}), typeof req.init.body === 'string' ? req.init.body : '');
  } catch (e) {
    throw new Error('Android AI veza nije uspjela: ' + ((e as Error)?.message || String(e)));
  }
  let parsed: { status?: unknown; contentType?: unknown; body?: unknown; error?: unknown } | null = null;
  try { parsed = JSON.parse(raw || 'null'); } catch { parsed = null; }
  if (!parsed || typeof parsed !== 'object') throw new Error('Android AI veza nije uspjela: neispravan odgovor.');
  if (parsed.error !== undefined && typeof parsed.status !== 'number') throw new Error('Android AI veza nije uspjela: ' + String(parsed.error));
  const status = Number(parsed.status);
  const body = typeof parsed.body === 'string' ? parsed.body : '';
  const ct = typeof parsed.contentType === 'string' && parsed.contentType ? parsed.contentType : 'application/json';
  return new Response(status === 204 ? null : body, { status: status >= 200 && status <= 599 ? status : 502, headers: { 'Content-Type': ct } });
}

async function callAiOnce(provider: AiProviderId, apiKey: string, model: string, messages: AiMessage[], docContext: string | undefined, extra: AiExtra, localUrl?: string): Promise<string> {
  if (provider !== 'local' && !apiKey.trim()) throw new Error(t71('aiNeedKey'));
  const req = buildAiRequest(provider, apiKey.trim(), model, messages, docContext, localUrl, extra);
  const nativeFetch = provider !== 'local' ? getAndroidAiFetch() : null;
  const proxyUrl = provider !== 'local' ? getAndroidAiProxyUrl() : null;
  let res: Response;
  if (nativeFetch && ANDROID_PROXY_PROVIDERS.has(provider)) {
    res = callViaNativeAndroid(nativeFetch, req);
  } else if (proxyUrl && ANDROID_PROXY_PROVIDERS.has(provider)) {
    const proxied = toAndroidProxyRequest(req, proxyUrl);
    res = await fetchWithTimeout(proxied.url, proxied.init);
  } else {
    try {
      res = await fetchWithTimeout(req.url, req.init);
    } catch (e) {
      if (e instanceof AiTimeoutError) throw e;
      if (provider === 'local') throw new Error(t71('localNoAnswer'));
      if (nativeFetch && isFetchNetworkError(e)) {
        res = callViaNativeAndroid(nativeFetch, req);
      } else if (proxyUrl && isFetchNetworkError(e)) {
        const proxied = toAndroidProxyRequest(req, proxyUrl);
        res = await fetchWithTimeout(proxied.url, proxied.init);
      } else if (!proxyUrl && !nativeFetch && ANDROID_PROXY_PROVIDERS.has(provider) && isFetchNetworkError(e)) {
        const label = AI_PROVIDERS[provider].name.replace(/\s*\([^)]*\)\s*$/, '');
        throw new AiCorsError(`${label} blokira direktne zahtjeve iz web browsera (CORS). Koristi ga u DocsStudio Android aplikaciji.`);
      } else {
        throw e;
      }
    }
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const errMsg = json?.error?.message || json?.message || (typeof json?.error === 'string' ? json.error : 'HTTP ' + res.status);
    throw new AiHttpError(errMsg, res.status);
  }
  return parseAiResponse(provider, json);
}

export async function callAi(
  provider: AiProviderId,
  apiKey: string,
  model: string,
  messages: AiMessage[],
  docContext?: string,
  extra: AiExtra = {},
): Promise<string> {
  if (provider !== 'local' && getAiPrivacy() === 'local_only') throw new Error(t71('aiLocalOnlyBlocked'));
  const settings = loadAiSettings();
  const { onFailover, noFailover, ...base } = extra;
  // PRIVACY: local (PC / LAN) never fails over to a cloud provider.
  if (provider === 'local' || noFailover) return callAiOnce(provider, apiKey, model, messages, docContext, base, settings.localUrl);
  const tried: string[] = [];
  let lastErr: unknown;
  try { return await callAiOnce(provider, apiKey, model, messages, docContext, base, settings.localUrl); }
  catch (e) {
    if (!isFailoverError(e)) throw e;
    lastErr = e; tried.push(AI_PROVIDERS[provider].badge + ': ' + ((e as Error).message || 'greška'));
  }
  let from: AiProviderId = provider;
  const candidates = AI_FAILOVER_ORDER.filter(p => p !== provider && !!settings.apiKeys[p]?.trim());
  for (const p of candidates) {
    const m = modelFor(settings, p);
    const ex: AiExtra = { ...base };
    if (ex.imageJpg && !modelSeesImages(p, m)) delete ex.imageJpg;
    try { onFailover?.(from, p, (lastErr as Error)?.message ?? ''); } catch { /* UI callback must not break */ }
    try { return await callAiOnce(p, settings.apiKeys[p]!, m, messages, docContext, ex); }
    catch (e) {
      if (!isFailoverError(e)) throw e;
      lastErr = e; from = p; tried.push(AI_PROVIDERS[p].badge + ': ' + ((e as Error).message || 'greška'));
    }
  }
  if (!candidates.length) throw lastErr;
  throw new Error('Svi sačuvani AI ključevi su odbili zahtjev (' + tried.join('; ') + ').');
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
  if (await copyTextToClipboard(clean)) {
    toast('Tekst je kopiran u clipboard — zalijepi ga u Grok Bot chat ✓', 3500);
  } else {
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
