// Real AES-GCM 256-bit encryption backed by PBKDF2-SHA256 (Web Crypto API).
// Used for PIN Vault, Instant Forms sensitive profile fields, and encrypted .dsbackup archives.

export interface EncryptedBlob {
  v: 1;
  alg: 'AES-GCM';
  kdf: 'PBKDF2-SHA256';
  iter: number;
  salt: string; // base64 (16 bytes)
  iv: string;   // base64 (12 bytes)
  ct: string;   // base64 ciphertext + tag
}

const DEFAULT_ITERATIONS = 120_000;

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]);
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function isEncryptedBlob(val: unknown): val is EncryptedBlob {
  if (!val || typeof val !== 'object') return false;
  const o = val as Record<string, unknown>;
  return o.v === 1 && o.alg === 'AES-GCM' && typeof o.salt === 'string' && typeof o.iv === 'string' && typeof o.ct === 'string';
}

export async function deriveAesKey(secret: string, salt: Uint8Array, iterations = DEFAULT_ITERATIONS): Promise<CryptoKey> {
  const enc = new TextEncoder().encode(secret);
  const baseKey = await crypto.subtle.importKey('raw', enc, 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptBytes(plain: Uint8Array, secret: string, iterations = DEFAULT_ITERATIONS): Promise<EncryptedBlob> {
  if (!secret) throw new Error('Šifra ili PIN je obavezan.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(secret, salt, iterations);
  const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as unknown as BufferSource }, key, plain as unknown as BufferSource);
  return {
    v: 1,
    alg: 'AES-GCM',
    kdf: 'PBKDF2-SHA256',
    iter: iterations,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ct: toBase64(new Uint8Array(ctBuf)),
  };
}

export async function decryptBytes(blob: EncryptedBlob, secret: string): Promise<Uint8Array> {
  if (!isEncryptedBlob(blob)) throw new Error('Neispravan šifrovani format.');
  const salt = fromBase64(blob.salt);
  const iv = fromBase64(blob.iv);
  const ct = fromBase64(blob.ct);
  const key = await deriveAesKey(secret, salt, blob.iter || DEFAULT_ITERATIONS);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as unknown as BufferSource }, key, ct as unknown as BufferSource);
    return new Uint8Array(pt);
  } catch {
    throw new Error('Pogrešan PIN ili šifra — dešifrovanje nije uspjelo.');
  }
}

export async function encryptJson(data: unknown, secret: string, iterations = DEFAULT_ITERATIONS): Promise<EncryptedBlob> {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  return encryptBytes(bytes, secret, iterations);
}

export async function decryptJson<T = unknown>(blob: EncryptedBlob, secret: string): Promise<T> {
  const bytes = await decryptBytes(blob, secret);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}
