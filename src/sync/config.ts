// Google Drive sync: the ONLY place to configure Google sign-in for the web / iPhone / laptop app.
// Until a real client ID is pasted here, sync stays hidden and nothing changes in the app.
//
// WEB_CLIENT_ID: Google Cloud Console -> APIs & Services -> Credentials -> OAuth client ID of type
//   "Web application" (looks like 123456789012-abc123.apps.googleusercontent.com).
// The Android app does not use this ID: Google recognises it by package name + signing-key SHA-1.
// Android is switched on in pixelpad/app/src/main/res/values/google_sync.xml (google_sync_enabled).
import { bridge } from '../android';

export const GOOGLE_SYNC = {
  WEB_CLIENT_ID: '924183146730-fhurmb16v229mtkeink0f2nuqvc1b8q8.apps.googleusercontent.com',
  /** Nobody else can use sync: any other Google account is signed out right after sign-in. */
  ALLOWED_EMAIL: 'darioperic@gmail.com',
};

export const SCOPES = 'https://www.googleapis.com/auth/drive.file openid email';
export const FOLDER_NAME = 'DocsStudio';

/** Web client ID (end-to-end tests may inject one through window.__DS_GOOGLE_CONFIG__.WEB_CLIENT_ID). */
export function webClientId(): string {
  const o = typeof window !== 'undefined' ? (window as any).__DS_GOOGLE_CONFIG__ : undefined;
  const id = String(o?.WEB_CLIENT_ID ?? GOOGLE_SYNC.WEB_CLIENT_ID).trim();
  return /^PASTE_/.test(id) || !/\.apps\.googleusercontent\.com$/.test(id) ? '' : id;
}

export const allowedEmail = () => GOOGLE_SYNC.ALLOWED_EMAIL.toLowerCase();
export const isAllowedEmail = (email: string | undefined | null) => !!email && email.trim().toLowerCase() === allowedEmail();

/** Is sync available on this device? Android: the app says so; web: a client ID is configured. */
export function syncConfigured(): boolean {
  if (bridge) { try { return !!bridge.googleAuthAvailable?.(); } catch { return false; } }
  return !!webClientId();
}
