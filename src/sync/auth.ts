// Google sign-in for Drive sync. Only GOOGLE_SYNC.ALLOWED_EMAIL may use it: every other account is
// revoked and forgotten right after sign-in.
// Web: Google Identity Services token client (popup; access token ~1 hour, no refresh token, no backend).
//      Installed iPhone app (standalone PWA, where popups are unreliable): the same OAuth implicit flow as a redirect.
// Android: the native app gets the token from Google Play services (AuthorizationClient) over the bridge.
import { bridge } from '../android';
import { kvGet, kvSet } from '../store';
import { SCOPES, webClientId, allowedEmail, isAllowedEmail } from './config';

export const USERINFO = 'https://www.googleapis.com/oauth2/v3/userinfo';
export const REVOKE = 'https://oauth2.googleapis.com/revoke';
const GIS_SRC = 'https://accounts.google.com/gsi/client';

export class NotAllowedError extends Error { constructor(public email: string) { super('not allowed: ' + email); } }
/** Google gave a token, but without the Drive permission (e.g. the Drive checkbox on the consent screen was left unticked). */
export class NoDriveScopeError extends Error { constructor() { super('no drive scope'); } }
export const DRIVE_FILE = 'https://www.googleapis.com/auth/drive.file';
/** scopes: what Google says was granted (space-separated string or list); undefined = unknown. */
interface Tok { token: string; exp: number; email: string; scopes?: string }
interface Raw { token: string; expiresIn: number; scopes?: string }

/** true = drive.file granted, false = granted scopes known and drive.file missing, null = unknown. */
export function hasDriveScope(scopes: string | string[] | undefined | null): boolean | null {
  if (scopes == null) return null;
  const list = (Array.isArray(scopes) ? scopes : String(scopes).split(/\s+/)).map(s => s.trim()).filter(Boolean);
  if (!list.length) return null;
  return list.includes(DRIVE_FILE) || list.includes('https://www.googleapis.com/auth/drive');
}
const normScopes = (s: unknown): string | undefined => Array.isArray(s) ? s.join(' ') : typeof s === 'string' && s.trim() ? s : undefined;

let mem: Tok | null = null;

async function cached(): Promise<Tok | null> {
  if (!mem) mem = (await kvGet<Tok>('gtoken')) ?? null;
  return mem && mem.exp > Date.now() + 60_000 ? mem : null;
}
export async function forgetToken() { mem = null; await kvSet('gtoken', null); }

/** Throws the token away everywhere: this device, Play services (Android) and Google (revoke), so the next sign-in asks for consent again. */
export async function discardToken(token?: string) {
  const tok = token ?? mem?.token ?? (await kvGet<Tok>('gtoken'))?.token;
  await forgetToken();
  if (tok) revoke(tok);
}

/** Drive answered 403 "insufficient authentication scopes": the token has no Drive permission. */
export async function rejectTokenWithoutDrive() { await discardToken(); }

/** Current access token; interactive=false never shows any Google screen. */
export async function getToken(interactive = false): Promise<string | null> {
  const c = await cached();
  if (c && hasDriveScope(c.scopes) !== false) return c.token;
  if (c) await discardToken(c.token); // cached token without the Drive permission
  if (!interactive && !bridge) return null; // browsers need a tap for the Google popup
  const raw = await requestRaw(interactive);
  if (!raw) return null;
  return (await accept(raw)).token;
}

/** The "Sign in with Google" button. Starts the Google screen first (popups must open inside the tap). */
export async function signIn(): Promise<string> {
  const raw = await requestRaw(true);
  if (!raw) throw new Error('cancelled');
  return (await accept(raw)).email;
}

export async function signOut() {
  // revoke on Google too, so signing in again shows the consent screen (with the Drive checkbox) instead of silently reusing the old grant
  await discardToken();
}

/** Checks whose account the token belongs to; anyone but the allowed address is revoked immediately. */
async function accept(raw: Raw): Promise<Tok> {
  const r = await fetch(USERINFO, { headers: { Authorization: 'Bearer ' + raw.token } });
  const info = r.ok ? await r.json() : {};
  const email = String(info.email || '');
  if (!r.ok || !isAllowedEmail(email) || info.email_verified === false) {
    revoke(raw.token);
    await forgetToken();
    throw new NotAllowedError(email || '?');
  }
  if (hasDriveScope(raw.scopes) === false) {
    revoke(raw.token);
    await forgetToken();
    throw new NoDriveScopeError();
  }
  const tok: Tok = { token: raw.token, exp: Date.now() + Math.max(60, raw.expiresIn || 3000) * 1000, email: email.toLowerCase(), scopes: raw.scopes };
  mem = tok;
  await kvSet('gtoken', tok);
  return tok;
}

function revoke(token: string) {
  try { (window as any).google?.accounts?.oauth2?.revoke?.(token, () => { /* */ }); } catch { /* */ }
  try { fetch(REVOKE + '?token=' + encodeURIComponent(token), { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }).catch(() => { /* */ }); } catch { /* */ }
  if (bridge?.googleClearToken) { try { bridge.googleClearToken(token); } catch { /* */ } }
}

function requestRaw(interactive: boolean): Promise<Raw | null> {
  if (bridge) return androidRequest(interactive);
  if (useRedirect()) { redirectToGoogle(); return new Promise(() => { /* the page navigates away */ }); }
  return gisRequest();
}

// ---------- Android (native Google Play services sign-in, token handed over the bridge) ----------
let seq = 0;
const waiting = new Map<string, (r: { token?: string; expiresIn?: number; error?: string; scopes?: string[] | string }) => void>();
function androidRequest(interactive: boolean): Promise<Raw | null> {
  if (!bridge?.googleAuth) return Promise.resolve(null);
  const w = window as any;
  w.__dsGoogleAuth = (id: string, json: string) => { const f = waiting.get(id); waiting.delete(id); try { f?.(JSON.parse(json)); } catch { f?.({ error: 'bad answer' }); } };
  return new Promise((resolve, reject) => {
    const id = 'g' + (++seq);
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error('timeout')); }, interactive ? 300_000 : 30_000);
    waiting.set(id, r => {
      clearTimeout(timer);
      if (r.error === 'no_drive_scope') { reject(new NoDriveScopeError()); return; }
      if (r.token) resolve({ token: r.token, expiresIn: r.expiresIn || 3000, scopes: normScopes(r.scopes) });
      else if (!interactive && (r.error === 'needs_ui' || !r.error)) resolve(null);
      else if (r.error === 'cancelled') resolve(null);
      else reject(new Error(r.error || 'sign-in failed'));
    });
    bridge!.googleAuth!(interactive, id);
  });
}

// ---------- Web: Google Identity Services token client ----------
let gisLoading: Promise<void> | null = null;
export function preloadGis(): Promise<void> {
  if (bridge || useRedirect()) return Promise.resolve();
  if ((window as any).google?.accounts?.oauth2) return Promise.resolve();
  if (!gisLoading) gisLoading = new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = GIS_SRC; s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { gisLoading = null; reject(new Error('Google sign-in could not be loaded (offline?)')); };
    document.head.append(s);
  });
  return gisLoading;
}
async function gisRequest(): Promise<Raw | null> {
  if (!(window as any).google?.accounts?.oauth2) await preloadGis();
  const oauth2 = (window as any).google.accounts.oauth2;
  return new Promise((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: webClientId(),
      scope: SCOPES,
      login_hint: allowedEmail(),
      callback: (r: any) => r?.error ? reject(new Error(r.error_description || r.error)) : resolve({ token: r.access_token, expiresIn: Number(r.expires_in) || 3599, scopes: normScopes(r.scope) }),
      error_callback: (e: any) => e?.type === 'popup_closed' ? resolve(null) : reject(new Error(e?.message || e?.type || 'popup')),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

// ---------- Installed iPhone app: redirect flow ----------
export function useRedirect(): boolean {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = (navigator as any).standalone === true || matchMedia('(display-mode: standalone)').matches;
  return !bridge && ios && standalone;
}
/** Exact redirect URI to register in Google Cloud Console (the app's start page). */
export const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');
function redirectToGoogle() {
  const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
  sessionStorage.setItem('dsOAuthState', state);
  localStorage.setItem('dsOAuthState', state);
  const p = new URLSearchParams({ client_id: webClientId(), redirect_uri: redirectUri(), response_type: 'token', scope: SCOPES, login_hint: allowedEmail(), include_granted_scopes: 'true', state });
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + p);
}
/** Called once at start-up: finishes a redirect sign-in. Returns the email, null if there was none. Throws NotAllowedError. */
export async function consumeRedirect(): Promise<string | null> {
  if (bridge || !/[#&]access_token=|[#&]error=/.test(location.hash)) return null;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  const expected = sessionStorage.getItem('dsOAuthState') || localStorage.getItem('dsOAuthState');
  sessionStorage.removeItem('dsOAuthState'); localStorage.removeItem('dsOAuthState');
  if (!expected || p.get('state') !== expected) return null;
  const token = p.get('access_token');
  if (!token) throw new Error(p.get('error') || 'sign-in failed');
  return (await accept({ token, expiresIn: Number(p.get('expires_in')) || 3599, scopes: normScopes(p.get('scope')) })).email;
}
