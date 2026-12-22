import { h, modal, toast } from '../ui';
import { encryptJson, decryptJson, encryptBytes, decryptBytes, EncryptedBlob, isEncryptedBlob } from '../utils/crypto';
import { migratePlaintextFormsProfile, unlockEncryptedFormsProfile, lockEncryptedFormsProfile, decryptFormsProfileToPlaintext } from './forms';
import { setSecureScreen, printDocument, copyTextToClipboard } from '../android';
import { t7 } from '../i18n7';

export const DOC_TAGS = ['Faktura', 'Ugovor', 'Porez', 'Zdravlje', 'Lično', 'Posao'] as const;
export type DocTag = typeof DOC_TAGS[number];

export const TAGS_STORAGE_KEY = 'ds_doc_tags_v1';
export const VAULT_STORAGE_KEY = 'ds_pin_vault_v1';
export const VAULT_NOTES_KEY = 'ds_pin_vault_notes_enc_v2';
export const VAULT_AUTOLOCK_KEY = 'ds_vault_autolock_min_v1';

// ---------- Smart Scan Filename & Category Heuristics ----------
export interface SmartScanSuggestion {
  filename: string;
  tag: DocTag;
  date: string;
  vendor?: string;
  amount?: string;
}

const VENDOR_HINTS = [
  'Telekom', 'Vodafone', 'O2', 'DKB', 'Allianz', 'Barkibu', 'REWE', 'Lidl', 'Aldi',
  'Amazon', 'Finanzamt', 'AOK', 'TK', 'EnBW', 'Naturstrom', 'Montana', 'DHL', 'DB', 'VHS',
];

export function suggestScanMeta(text: string, now = new Date()): SmartScanSuggestion {
  const clean = (text || '').trim();
  const lower = clean.toLowerCase();

  let date = now.toISOString().slice(0, 10);
  const isoMatch = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(clean);
  const euMatch = /\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/.exec(clean);
  if (isoMatch) {
    date = isoMatch[0];
  } else if (euMatch) {
    date = euMatch[3] + '-' + euMatch[2].padStart(2, '0') + '-' + euMatch[1].padStart(2, '0');
  }

  let tag: DocTag = 'Lično';
  if (/(rechnung|faktura|račun|racun|invoice|gesamtbetrag|zu zahlen|iban|ust|pdv)/.test(lower)) tag = 'Faktura';
  else if (/(vertrag|ugovor|kündigung|agreement|član 1|clan 1|unterschrift)/.test(lower)) tag = 'Ugovor';
  else if (/(finanzamt|steuer|porez|lohnsteuer|bescheid|tax)/.test(lower)) tag = 'Porez';
  else if (/(arzt|klinik|apotheke|rezept|bolnica|zdravlje|kranken|befund)/.test(lower)) tag = 'Zdravlje';
  else if (/(gehalt|lohnabrechnung|arbeitgeber|posao|firma|gmbh)/.test(lower)) tag = 'Posao';

  const vendor = VENDOR_HINTS.find(v => new RegExp('\\b' + v + '\\b', 'i').test(clean));
  const amtMatch = /(?:€|EUR)\s*([0-9]{1,6}[.,][0-9]{2})|([0-9]{1,6}[.,][0-9]{2})\s*(?:€|EUR)/i.exec(clean);
  const amount = amtMatch ? (amtMatch[1] || amtMatch[2]).replace(',', '.') : undefined;

  const parts = [date, tag];
  if (vendor) parts.push(vendor);
  if (amount) parts.push(amount);
  return { filename: parts.join('_') + '.pdf', tag, date, vendor, amount };
}

// ---------- Local Document Tags ----------
export function loadDocTags(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): Record<string, DocTag> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(TAGS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

export function saveDocTags(tags: Record<string, DocTag>, storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  if (!storage) return;
  storage.setItem(TAGS_STORAGE_KEY, JSON.stringify(tags));
}

export function setDocTag(docId: string, tag: DocTag | null, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  if (!storage) return;
  const all = loadDocTags(storage);
  if (tag) all[docId] = tag; else delete all[docId];
  storage.setItem(TAGS_STORAGE_KEY, JSON.stringify(all));
}

// ---------- Local AES-256-GCM + PBKDF2 PIN Vault 2.0 ("🔒 Sef") ----------
export type VaultAutoLockMinutes = 0 | 1 | 5 | 15;

export interface VaultData {
  salt: string;
  hash: string;
  lockedIds: string[];
  encryption?: 'AES-GCM-256';
  encCheck?: EncryptedBlob;
  /** v7.0: PIN wrapped with the 24-char Recovery Key using PBKDF2-SHA256 + AES-256-GCM */
  recoveryWrappedPin?: EncryptedBlob;
  /** v7.0: Inactivity auto-lock minutes (default 5; 0 = Off) */
  autoLockMinutes?: VaultAutoLockMinutes;
}

export interface VaultSetupResult extends VaultData {
  /** Human-readable 24-char Recovery Key (XXXX-XXXX-XXXX-XXXX-XXXX-XXXX) — shown once to user, never stored plaintext! */
  recoveryKey: string;
}

export interface VaultNote {
  id: string;
  title: string;
  body: string;
  updated: number;
}

let vaultUnlockedSession = false;
let activeSessionPin: string | null = null;
let lastVaultActivityMs = Date.now();
/** Unlocked family members of this session: member id -> that member's own data key. */
const familySessions = new Map<string, Uint8Array>();
const autoLockListeners = new Set<() => void>();

export function isVaultSessionUnlocked(): boolean { return vaultUnlockedSession; }
export function getActiveVaultPin(): string | null { return activeSessionPin; }
export function onVaultAutoLocked(cb: () => void): () => void {
  autoLockListeners.add(cb);
  return () => autoLockListeners.delete(cb);
}

export function lockVaultSession(): void {
  vaultUnlockedSession = false;
  activeSessionPin = null;
  lockEncryptedFormsProfile();
  lockAllFamilyMembers();
}

export function getVaultAutoLockMinutes(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): VaultAutoLockMinutes {
  const v = loadVault(storage);
  const raw = v?.autoLockMinutes ?? Number(storage?.getItem(VAULT_AUTOLOCK_KEY) ?? 5);
  if (raw === 0 || raw === 1 || raw === 5 || raw === 15) return raw;
  return 5;
}

export function setVaultAutoLockMinutes(
  mins: VaultAutoLockMinutes,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  storage?.setItem(VAULT_AUTOLOCK_KEY, String(mins));
  const v = loadVault(storage);
  if (v) {
    v.autoLockMinutes = mins;
    saveVault(v, storage);
  }
  touchVaultActivity();
}

export function touchVaultActivity(now = Date.now()): void {
  lastVaultActivityMs = now;
}

/** Checks inactivity against configured auto-lock minutes; returns true if session was auto-locked. */
export function checkVaultAutoLock(
  now = Date.now(),
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): boolean {
  if (!vaultUnlockedSession && !familySessions.size) return false;
  const mins = getVaultAutoLockMinutes(storage);
  if (mins <= 0) return false;
  if (now - lastVaultActivityMs >= mins * 60_000) {
    lockVaultSession();
    for (const cb of autoLockListeners) {
      try { cb(); } catch { /* ignore */ }
    }
    return true;
  }
  return false;
}

if (typeof window !== 'undefined') {
  const bump = () => { if (vaultUnlockedSession || familySessions.size) touchVaultActivity(); };
  window.addEventListener('pointerdown', bump, { passive: true });
  window.addEventListener('keydown', bump, { passive: true });
  setInterval(() => { checkVaultAutoLock(); }, 15_000);
}

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Generates a 24-character human-readable Recovery Key formatted as XXXX-XXXX-XXXX-XXXX-XXXX-XXXX. */
export function generateRecoveryKey(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 24; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let raw = '';
  for (let i = 0; i < 24; i++) raw += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  return raw.match(/.{1,4}/g)!.join('-');
}

export function normalizeRecoveryKey(key: string): string {
  return (key || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function loadVault(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): VaultData | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(VAULT_STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (typeof v?.salt === 'string' && typeof v?.hash === 'string' && Array.isArray(v?.lockedIds)) return v;
    return null;
  } catch { return null; }
}

function saveVault(v: VaultData | null, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  if (!storage) return;
  if (!v) storage.removeItem(VAULT_STORAGE_KEY);
  else storage.setItem(VAULT_STORAGE_KEY, JSON.stringify(v));
}

/** Hashes a 4-6 digit PIN with a random salt using Web Crypto SHA-256. */
export async function hashPin(pin: string, salt: string): Promise<string> {
  const bytes = new TextEncoder().encode(salt + ':' + pin);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h1 ^= bytes[i]; h1 = Math.imul(h1, 0x01000193); }
  return 'fb_' + (h1 >>> 0).toString(16).padStart(8, '0');
}

export async function setupVaultPin(
  pin: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Promise<VaultSetupResult> {
  if (!/^\d{4,6}$/.test(pin)) throw new Error('PIN must be 4 to 6 digits.');
  const existing = loadVault(storage);
  const salt = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const hash = await hashPin(pin, salt);
  const recoveryKey = generateRecoveryKey();
  const normKey = normalizeRecoveryKey(recoveryKey);
  let encCheck: EncryptedBlob | undefined;
  let recoveryWrappedPin: EncryptedBlob | undefined;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    encCheck = await encryptJson({ ok: 'docsstudio-vault-v2' }, pin);
    recoveryWrappedPin = await encryptJson({ pin, v: 7 }, normKey);
  }
  const autoLockMinutes = existing?.autoLockMinutes ?? getVaultAutoLockMinutes(storage);
  const next: VaultData = {
    salt,
    hash,
    lockedIds: existing?.lockedIds ?? [],
    encryption: 'AES-GCM-256',
    encCheck,
    recoveryWrappedPin,
    autoLockMinutes,
  };
  saveVault(next, storage);
  vaultUnlockedSession = true;
  activeSessionPin = pin;
  touchVaultActivity();
  if (storage) {
    await migratePlaintextFormsProfile(pin, storage).catch(() => undefined);
  }
  return { ...next, recoveryKey };
}

/** Recovers a PIN Vault using the 24-char Recovery Key, re-encrypts vault notes/profile under newPin, and issues a fresh Recovery Key. */
export async function recoverVaultWithKey(
  recoveryKey: string,
  newPin: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Promise<{ newRecoveryKey: string; vault: VaultData }> {
  if (!/^\d{4,6}$/.test(newPin)) throw new Error('PIN must be 4 to 6 digits.');
  const v = loadVault(storage);
  if (!v?.recoveryWrappedPin || !isEncryptedBlob(v.recoveryWrappedPin)) {
    throw new Error(t7('vaultRecoverBadKey'));
  }
  const norm = normalizeRecoveryKey(recoveryKey);
  if (norm.length < 16) throw new Error(t7('vaultRecoverBadKey'));

  let oldPin: string;
  try {
    const unwrapped = await decryptJson<{ pin?: string; v?: number }>(v.recoveryWrappedPin, norm);
    if (!unwrapped?.pin) throw new Error('missing pin');
    oldPin = unwrapped.pin;
  } catch {
    throw new Error(t7('vaultRecoverBadKey'));
  }

  // Re-encrypt existing notes & forms profile from oldPin -> newPin
  const oldNotes = await loadVaultNotes(oldPin, storage);
  if (storage) {
    await decryptFormsProfileToPlaintext(oldPin, storage).catch(() => undefined);
  }

  const setup = await setupVaultPin(newPin, storage);
  if (oldNotes.length && storage) {
    await saveVaultNotes(oldNotes, newPin, storage);
  }
  if (storage) {
    await migratePlaintextFormsProfile(newPin, storage).catch(() => undefined);
    await unlockEncryptedFormsProfile(newPin, storage).catch(() => undefined);
  }
  return { newRecoveryKey: setup.recoveryKey, vault: setup };
}

export async function verifyVaultPin(
  pin: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Promise<boolean> {
  const v = loadVault(storage);
  if (!v) return true;
  const h = await hashPin(pin, v.salt);
  if (h !== v.hash) return false;
  if (v.encCheck && isEncryptedBlob(v.encCheck) && typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      const check = await decryptJson<{ ok?: string }>(v.encCheck, pin);
      if (check?.ok !== 'docsstudio-vault-v2') return false;
    } catch {
      return false;
    }
  }
  vaultUnlockedSession = true;
  activeSessionPin = pin;
  touchVaultActivity();
  if (storage) {
    await migratePlaintextFormsProfile(pin, storage).catch(() => undefined);
    await unlockEncryptedFormsProfile(pin, storage).catch(() => undefined);
  }
  return true;
}

export function disableVaultPin(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  const prevPin = activeSessionPin;
  saveVault(null, storage);
  vaultUnlockedSession = false;
  activeSessionPin = null;
  if (storage && prevPin) {
    void decryptFormsProfileToPlaintext(prevPin, storage).catch(() => undefined);
  }
}

export function isDocLocked(docId: string, storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): boolean {
  const v = loadVault(storage);
  return !!v && v.lockedIds.includes(docId);
}

export function toggleDocLock(docId: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): boolean {
  const v = loadVault(storage);
  if (!v) return false;
  const idx = v.lockedIds.indexOf(docId);
  if (idx >= 0) { v.lockedIds.splice(idx, 1); saveVault(v, storage); return false; }
  v.lockedIds.push(docId);
  saveVault(v, storage);
  return true;
}

// ---------- AES-GCM Encrypted Vault Notes ----------
export async function loadVaultNotes(
  pin = activeSessionPin,
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Promise<VaultNote[]> {
  if (!storage || !pin) return [];
  try {
    const raw = storage.getItem(VAULT_NOTES_KEY);
    if (!raw) return [];
    const blob = JSON.parse(raw);
    if (!isEncryptedBlob(blob)) return [];
    const notes = await decryptJson<VaultNote[]>(blob, pin);
    return Array.isArray(notes) ? notes : [];
  } catch { return []; }
}

export async function saveVaultNotes(
  notes: VaultNote[],
  pin = activeSessionPin,
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Promise<void> {
  if (!storage || !pin) throw new Error('Unlock Vault first.');
  const blob = await encryptJson(notes, pin);
  storage.setItem(VAULT_NOTES_KEY, JSON.stringify(blob));
}

// ---------- Family Vault (v7.1) ----------
// The existing vault above stays the owner's vault and is not changed. Every other family member gets an
// own storage entry with an own random 256-bit data key. That key is wrapped twice, each time with a fresh
// random salt: once by the member's PIN and once by the member's own Recovery Key. No member's PIN or
// Recovery Key opens anything that belongs to somebody else, and there is no master key.
export const FAMILY_INDEX_KEY = 'ds_family_index_v1';
export const FAMILY_PREFIX = 'ds_family_vault_v1:';
export const FAMILY_ROLES = ['partner', 'child', 'parent', 'other'] as const;
export type FamilyRole = typeof FAMILY_ROLES[number];
export interface FamilyMember { id: string; name: string; role: FamilyRole; createdAt: number }
interface FamilyRecord { v: 1; pinWrap: EncryptedBlob; recoveryWrap: EncryptedBlob; data: EncryptedBlob }
type FullStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const defStore = (): FullStore | undefined => (typeof localStorage !== 'undefined' ? localStorage : undefined);
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const pinOk = (pin: string) => /^\d{4,6}$/.test(pin);

export function listFamily(st: Pick<Storage, 'getItem'> | undefined = defStore()): FamilyMember[] {
  try { const a = JSON.parse(st?.getItem(FAMILY_INDEX_KEY) ?? '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
}
function readFamily(id: string, st: Pick<Storage, 'getItem'> | undefined): FamilyRecord | null {
  try {
    const r = JSON.parse(st?.getItem(FAMILY_PREFIX + id) ?? 'null');
    return r?.v === 1 && isEncryptedBlob(r.pinWrap) && isEncryptedBlob(r.recoveryWrap) && isEncryptedBlob(r.data) ? r : null;
  } catch { return null; }
}
const writeFamily = (id: string, r: FamilyRecord, st: FullStore) => st.setItem(FAMILY_PREFIX + id, JSON.stringify(r));

export async function addFamilyMember(input: { name: string; role: FamilyRole; pin: string }, st: FullStore | undefined = defStore()): Promise<{ member: FamilyMember; recoveryKey: string }> {
  if (!st) throw new Error('storage');
  if (!pinOk(input.pin)) throw new Error('pin');
  if (!input.name.trim()) throw new Error('name');
  const member: FamilyMember = { id: 'f' + Array.from(crypto.getRandomValues(new Uint8Array(8))).map(x => x.toString(16).padStart(2, '0')).join(''), name: input.name.trim(), role: input.role, createdAt: Date.now() };
  const dek = crypto.getRandomValues(new Uint8Array(32));
  const recoveryKey = generateRecoveryKey();
  writeFamily(member.id, { v: 1, pinWrap: await encryptBytes(dek, input.pin), recoveryWrap: await encryptBytes(dek, normalizeRecoveryKey(recoveryKey)), data: await encryptJson([], b64(dek)) }, st);
  st.setItem(FAMILY_INDEX_KEY, JSON.stringify([...listFamily(st), member]));
  familySessions.set(member.id, dek);
  touchVaultActivity();
  return { member, recoveryKey };
}
/** Opens one member's vault with that member's PIN. False for any other PIN. */
export async function unlockFamilyMember(id: string, pin: string, st: FullStore | undefined = defStore()): Promise<boolean> {
  const r = readFamily(id, st);
  if (!r || !pinOk(pin)) return false;
  try { familySessions.set(id, await decryptBytes(r.pinWrap, pin)); touchVaultActivity(); return true; } catch { return false; }
}
export const isFamilyUnlocked = (id: string) => familySessions.has(id);
export function lockFamilyMember(id: string): void { familySessions.get(id)?.fill(0); familySessions.delete(id); }
export function lockAllFamilyMembers(): void { for (const id of [...familySessions.keys()]) lockFamilyMember(id); }

export async function loadFamilyItems(id: string, st: Pick<Storage, 'getItem'> | undefined = defStore()): Promise<VaultNote[]> {
  const dek = familySessions.get(id), r = readFamily(id, st);
  if (!dek || !r) throw new Error('locked');
  return decryptJson<VaultNote[]>(r.data, b64(dek));
}
export async function saveFamilyItems(id: string, items: VaultNote[], st: FullStore | undefined = defStore()): Promise<void> {
  const dek = familySessions.get(id), r = readFamily(id, st);
  if (!dek || !r || !st) throw new Error('locked');
  writeFamily(id, { ...r, data: await encryptJson(items, b64(dek)) }, st);
}
/** Sets a new PIN with the member's own Recovery Key. The items stay as they are; the used Recovery Key is replaced. */
export async function recoverFamilyMember(id: string, recoveryKey: string, newPin: string, st: FullStore | undefined = defStore()): Promise<{ newRecoveryKey: string }> {
  const r = readFamily(id, st);
  if (!r || !st) throw new Error('missing');
  if (!pinOk(newPin)) throw new Error('pin');
  let dek: Uint8Array;
  try { dek = await decryptBytes(r.recoveryWrap, normalizeRecoveryKey(recoveryKey)); } catch { throw new Error('recovery'); }
  const newRecoveryKey = generateRecoveryKey();
  writeFamily(id, { ...r, pinWrap: await encryptBytes(dek, newPin), recoveryWrap: await encryptBytes(dek, normalizeRecoveryKey(newRecoveryKey)) }, st);
  familySessions.set(id, dek);
  touchVaultActivity();
  return { newRecoveryKey };
}
/** Only an unlocked member can be removed, so nobody can erase another person's vault without the PIN. */
export function removeFamilyMember(id: string, st: FullStore | undefined = defStore()): boolean {
  if (!st || !familySessions.has(id)) return false;
  lockFamilyMember(id);
  st.removeItem(FAMILY_PREFIX + id);
  st.setItem(FAMILY_INDEX_KEY, JSON.stringify(listFamily(st).filter(m => m.id !== id)));
  return true;
}

// ---------- Shared emergency folder (Digitaler Notfallordner) ----------
// Deliberately readable without a PIN, and therefore separate from all vaults: it holds only what the user types
// here plus links to documents. A document locked in the vault is never listed while the vault is locked.
export const EMERGENCY_KEY = 'ds_emergency_folder_v1';
export interface EmergencyFolder { contacts: { id: string; name: string; phone: string }[]; policies: { id: string; name: string; number: string }[]; docs: { id: string; name: string }[]; notes: string }
export function loadEmergency(st: Pick<Storage, 'getItem'> | undefined = defStore()): EmergencyFolder {
  let e: Partial<EmergencyFolder> = {};
  try { e = JSON.parse(st?.getItem(EMERGENCY_KEY) ?? '{}') ?? {}; } catch { /* empty */ }
  return { contacts: e.contacts ?? [], policies: e.policies ?? [], docs: e.docs ?? [], notes: e.notes ?? '' };
}
export const saveEmergency = (e: EmergencyFolder, st: FullStore | undefined = defStore()) => st?.setItem(EMERGENCY_KEY, JSON.stringify(e));
export function visibleEmergencyDocs(e: EmergencyFolder, st: Pick<Storage, 'getItem'> | undefined = defStore()): { docs: EmergencyFolder['docs']; hidden: number } {
  const docs = e.docs.filter(d => vaultUnlockedSession || !isDocLocked(d.id, st));
  return { docs, hidden: e.docs.length - docs.length };
}

export function showRecoveryKeyModal(recoveryKey: string, onDone: () => void, keepSecure = false) {
  setSecureScreen(true);
  const codeEl = h('code', {
    'data-testid': 'vault-recovery-key',
    style: {
      display: 'block',
      padding: '12px',
      fontSize: '15px',
      fontWeight: '700',
      letterSpacing: '0.08em',
      textAlign: 'center',
      background: 'rgba(0,0,0,0.28)',
      borderRadius: '8px',
      wordBreak: 'break-all',
    },
  }, recoveryKey);

  const m = modal(t7('vaultRecoveryTitle'), h('div', { class: 'stack', 'data-testid': 'vault-recovery-modal' },
    h('p', { class: 'v6-alert warn', style: { margin: '0' } }, t7('vaultRecoveryWarn')),
    codeEl,
    h('div', { class: 'row wrap end' },
      h('button', {
        class: 'btn',
        'data-testid': 'vault-copy-recovery',
        onclick: async () => {
          if (await copyTextToClipboard(recoveryKey)) toast(t7('copied'));
          else toast(recoveryKey, 4000);
        },
      }, t7('vaultRecoveryCopy')),
      h('button', {
        class: 'btn',
        'data-testid': 'vault-print-recovery',
        onclick: () => printDocument('DocsStudio-Recovery-Key'),
      }, t7('vaultRecoveryPrint')),
      h('button', { class: 'btn primary', 'data-testid': 'vault-recovery-done', onclick: () => { m.close(); onDone(); } }, t7('close')),
    ),
  ), { onClose: () => { if (!keepSecure) setSecureScreen(false); } });
}

function openRecoverWithKeyModal(onChanged: () => void) {
  setSecureScreen(true);
  const keyIn = h('input', {
    class: 'input',
    type: 'text',
    placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX',
    'data-testid': 'vault-recover-key-input',
  }) as HTMLInputElement;
  const newPinIn = h('input', {
    class: 'input',
    type: 'password',
    inputmode: 'numeric',
    maxlength: '6',
    placeholder: '4–6',
    'data-testid': 'vault-recover-newpin-input',
  }) as HTMLInputElement;
  const status = h('p', { class: 'muted', style: { margin: '0' } });

  const m = modal(t7('vaultRecoverTitle'), h('div', { class: 'stack', 'data-testid': 'vault-recover-modal' },
    h('label', { class: 'field' }, h('span', {}, t7('vaultRecoverKeyLabel')), keyIn),
    h('label', { class: 'field' }, h('span', {}, t7('vaultRecoverNewPin')), newPinIn),
    status,
    h('div', { class: 'row end' },
      h('button', { class: 'btn', onclick: () => m.close() }, t7('cancel')),
      h('button', {
        class: 'btn primary',
        'data-testid': 'vault-recover-submit',
        onclick: async () => {
          try {
            const res = await recoverVaultWithKey(keyIn.value.trim(), newPinIn.value.trim());
            m.close();
            showRecoveryKeyModal(res.newRecoveryKey, onChanged);
          } catch (e) {
            status.textContent = (e as Error).message;
            status.className = 'error';
          }
        },
      }, t7('vaultRecoverBtn')),
    ),
  ), { onClose: () => setSecureScreen(false) });
  setTimeout(() => keyIn.focus(), 50);
}

/** Opens the Local AES-GCM PIN Vault 2.0 setup / unlock / lock / recovery / encrypted notes modal. */
export function openVaultModal(onChanged: () => void) {
  setSecureScreen(true);
  const v = loadVault();
  const pinInput = h('input', {
    class: 'input',
    type: 'password',
    inputmode: 'numeric',
    maxlength: '6',
    placeholder: '4–6',
    'data-testid': 'vault-pin-input',
  }) as HTMLInputElement;
  const status = h('p', { class: 'muted', style: { margin: '0' } });

  if (!v) {
    const m = modal(t7('vaultSetupTitle'), h('div', { class: 'stack', 'data-testid': 'vault-setup-modal' },
      h('p', { class: 'ai-privacy' }, t7('vaultSecureNote')),
      h('label', { class: 'field' }, h('span', {}, t7('vaultNewPin')), pinInput),
      status,
      h('div', { class: 'row end' },
        h('button', { class: 'btn', onclick: () => m.close() }, t7('cancel')),
        h('button', { class: 'btn primary', 'data-testid': 'vault-save-pin', onclick: async () => {
          try {
            const res = await setupVaultPin(pinInput.value.trim());
            m.close();
            showRecoveryKeyModal(res.recoveryKey, onChanged);
          } catch (e) { status.textContent = (e as Error).message; status.className = 'error'; }
        } }, t7('vaultActivate')),
      ),
    ), { onClose: () => setSecureScreen(false) });
    setTimeout(() => pinInput.focus(), 50);
    return;
  }

  if (vaultUnlockedSession) {
    touchVaultActivity();
    const notesBox = h('div', { class: 'stack' });
    const noteTitle = h('input', { class: 'input', type: 'text', placeholder: t7('vaultNoteTitlePh') }) as HTMLInputElement;
    const noteBody = h('textarea', { class: 'input', rows: '2', placeholder: t7('vaultNoteBodyPh') }) as HTMLTextAreaElement;

    const autoLockSel = h('select', {
      class: 'input',
      'data-testid': 'vault-autolock-select',
      style: { maxWidth: '140px' },
      onchange: () => {
        setVaultAutoLockMinutes(Number(autoLockSel.value) as VaultAutoLockMinutes);
        toast(t7('save') + ' ✓', 1500);
      },
    },
      ...([1, 5, 15, 0] as VaultAutoLockMinutes[]).map(mins =>
        h('option', { value: String(mins), selected: getVaultAutoLockMinutes() === mins },
          mins === 0 ? t7('vaultAutoLockOff') : `${mins} ${t7('vaultAutoLockMin')}`),
      ),
    ) as HTMLSelectElement;

    const renderNotes = async () => {
      const notes = await loadVaultNotes();
      notesBox.replaceChildren(
        ...(notes.length ? notes.map(n =>
          h('div', { class: 'einvoice-row' },
            h('div', {}, h('strong', {}, '🔐 ' + n.title), h('div', { class: 'muted', style: { fontSize: '12px', whiteSpace: 'pre-wrap' } }, n.body)),
            h('button', { class: 'btn danger', onclick: async () => {
              await saveVaultNotes(notes.filter(x => x.id !== n.id));
              await renderNotes();
            } }, '✕'),
          ),
        ) : [h('p', { class: 'muted', style: { margin: '0', fontSize: '12px' } }, t7('vaultNotesEmpty'))]),
      );
    };

    const m = modal(t7('vaultUnlockedTitle'), h('div', { class: 'stack', 'data-testid': 'vault-unlocked-modal' },
      h('p', { class: 'ai-privacy' }, t7('vaultSecureNote') + ' (' + v.lockedIds.length + ')'),
      h('div', { class: 'row wrap', style: { alignItems: 'center', justifyContent: 'space-between' } },
        h('span', { style: { fontSize: '13px' } }, '⏱️ ' + t7('vaultAutoLock')),
        autoLockSel,
      ),
      notesBox,
      h('div', { class: 'stack' },
        noteTitle,
        noteBody,
        h('button', { class: 'btn', onclick: async () => {
          if (!noteTitle.value.trim() || !noteBody.value.trim()) return;
          const cur = await loadVaultNotes();
          cur.unshift({ id: 'vn-' + Date.now(), title: noteTitle.value.trim(), body: noteBody.value.trim(), updated: Date.now() });
          await saveVaultNotes(cur);
          noteTitle.value = ''; noteBody.value = '';
          toast(t7('save') + ' ✓', 1800);
          await renderNotes();
        } }, t7('vaultAddNote')),
      ),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', 'data-testid': 'vault-lock-now', onclick: () => { lockVaultSession(); m.close(); onChanged(); } }, t7('vaultLockNow')),
        h('button', { class: 'btn danger', 'data-testid': 'vault-disable', onclick: async () => { await disableVaultPin(); m.close(); onChanged(); } }, t7('vaultDisable')),
      ),
    ), { wide: true, onClose: () => setSecureScreen(false) });
    renderNotes();
    return;
  }

  const m = modal(t7('vaultUnlockTitle'), h('div', { class: 'stack', 'data-testid': 'vault-unlock-modal' },
    h('label', { class: 'field' }, h('span', {}, t7('vaultEnterPin')), pinInput),
    status,
    v.recoveryWrappedPin ? h('button', {
      class: 'btn',
      'data-testid': 'vault-forgot-pin-btn',
      onclick: () => { m.close(); openRecoverWithKeyModal(onChanged); },
    }, t7('vaultForgotPin')) : null,
    h('div', { class: 'row end' },
      h('button', { class: 'btn', onclick: () => m.close() }, t7('cancel')),
      h('button', { class: 'btn primary', 'data-testid': 'vault-unlock-btn', onclick: async () => {
        if (await verifyVaultPin(pinInput.value.trim())) {
          m.close();
          onChanged();
        } else {
          status.textContent = t7('vaultWrongPin');
          status.className = 'error';
          pinInput.value = '';
          pinInput.focus();
        }
      } }, t7('vaultUnlock')),
    ),
  ), { onClose: () => setSecureScreen(false) });
  setTimeout(() => pinInput.focus(), 50);
}
