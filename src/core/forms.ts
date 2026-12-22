import { h, modal, toast } from '../ui';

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

const EMPTY_PROFILE: FormsProfile = {
  fullName: '', street: '', city: '', dob: '', phone: '', email: '', taxId: '', iban: '',
};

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

export function loadFormsProfile(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): FormsProfile {
  if (!storage) return { ...EMPTY_PROFILE };
  try {
    const raw = storage.getItem(FORMS_STORAGE_KEY);
    if (!raw) return { ...EMPTY_PROFILE };
    const parsed = JSON.parse(raw);
    const out: FormsProfile = { ...EMPTY_PROFILE };
    for (const f of FORM_FIELDS) {
      if (typeof parsed?.[f.key] === 'string') out[f.key] = parsed[f.key];
    }
    return out;
  } catch {
    return { ...EMPTY_PROFILE };
  }
}

export function saveFormsProfile(profile: FormsProfile, storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  if (!storage) return;
  storage.setItem(FORMS_STORAGE_KEY, JSON.stringify(profile));
}

export function clearFormsProfile(storage: Pick<Storage, 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined): void {
  if (!storage) return;
  storage.removeItem(FORMS_STORAGE_KEY);
}

/** Opens the Instant Forms quick-stamp & local profile modal inside the PDF editor. */
export function openInstantFormsModal(cbs: {
  onStampText: (text: string, size?: number) => void;
  onOpenSignature: () => void;
}) {
  let profile = loadFormsProfile();
  let editing = !Object.values(profile).some(v => v.trim());

  const body = h('div', { class: 'stack' });
  const m = modal('📋 Brzo popunjavanje obrazaca', body, { wide: true });

  function render() {
    if (editing) {
      const inputs: Partial<Record<keyof FormsProfile, HTMLInputElement>> = {};
      const fields = FORM_FIELDS.map(f => {
        const inp = h('input', { class: 'input', type: 'text', value: profile[f.key], placeholder: f.placeholder, 'data-testid': 'form-prof-' + f.key }) as HTMLInputElement;
        inputs[f.key] = inp;
        return h('label', { class: 'field' }, h('span', {}, f.label), inp);
      });
      body.replaceChildren(
        h('p', { class: 'ai-privacy' }, '🔒 Podaci profila čuvaju se samo lokalno na ovom uređaju (nikad se ne sinhronizuju na Google Drive).'),
        ...fields,
        h('div', { class: 'row wrap end' },
          h('button', { class: 'btn', onclick: () => { clearFormsProfile(); profile = loadFormsProfile(); toast('Profil obrisan.'); render(); } }, 'Obriši profil'),
          h('button', { class: 'btn primary', 'data-testid': 'save-forms-profile', onclick: () => {
            for (const f of FORM_FIELDS) profile[f.key] = (inputs[f.key]?.value || '').trim();
            saveFormsProfile(profile);
            toast('Profil za obrasce sačuvan ✓');
            editing = false;
            render();
          } }, 'Sačuvaj profil'),
        ),
      );
      return;
    }

    const filled = FORM_FIELDS.filter(f => profile[f.key].trim());
    const stampAndClose = (txt: string, sz = 13) => {
      cbs.onStampText(txt, sz);
      m.close();
      toast('Ubačeno na stranicu — prevuci na tačno polje ✓');
    };

    body.replaceChildren(
      h('p', { class: 'muted', style: { margin: '0', fontSize: '13px' } }, 'Dodirni polje da ga odmah postaviš na aktivnu PDF stranicu:'),
      h('div', { class: 'row wrap' },
        h('button', { class: 'ai-chip', 'data-testid': 'stamp-today', onclick: () => stampAndClose(todayDDMMYYYY()) }, '📅 ' + todayDDMMYYYY()),
        h('button', { class: 'ai-chip', 'data-testid': 'stamp-check', onclick: () => stampAndClose('✓', 18) }, '✓ Kvačica'),
        h('button', { class: 'ai-chip', 'data-testid': 'stamp-cross', onclick: () => stampAndClose('✗', 18) }, '✗ Iks'),
        h('button', { class: 'ai-chip', 'data-testid': 'stamp-sig', onclick: () => { m.close(); cbs.onOpenSignature(); } }, '✍️ Sačuvani potpis'),
      ),
      filled.length
        ? h('div', { class: 'stack', style: { gap: '6px' } },
            ...filled.map(f => h('button', {
              class: 'recent recent-open drive-import-row',
              'data-testid': 'stamp-field-' + f.key,
              onclick: () => stampAndClose(profile[f.key]),
            },
              h('span', { class: 'recent-text' },
                h('strong', {}, profile[f.key]),
                h('small', { class: 'muted' }, f.label),
              ),
            )),
          )
        : h('p', { class: 'muted' }, 'Još nema sačuvanih podataka u profilu.'),
      h('div', { class: 'row end' },
        h('button', { class: 'btn', 'data-testid': 'edit-forms-profile', onclick: () => { editing = true; render(); } }, '✏️ Uredi profil'),
      ),
    );
  }
  render();
}
