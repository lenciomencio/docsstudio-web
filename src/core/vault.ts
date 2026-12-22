import { h, modal, toast } from '../ui';
import { encryptJson, decryptJson, EncryptedBlob, isEncryptedBlob } from '../utils/crypto';
import { migratePlaintextFormsProfile, unlockEncryptedFormsProfile, lockEncryptedFormsProfile, decryptFormsProfileToPlaintext } from './forms';

export const DOC_TAGS = ['Faktura', 'Ugovor', 'Porez', 'Zdravlje', 'Lično', 'Posao'] as const;
export type DocTag = typeof DOC_TAGS[number];

export const TAGS_STORAGE_KEY = 'ds_doc_tags_v1';
export const VAULT_STORAGE_KEY = 'ds_pin_vault_v1';
export const VAULT_NOTES_KEY = 'ds_pin_vault_notes_enc_v2';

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

// ---------- Local AES-256-GCM + PBKDF2 PIN Vault ("🔒 Sef") ----------
export interface VaultData {
  salt: string;
  hash: string;
  lockedIds: string[];
  encryption?: 'AES-GCM-256';
  encCheck?: EncryptedBlob;
}

export interface VaultNote {
  id: string;
  title: string;
  body: string;
  updated: number;
}

let vaultUnlockedSession = false;
let activeSessionPin: string | null = null;

export function isVaultSessionUnlocked(): boolean { return vaultUnlockedSession; }
export function getActiveVaultPin(): string | null { return vaultUnlockedSession ? activeSessionPin : null; }

export function lockVaultSession(): void {
  vaultUnlockedSession = false;
  activeSessionPin = null;
  lockEncryptedFormsProfile();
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
): Promise<VaultData> {
  if (!/^\d{4,6}$/.test(pin)) throw new Error('PIN mora imati 4 do 6 cifara.');
  const existing = loadVault(storage);
  const salt = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const hash = await hashPin(pin, salt);
  let encCheck: EncryptedBlob | undefined;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    encCheck = await encryptJson({ ok: 'docsstudio-vault-v2' }, pin);
  }
  const next: VaultData = { salt, hash, lockedIds: existing?.lockedIds ?? [], encryption: 'AES-GCM-256', encCheck };
  saveVault(next, storage);
  vaultUnlockedSession = true;
  activeSessionPin = pin;
  if (storage) {
    await migratePlaintextFormsProfile(pin, storage).catch(() => undefined);
  }
  return next;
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
  if (!storage || !pin) throw new Error('Otključaj Sef prije čuvanja šifrovanih bilješki.');
  const blob = await encryptJson(notes, pin);
  storage.setItem(VAULT_NOTES_KEY, JSON.stringify(blob));
}

/** Opens the Local AES-GCM PIN Vault ("🔒 Sef") setup / unlock / lock / encrypted notes modal. */
export function openVaultModal(onChanged: () => void) {
  const v = loadVault();
  const pinInput = h('input', {
    class: 'input',
    type: 'password',
    inputmode: 'numeric',
    maxlength: '6',
    placeholder: '4–6 cifara (npr. 2580)',
    'data-testid': 'vault-pin-input',
  }) as HTMLInputElement;
  const status = h('p', { class: 'muted', style: { margin: '0' } });

  if (!v) {
    const m = modal('🔒 Postavi PIN Sef (AES-256-GCM)', h('div', { class: 'stack' },
      h('p', { class: 'ai-privacy' }, '🛡️ Stvarno AES-256-GCM šifrovanje (PBKDF2-SHA256) na uređaju: tvoj profil (IBAN, Steuer-ID, adresa) i bilješke u Sefu biće šifrovani na disku, a zaključani dokumenti skriveni dok ne uneseš PIN.'),
      h('label', { class: 'field' }, h('span', {}, 'Novi PIN (4–6 cifara)'), pinInput),
      status,
      h('div', { class: 'row end' },
        h('button', { class: 'btn', onclick: () => m.close() }, 'Otkaži'),
        h('button', { class: 'btn primary', 'data-testid': 'vault-save-pin', onclick: async () => {
          try {
            await setupVaultPin(pinInput.value.trim());
            toast('Sef aktiviran (AES-256-GCM) ✓');
            m.close();
            onChanged();
          } catch (e) { status.textContent = (e as Error).message; status.className = 'error'; }
        } }, 'Aktiviraj Sef'),
      ),
    ));
    setTimeout(() => pinInput.focus(), 50);
    return;
  }

  if (vaultUnlockedSession) {
    const notesBox = h('div', { class: 'stack' });
    const noteTitle = h('input', { class: 'input', type: 'text', placeholder: 'Naziv (npr. Poreski broj / PIN kartice)' }) as HTMLInputElement;
    const noteBody = h('textarea', { class: 'input', rows: '2', placeholder: 'Šifrovani sadržaj…' }) as HTMLTextAreaElement;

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
        ) : [h('p', { class: 'muted', style: { margin: '0', fontSize: '12px' } }, 'Nema šifrovanih bilješki u Sefu.')]),
      );
    };

    const m = modal('🔓 Sef je otključan (AES-256-GCM)', h('div', { class: 'stack' },
      h('p', { class: 'ai-privacy' }, '🛡️ Zaključani dokumenti (' + v.lockedIds.length + ') i tvoj šifrovani profil obrazaca su dostupni tokom ove sesije.'),
      notesBox,
      h('div', { class: 'stack' },
        noteTitle,
        noteBody,
        h('button', { class: 'btn', onclick: async () => {
          if (!noteTitle.value.trim() || !noteBody.value.trim()) { toast('Unesi naziv i tekst bilješke.', 2000); return; }
          const cur = await loadVaultNotes();
          cur.unshift({ id: 'vn-' + Date.now(), title: noteTitle.value.trim(), body: noteBody.value.trim(), updated: Date.now() });
          await saveVaultNotes(cur);
          noteTitle.value = ''; noteBody.value = '';
          toast('Šifrovano i sačuvano u Sefu ✓', 2000);
          await renderNotes();
        } }, '➕ Dodaj šifrovanu bilješku'),
      ),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', 'data-testid': 'vault-lock-now', onclick: () => { lockVaultSession(); toast('Sef zaključan 🔒'); m.close(); onChanged(); } }, '🔒 Zaključaj odmah'),
        h('button', { class: 'btn danger', 'data-testid': 'vault-disable', onclick: async () => { await disableVaultPin(); toast('PIN Sef isključen.'); m.close(); onChanged(); } }, 'Isključi PIN'),
      ),
    ), { wide: true });
    renderNotes();
    return;
  }

  const m = modal('🔒 Otključaj Sef', h('div', { class: 'stack' },
    h('label', { class: 'field' }, h('span', {}, 'Unesi PIN'), pinInput),
    status,
    h('div', { class: 'row end' },
      h('button', { class: 'btn', onclick: () => m.close() }, 'Otkaži'),
      h('button', { class: 'btn primary', 'data-testid': 'vault-unlock-btn', onclick: async () => {
        if (await verifyVaultPin(pinInput.value.trim())) {
          toast('Sef otključan 🔓');
          m.close();
          onChanged();
        } else {
          status.textContent = 'Pogrešan PIN. Pokušaj ponovo.';
          status.className = 'error';
          pinInput.value = '';
          pinInput.focus();
        }
      } }, 'Otključaj'),
    ),
  ));
  setTimeout(() => pinInput.focus(), 50);
}
