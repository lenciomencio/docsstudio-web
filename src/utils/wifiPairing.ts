// Wi-Fi link to the Android app. The phone shows a 6-digit pairing code that is valid for 5 minutes and works once.
// The code is exchanged for a random session token; only the token gives access, and it expires as well.

export const PAIR_CODE_TTL_MS = 5 * 60_000;
export interface WifiSession { base: string; token: string; expiresAt: number }
export interface WifiFile { name: string; size: number; modified: number }
export type WifiErrorCode = 'address' | 'code' | 'expired' | 'locked' | 'session' | 'network' | 'size';
export class WifiError extends Error { constructor(public code: WifiErrorCode) { super(code); } }
export const WIFI_MAX_BYTES = 50 * 1024 * 1024;

/** Accepts only addresses inside a home network, so a mistyped address can never send a file to the internet. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some(x => x > 255)) return false;
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}
export function parseWifiAddress(s: string): string | null {
  const m = /^(?:http:\/\/)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})\/?$/.exec(s.trim());
  return m && isPrivateHost(m[1]) && Number(m[2]) <= 65535 ? 'http://' + m[1] + ':' + Number(m[2]) : null;
}
export const sessionValid = (s: WifiSession | null | undefined, now = Date.now()): s is WifiSession => !!s && s.token.length >= 32 && now < s.expiresAt;

type F = typeof fetch;
const go = async (f: F, url: string, init: RequestInit = {}) => {
  // targetAddressSpace lets Chrome ask for the "local network" permission instead of blocking http from an https page
  try { return await f(url, { ...init, targetAddressSpace: 'local', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(60_000) } as RequestInit); } catch { throw new WifiError('network'); }
};
export async function pairWithPhone(address: string, code: string, f: F = fetch, now = Date.now()): Promise<WifiSession> {
  const base = parseWifiAddress(address);
  if (!base) throw new WifiError('address');
  if (!/^\d{6}$/.test(code.trim())) throw new WifiError('code');
  const r = await go(f, base + '/api/pair', { method: 'POST', headers: { 'X-DS-Code': code.trim() } });
  if (r.status === 410) throw new WifiError('expired');
  if (r.status === 429) throw new WifiError('locked');
  if (!r.ok) throw new WifiError('code');
  const j = await r.json().catch(() => null);
  if (typeof j?.token !== 'string' || !(j.expiresInSec > 0)) throw new WifiError('network');
  const s = { base, token: j.token, expiresAt: now + j.expiresInSec * 1000 };
  if (!sessionValid(s, now)) throw new WifiError('network');
  return s;
}
async function call(s: WifiSession, path: string, init: RequestInit, f: F, now: number): Promise<Response> {
  if (!sessionValid(s, now)) throw new WifiError('session');
  const r = await go(f, s.base + path, { ...init, headers: { 'X-DS-Token': s.token } });
  if (r.status === 401 || r.status === 403) throw new WifiError('session');
  if (!r.ok) throw new WifiError('network');
  return r;
}
export const listPhoneFiles = async (s: WifiSession, f: F = fetch, now = Date.now()): Promise<WifiFile[]> => (await call(s, '/api/files', {}, f, now)).json();
export const pullPhoneFile = async (s: WifiSession, name: string, f: F = fetch, now = Date.now()): Promise<Blob> => (await call(s, '/api/download?name=' + encodeURIComponent(name), {}, f, now)).blob();
export async function pushPhoneFile(s: WifiSession, file: { name: string; size: number }, body: BodyInit, f: F = fetch, now = Date.now()): Promise<void> {
  if (file.size <= 0 || file.size > WIFI_MAX_BYTES) throw new WifiError('size');
  await call(s, '/api/upload?name=' + encodeURIComponent(file.name), { method: 'POST', body }, f, now);
}
