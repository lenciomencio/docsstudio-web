import { h, modal, toast } from '../ui';
import { encryptJson, decryptJson, isEncryptedBlob } from '../utils/crypto';
import { getActiveVaultPin, loadVault } from './vault';

export interface FormsProfile {
  fullName: string;
  street: string;
  city: string;
  dob: string;
  phone: string;
  email: string;
  taxId: string;
  iban: string;
}

export const FORMS_STORAGE_KEY = 'ds_instant_forms_v1';
export const FORMS_ENC_STORAGE_KEY = 'ds_instant_forms_enc_v2';

const EMPTY_PROFILE: FormsProfile = {
  fullName: '', street: '', city: '', dob: '', phone: '', email: '', taxId: '', iban: '',
};

let unlockedProfileCache: FormsProfile | null = null;

export const FORM_FIELDS: { key: keyof FormsProfile; label: string; placeholder: string }[] = [
  { key: 'fullName', label: 'Ime i prezime', placeholder: 'Dario Peric' },
  { key: 'street', label: 'Ulica i broj', placeholder: 'Musterstraße 12' },
  { key: 'city', label: 'Poštanski broj i grad', placeholder: '70188 Stuttgart' },
  { key: 'dob', label: 'Datum rođenja', placeholder: 'DD.MM.GGGG' },
  { key: 'phone', label: 'Telefon', placeholder: '+49 ...' },
  { key: 'email', label: 'Email', placeholder: 'email@primjer.com' },
  { key: 'taxId', label: 'Poreski ID / Steuer-ID', placeholder: '12 345 678 901' },
  { key: 'iban', label: 'IBAN', placeholder: 'DE00 0000 0000 0000 0000 00' },
];

export function todayDDMMYYYY(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return pad(d.getDate()) + '.' + pad(d.getMonth() + 1) + '.' + d.getFullYear();
}

function normalizeProfile(parsed: any): FormsProfile {
  const out: FormsProfile = { ...EMPTY_PROFILE };
  for (const f of FORM_FIELDS) {
    if (typeof parsed?.[f.key] === 'string') out[f.key] = parsed[f.key];
  }
  return out;
}

export function isFormsProfileEncrypted(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): boolean {
  if (!storage) return false;
  return !!storage.getItem(FORMS_ENC_STORAGE_KEY);
}

export function lockEncryptedFormsProfile(): void {
  unlockedProfileCache = null;
}

export async function unlockEncryptedFormsProfile(
  pin: string,
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Promise<FormsProfile> {
  if (!storage) return { ...EMPTY_PROFILE };
  const raw = storage.getItem(FORMS_ENC_STORAGE_KEY);
  if (!raw) return loadFormsProfile(storage);
  const blob = JSON.parse(raw);
  if (!isEncryptedBlob(blob)) return { ...EMPTY_PROFILE };
  const prof = normalizeProfile(await decryptJson<FormsProfile>(blob, pin));
  unlockedProfileCache = prof;
  return { ...prof };
}

/** Migrates any existing plaintext FormsProfile into AES-GCM encrypted storage and wipes plaintext. */
export async function migratePlaintextFormsProfile(
  pin: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Promise<boolean> {
  if (!storage) return false;
  const plainRaw = storage.getItem(FORMS_STORAGE_KEY);
  if (!plainRaw) return false;
  try {
    const prof = normalizeProfile(JSON.parse(plainRaw));
    const blob = await encryptJson(prof, pin);
    storage.setItem(FORMS_ENC_STORAGE_KEY, JSON.stringify(blob));
    storage.removeItem(FORMS_STORAGE_KEY);
    unlockedProfileCache = prof;
    return true;
  } catch {
    return false;
  }
}

export async function decryptFormsProfileToPlaintext(
  pin: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Promise<void> {
  if (!storage) return;
  const raw = storage.getItem(FORMS_ENC_STORAGE_KEY);
  if (!raw) return;
  const prof = await unlockEncryptedFormsProfile(pin, storage);
  storage.setItem(FORMS_STORAGE_KEY, JSON.stringify(prof));
  storage.removeItem(FORMS_ENC_STORAGE_KEY);
}

export async function saveFormsProfileEncrypted(
  profile: FormsProfile,
  pin: string,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Promise<void> {
  if (!storage) return;
  const norm = normalizeProfile(profile);
  const blob = await encryptJson(norm, pin);
  storage.setItem(FORMS_ENC_STORAGE_KEY, JSON.stringify(blob));
  storage.removeItem(FORMS_STORAGE_KEY);
  unlockedProfileCache = norm;
}

export function loadFormsProfile(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): FormsProfile {
  if (!storage) return { ...EMPTY_PROFILE };
  if (storage.getItem(FORMS_ENC_STORAGE_KEY)) {
    return unlockedProfileCache ? { ...unlockedProfileCache } : { ...EMPTY_PROFILE };
  }
  try {
    const raw = storage.getItem(FORMS_STORAGE_KEY);
    if (!raw) return { ...EMPTY_PROFILE };
    return normalizeProfile(JSON.parse(raw));
  } catch {
    return { ...EMPTY_PROFILE };
  }
}

export function saveFormsProfile(profile: FormsProfile, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  if (!storage) return;
  const activePin = getActiveVaultPin();
  if (activePin && typeof crypto !== 'undefined' && crypto.subtle) {
    unlockedProfileCache = normalizeProfile(profile);
    void saveFormsProfileEncrypted(profile, activePin, storage);
    return;
  }
  storage.setItem(FORMS_STORAGE_KEY, JSON.stringify(profile));
}

export function clearFormsProfile(storage: Pick<Storage, 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  unlockedProfileCache = null;
  if (!storage) return;
  storage.removeItem(FORMS_STORAGE_KEY);
  storage.removeItem(FORMS_ENC_STORAGE_KEY);
}

/** Opens the Instant Forms quick-stamp, AcroForm autofill & local profile modal inside the PDF editor. */
export function openInstantFormsModal(cbs: {
  onStampText: (text: string, size?: number) => void;
  onOpenSignature: () => void;
  onAutoFillPdfForm?: () => void;
}) {
  const lockedEnc = isFormsProfileEncrypted() && !unlockedProfileCache && !!loadVault();
  let profile = loadFormsProfile();
  let editing = !lockedEnc && !Object.values(profile).some(v => v.trim());

  const body = h('div', { class: 'stack' });
  const m = modal('📋 Brzo popunjavanje obrazaca', body, { wide: true });

  function render() {
    if (lockedEnc) {
      body.replaceChildren(
        h('p', { class: 'ai-privacy' }, '🔒 Tvoj profil obrazaca (IBAN, Steuer-ID, adresa) je šifrovan AES-256-GCM zaštitom. Otključaj PIN Sef na početnom ekranu da ga koristiš.'),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn', onclick: () => { cbs.onStampText(todayDDMMYYYY(), 12); m.close(); } }, '📅 Današnji datum'),
          h('button', { class: 'btn', onclick: () => { cbs.onStampText('✓', 16); m.close(); } }, '✓ Kvačica'),
          h('button', { class: 'btn primary', onclick: () => { m.close(); cbs.onOpenSignature(); } }, '✍️ Moj potpis'),
        ),
      );
      return;
    }

    if (editing) {
      const inputs: Partial<Record<keyof FormsProfile, HTMLInputElement>> = {};
      const fields = FORM_FIELDS.map(f => {
        const inp = h('input', { class: 'input', type: 'text', value: profile[f.key], placeholder: f.placeholder, 'data-testid': 'form-prof-' + f.key }) as HTMLInputElement;
        inputs[f.key] = inp;
        return h('label', { class: 'field' }, h('span', {}, f.label), inp);
      });
      const pinActive = !!getActiveVaultPin();
      body.replaceChildren(
        h('p', { class: 'ai-privacy' }, pinActive
          ? '🛡️ Podaci profila su zaštićeni stvarnim AES-256-GCM šifrovanjem (PIN Sef aktivan) i nikad se ne šalju na internet.'
          : '🔒 Podaci profila čuvaju se samo lokalno na ovom uređaju. Za AES-256 šifrovanje na disku aktiviraj PIN Sef.'),
        ...fields,
        h('div', { class: 'row wrap end' },
          h('button', { class: 'btn', onclick: () => { editing = false; render(); } }, 'Nazad'),
          h('button', { class: 'btn primary', 'data-testid': 'form-prof-save', onclick: async () => {
            const next: FormsProfile = { ...EMPTY_PROFILE };
            for (const f of FORM_FIELDS) next[f.key] = inputs[f.key]!.value.trim();
            const pin = getActiveVaultPin();
            if (pin && typeof crypto !== 'undefined' && crypto.subtle) {
              await saveFormsProfileEncrypted(next, pin);
            } else {
              saveFormsProfile(next);
            }
            profile = next;
            editing = false;
            toast(pin ? 'Profil šifrovan i sačuvan (AES-256) ✓' : 'Profil sačuvan lokalno ✓');
            render();
          } }, 'Sačuvaj profil'),
        ),
      );
      return;
    }

    const chips = FORM_FIELDS.filter(f => profile[f.key].trim()).map(f =>
      h('button', {
        class: 'btn',
        'data-testid': 'form-stamp-' + f.key,
        onclick: () => { cbs.onStampText(profile[f.key], 12); m.close(); },
      }, f.label + ': ' + profile[f.key]),
    );

    const extras = [
      h('button', { class: 'btn', onclick: () => { cbs.onStampText(todayDDMMYYYY(), 12); m.close(); } }, '📅 Datum: ' + todayDDMMYYYY()),
      h('button', { class: 'btn', onclick: () => { cbs.onStampText('✓', 16); m.close(); } }, '✓ Kvačica'),
      h('button', { class: 'btn', onclick: () => { cbs.onStampText('✕', 16); m.close(); } }, '✕ Krstić'),
      h('button', { class: 'btn primary', onclick: () => { m.close(); cbs.onOpenSignature(); } }, '✍️ Moj potpis'),
    ];

    body.replaceChildren(
      ...(cbs.onAutoFillPdfForm ? [
        h('button', { class: 'btn primary', 'data-testid': 'pdf-acroform-autofill-btn', onclick: () => { m.close(); cbs.onAutoFillPdfForm!(); } }, '✨ Pametno popuni PDF polja (AcroForm)'),
      ] : []),
      h('p', { class: 'muted', style: { margin: '0', fontSize: '12px' } }, 'Dodirni polje da ga odmah zalijepiš na aktivnu stranicu PDF-a:'),
      h('div', { class: 'row wrap' }, ...chips, ...extras),
      h('div', { class: 'row end wrap' },
        h('button', { class: 'btn', 'data-testid': 'form-prof-edit', onclick: () => { editing = true; render(); } }, '✏️ Uredi profil'),
      ),
    );
  }
  render();
}
