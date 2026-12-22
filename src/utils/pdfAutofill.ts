// Smart PDF AcroForm Autofill: inspects PDF form fields via pdf-lib and matches them to the user's local Instant Forms profile.
import { h, modal, toast } from '../ui';
import { FormsProfile, loadFormsProfile, todayDDMMYYYY } from '../core/forms';

export interface MatchedPdfField {
  fieldName: string;
  fieldType: 'text' | 'checkbox' | 'other';
  currentValue: string;
  suggestedValue: string;
  matchedLabel: string;
}

function splitName(full: string): { first: string; last: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { first: parts[0] || '', last: '' };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] };
}

function splitCity(cityField: string): { zip: string; city: string } {
  const m = /^\s*(\d{4,6})\s+(.+)$/.exec(cityField || '');
  if (m) return { zip: m[1], city: m[2].trim() };
  return { zip: '', city: (cityField || '').trim() };
}

/** Matches a PDF AcroForm field name (DE/SR/EN) to the appropriate field in the local FormsProfile. */
export function matchFormField(fieldName: string, profile: FormsProfile): { value: string; label: string } | null {
  const n = fieldName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  if (!n) return null;
  const { first, last } = splitName(profile.fullName);
  const { zip, city } = splitCity(profile.city);

  if (/\b(vorname|first name|firstname|given name|ime)\b/.test(n) && !/nachname|prezime|familienname/.test(n)) {
    return first ? { value: first, label: 'Ime / Vorname' } : null;
  }
  if (/\b(nachname|familienname|last name|lastname|surname|prezime)\b/.test(n)) {
    return last ? { value: last, label: 'Prezime / Nachname' } : null;
  }
  if (/\b(name|fullname|full name|antragsteller|versicherungsnehmer|ime i prezime)\b/.test(n)) {
    return profile.fullName ? { value: profile.fullName, label: 'Ime i prezime' } : null;
  }
  if (/\b(iban|kontonummer|bankverbindung)\b/.test(n)) {
    return profile.iban ? { value: profile.iban, label: 'IBAN' } : null;
  }
  if (/\b(steuer|steuerid|steuer id|idnr|tin|poreski)\b/.test(n)) {
    return profile.taxId ? { value: profile.taxId, label: 'Steuer-ID' } : null;
  }
  if (/\b(email|e mail|mail)\b/.test(n)) {
    return profile.email ? { value: profile.email, label: 'Email' } : null;
  }
  if (/\b(telefon|phone|tel|mobil|handy)\b/.test(n)) {
    return profile.phone ? { value: profile.phone, label: 'Telefon' } : null;
  }
  if (/\b(geburtsdatum|geboren|dob|birth|datum rodjenja|rodjen)\b/.test(n)) {
    return profile.dob ? { value: profile.dob, label: 'Datum rođenja' } : null;
  }
  if (/\b(plz|postleitzahl|zip|postal)\b/.test(n)) {
    return zip ? { value: zip, label: 'PLZ / Poštanski broj' } : null;
  }
  if (/\b(ort|wohnort|stadt|city|grad)\b/.test(n)) {
    return city ? { value: city, label: 'Grad / Ort' } : null;
  }
  if (/\b(strasse|strase|str|street|ulica|hausnummer)\b/.test(n)) {
    return profile.street ? { value: profile.street, label: 'Ulica i broj' } : null;
  }
  if (/\b(adresse|anschrift|address|adresa)\b/.test(n)) {
    const fullAddr = [profile.street, profile.city].filter(Boolean).join(', ');
    return fullAddr ? { value: fullAddr, label: 'Adresa' } : null;
  }
  if (/\b(datum|date|ort datum)\b/.test(n)) {
    return { value: todayDDMMYYYY(), label: 'Današnji datum' };
  }
  return null;
}

/** Inspects a PDF's AcroForm fields and returns all editable fields with smart profile suggestions. */
export async function inspectPdfFormFields(pdfBytes: Uint8Array, profile: FormsProfile): Promise<MatchedPdfField[]> {
  const { PDFDocument, PDFTextField, PDFCheckBox } = await import('pdf-lib');
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  let fields: any[] = [];
  try {
    fields = doc.getForm().getFields();
  } catch {
    return [];
  }
  const out: MatchedPdfField[] = [];
  for (const f of fields) {
    const name = f.getName();
    if (f instanceof PDFTextField) {
      const match = matchFormField(name, profile);
      out.push({
        fieldName: name,
        fieldType: 'text',
        currentValue: f.getText() || '',
        suggestedValue: match?.value || '',
        matchedLabel: match?.label || '',
      });
    } else if (f instanceof PDFCheckBox) {
      out.push({
        fieldName: name,
        fieldType: 'checkbox',
        currentValue: f.isChecked() ? 'true' : '',
        suggestedValue: '',
        matchedLabel: '',
      });
    }
  }
  return out;
}

/** Applies text/checkbox values to a PDF's AcroForm and returns updated PDF bytes. */
export async function applyPdfFormAutofill(pdfBytes: Uint8Array, values: Record<string, string>): Promise<Uint8Array> {
  const { PDFDocument, PDFTextField, PDFCheckBox } = await import('pdf-lib');
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const form = doc.getForm();
  for (const [name, val] of Object.entries(values)) {
    try {
      const field = form.getField(name);
      if (field instanceof PDFTextField) {
        field.setText(val);
      } else if (field instanceof PDFCheckBox) {
        if (val === 'true' || val === '1' || val === 'yes') field.check();
        else field.uncheck();
      }
    } catch { /* skip unsupported field */ }
  }
  return doc.save();
}

/** Opens the Smart PDF AcroForm Autofill preview modal. */
export async function openPdfAutofillModal(pdfBytes: Uint8Array, onApplied: (newBytes: Uint8Array) => Promise<void>) {
  const profile = loadFormsProfile();
  const fields = await inspectPdfFormFields(pdfBytes, profile);
  if (!fields.length) {
    toast('Ovaj PDF nema interaktivna AcroForm polja. Koristi "📋 Obrasci" za brzo lijepljenje podataka na stranicu.', 3800);
    return;
  }

  const inputs = new Map<string, HTMLInputElement>();
  const matchedCount = fields.filter(f => f.suggestedValue).length;

  const list = h('div', { class: 'stack' },
    ...fields.slice(0, 40).map(f => {
      if (f.fieldType === 'checkbox') {
        const cb = h('input', { type: 'checkbox', checked: f.currentValue === 'true' }) as HTMLInputElement;
        inputs.set(f.fieldName, cb);
        return h('label', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, cb, h('span', {}, f.fieldName));
      }
      const inp = h('input', {
        class: 'input',
        type: 'text',
        value: f.suggestedValue || f.currentValue,
        placeholder: f.fieldName,
      }) as HTMLInputElement;
      inputs.set(f.fieldName, inp);
      return h('label', { class: 'field' },
        h('span', {}, f.fieldName + (f.matchedLabel ? ' ✨ (' + f.matchedLabel + ')' : '')),
        inp,
      );
    }),
  );

  const m = modal('✨ Pametno popunjavanje PDF formulara', h('div', { class: 'stack' },
    h('p', { class: 'ai-privacy' }, 'Pronađeno ' + fields.length + ' polja (' + matchedCount + ' automatski popunjeno iz tvog lokalnog profila). Provjeri i primijeni jednim dodirom.'),
    list,
    h('div', { class: 'row end wrap' },
      h('button', { class: 'btn', onclick: () => m.close() }, 'Otkaži'),
      h('button', { class: 'btn primary', 'data-testid': 'autofill-apply-btn', onclick: async () => {
        const values: Record<string, string> = {};
        for (const [name, el] of inputs.entries()) {
          values[name] = el.type === 'checkbox' ? (el.checked ? 'true' : '') : el.value;
        }
        try {
          const out = await applyPdfFormAutofill(pdfBytes, values);
          await onApplied(out);
          toast('PDF formular popunjen ✓', 2500);
          m.close();
        } catch (e) {
          toast('Greška pri popunjavanju: ' + (e as Error).message, 3500);
        }
      } }, '✨ Popuni PDF formular'),
    ),
  ), { wide: true });
}
