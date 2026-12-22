import { h, modal, toast } from '../ui';

export const DOC_TAGS = ['Faktura', 'Ugovor', 'Porez', 'Zdravlje', 'Lično', 'Posao'] as const;
export type DocTag = typeof DOC_TAGS[number];

export const TAGS_STORAGE_KEY = 'ds_doc_tags_v1';
export const VAULT_STORAGE_KEY = 'ds_pin_vault_v1';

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

  // 1. Detect date (YYYY-MM-DD or DD.MM.YYYY)
  let date = now.toISOString().slice(0, 10);
  const isoMatch = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(clean);
  const euMatch = /\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/.exec(clean);
  if (isoMatch) {
    date = isoMatch[0];
  } else if (euMatch) {
    date = euMatch[3] + '-' + euMatch[2].padStart(2, '0') + '-' + euMatch[1].padStart(2, '0');
  }

  // 2. Detect category tag
  let tag: DocTag = 'Lično';
  if (/(rechnung|faktura|račun|racun|invoice|gesamtbetrag|zu zahlen|iban|ust|pdv)/.test(lower)) tag = 'Faktura';
  else if (/(vertrag|ugovor|kündigung|agreement|član 1|clan 1|unterschrift)/.test(lower)) tag = 'Ugovor';
  else if (/(finanzamt|steuer|porez|lohnsteuer|bescheid|tax)/.test(lower)) tag = 'Porez';
  else if (/(arzt|klinik|apotheke|rezept|bolnica|zdravlje|kranken|befund)/.test(lower)) tag = 'Zdravlje';
  else if (/(gehalt|lohnabrechnung|arbeitgeber|posao|firma|gmbh)/.test(lower)) tag = 'Posao';

  // 3. Detect vendor
  const vendor = VENDOR_HINTS.find(v => new RegExp('\\b' + v + '\\b', 'i').test(clean));

  // 4. Detect currency amount (e.g. 49,90 € or EUR 125.50)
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

export function setDocTag(docId: string, tag: DocTag | null, storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  if (!storage) return;
  const all = loadDocTags(storage);
  if (tag) all[docId] = tag; else delete all[docId];
  storage.setItem(TAGS_STORAGE_KEY, JSON.stringify(all));
}

// ---------- Local SHA-256 PIN Vault ("🔒 Sef") ----------
export interface VaultData {
  salt: string;
  hash: string;
  lockedIds: string[];
}

let vaultUnlockedSession = false;

export function isVaultSessionUnlocked(): boolean { return vaultUnlockedSession; }
export function lockVaultSession(): void { vaultUnlockedSession = false; }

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
  // Deterministic fallback for environments without SubtleCrypto
  let h1 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h1 ^= bytes[i]; h1 = Math.imul(h1, 0x01000193); }
  return 'fb_' + (h1 >>> 0).toString(16).padStart(8, '0');
}

export async function setupVaultPin(pin: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): Promise<VaultData> {
  if (!/^\d{4,6}$/.test(pin)) throw new Error('PIN mora imati 4 do 6 cifara.');
  const existing = loadVault(storage);
  const salt = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const hash = await hashPin(pin, salt);
  const next: VaultData = { salt, hash, lockedIds: existing?.lockedIds ?? [] };
  saveVault(next, storage);
  vaultUnlockedSession = true;
  return next;
}

export async function verifyVaultPin(pin: string, storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): Promise<boolean> {
  const v = loadVault(storage);
  if (!v) return true;
  const h = await hashPin(pin, v.salt);
  const ok = h === v.hash;
  if (ok) vaultUnlockedSession = true;
  return ok;
}

export function disableVaultPin(storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  saveVault(null, storage);
  vaultUnlockedSession = false;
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

/** Opens a modal to set up, unlock, or manage the local PIN Vault ("🔒 Sef"). */
export function openVaultModal(onChanged: () => void) {
  const v = loadVault();
  const pinInput = h('input', { class: 'input', type: 'password', inputmode: 'numeric', maxlength: 6, placeholder: '4–6 cifara (npr. 1234)', 'data-testid': 'vault-pin-input' }) as HTMLInputElement;
  const status = h('p', { class: 'muted', style: { margin: '0', fontSize: '13px' } });

  if (!v) {
    const m = modal('🔒 Postavi PIN za Sef', h('div', { class: 'stack' },
      h('p', { class: 'ai-privacy' }, '🔒 PIN se čuva isključivo lokalno (SHA-256 hash) na ovom uređaju i nikad se ne sinhronizuje na Google Drive.'),
      h('label', { class: 'field' }, h('span', {}, 'Novi PIN (4–6 cifara)'), pinInput),
      status,
      h('div', { class: 'row end' },
        h('button', { class: 'btn', onclick: () => m.close() }, 'Otkaži'),
        h('button', { class: 'btn primary', 'data-testid': 'vault-save-pin', onclick: async () => {
          try {
            await setupVaultPin(pinInput.value.trim());
            toast('Sef aktiviran ✓ Sada možeš zaključavati dokumente.');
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
    const m = modal('🔓 Sef je otključan', h('div', { class: 'stack' },
      h('p', { class: 'muted' }, 'Zaključani dokumenti su trenutno vidljivi za ovu sesiju. Ukupno u Sefu: ' + v.lockedIds.length),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', 'data-testid': 'vault-lock-now', onclick: () => { lockVaultSession(); toast('Sef zaključan 🔒'); m.close(); onChanged(); } }, '🔒 Zaključaj odmah'),
        h('button', { class: 'btn danger', 'data-testid': 'vault-disable', onclick: () => { disableVaultPin(); toast('PIN Sef isključen.'); m.close(); onChanged(); } }, 'Isključi PIN'),
      ),
    ));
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
