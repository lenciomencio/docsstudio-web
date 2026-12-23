// Bridge to the native DocsStudio Android app, which hosts the Excel and PowerPoint editors
// in an offline WebView. window.DocsAndroid only exists inside that app.
export interface AndroidBridge {
  getLang(): string;
  /** JSON: { mode: 'new', type: 'xlsx'|'pptx' } | { mode: 'open', name: string, ext: string, streamUrl?: string, size?: number } | { mode: 'resume', id: string } */
  getLaunch(): string;
  /** base64 of the file to import when launch.mode === 'open' */
  readLaunchFile(): string;
  /** action: 'share' | 'downloads' */
  saveFile(name: string, mime: string, base64: string, action: string): void;
  onSaved(id: string, name: string, type: string): void;
  /** JSON array of document ids deleted from the native home screen */
  pendingDeletes(): string;
  close(): void;
  /** Open an external URL in the system browser */
  openUrl?(url: string): void;
  /** v4.3+: copy / share plain text natively */
  copyText?(text: string): void;
  shareText?(text: string): void;
  /** v4.5+: read aloud with Android TextToSpeech; parts = JSON array of strings; calls window.__dsTtsDone(id) when finished */
  speak?(parts: string, lang: string, id: string): void;
  /** v5.4+: read aloud with speech rate (0.75..1.5) across all 21+ languages */
  speakWithRate?(parts: string, lang: string, id: string, rate: number): void;
  stopSpeaking?(): void;
  /** v4.6+: Google Drive sync. true once the Android OAuth client is set up (res/values/google_sync.xml). */
  googleAuthAvailable?(): boolean;
  /** Native Google sign-in (Play services, drive.file); answers window.__dsGoogleAuth(id, '{"token","expiresIn"}' | '{"error"}'). */
  googleAuth?(interactive: boolean, id: string): void;
  /** Forget a token in Play services (sign-out / rejected account). */
  googleClearToken?(token: string): void;
  /** v5.4+: Opt-in local Wi-Fi transfer server (PIN-protected, LAN-only) */
  startWifiTransfer?(): string;
  stopWifiTransfer?(): void;
  getWifiTransferStatus?(): string;
  /** v7.0+: Android FLAG_SECURE screenshot/recents protection for PIN Vault & Digital Wallet */
  setSecureScreen?(enabled: boolean): void;
  /** v7.0+: Native Android PrintManager printing from the WebView */
  printCurrentPage?(jobName: string): void;
  /** v7.2.6+: Local 127.0.0.1 HTTP proxy for CORS-blocked AI providers (fallback when a direct request fails) */
  getAiProxyUrl?(): string;
  /** v7.2.8+: native HTTPS POST for CORS-blocked AI providers. Returns JSON {"status","contentType","body"} or {"error"}. */
  aiFetch?(targetUrl: string, headersJson: string, body: string): string;
}

export const bridge: AndroidBridge | undefined = typeof window !== 'undefined' ? (window as any).DocsAndroid : undefined;
export const isAndroid = !!bridge;

/** Dynamic lookup so tests or late-injected bridges are also picked up. */
export function getAndroidBridge(): AndroidBridge | undefined {
  return bridge ?? (typeof window !== 'undefined' ? (window as any).DocsAndroid : undefined);
}

/** Returns the native Android 127.0.0.1 AI proxy URL when running inside DocsStudio APK, or null in browsers. */
export function getAndroidAiProxyUrl(): string | null {
  try {
    const url = getAndroidBridge()?.getAiProxyUrl?.()?.trim() || '';
    return /^http:\/\/127\.0\.0\.1:\d+\/ai-proxy$/.test(url) ? url : null;
  } catch {
    return null;
  }
}

let secureScreenRefs = 0;

/** Reference-counted wrapper around Android FLAG_SECURE so nested Vault/Wallet modals never clear early. */
export function setSecureScreen(enabled: boolean): void {
  if (enabled) {
    secureScreenRefs++;
    if (secureScreenRefs === 1) {
      try { bridge?.setSecureScreen?.(true); } catch { /* ignore */ }
    }
  } else {
    secureScreenRefs = Math.max(0, secureScreenRefs - 1);
    if (secureScreenRefs === 0) {
      try { bridge?.setSecureScreen?.(false); } catch { /* ignore */ }
    }
  }
}

/** Triggers native Android PrintManager when inside the Android app, or window.print() on Web. */
export function printDocument(jobName = 'DocsStudio'): void {
  const br = getAndroidBridge();
  if (br?.printCurrentPage) {
    try { br.printCurrentPage(jobName); return; } catch { /* fallback below */ }
  }
  if (typeof window !== 'undefined' && typeof window.print === 'function') {
    window.print();
  }
}

/** Copies plain text reliably on Android WebView (via native bridge) and Web browsers. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  const br = getAndroidBridge();
  if (br?.copyText) {
    try { br.copyText(text); return true; } catch { /* fall through */ }
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  }
  if (typeof document !== 'undefined') {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (ok) return true;
    } catch { /* ignore */ }
  }
  return false;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH) as unknown as number[]);
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export type AndroidAiFetch = (targetUrl: string, headersJson: string, body: string) => string;

/** Returns the native Android HTTPS AI call (7.2.8+) when running inside the DocsStudio APK, or null. */
export function getAndroidAiFetch(): AndroidAiFetch | null {
  try {
    const b = getAndroidBridge();
    return b && typeof b.aiFetch === 'function' ? (u, h, body) => b.aiFetch!(u, h, body) : null;
  } catch {
    return null;
  }
}
