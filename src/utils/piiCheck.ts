// Offline Pre-Share & Pre-AI Sensitive Data (PII) Check + Auto-Redaction.
import { h, modal } from '../ui';
import { t7 } from '../i18n7';
import { getLang } from '../i18n';
import { loadFormsProfile } from '../core/forms';

export type PiiKind = 'iban' | 'taxId' | 'email' | 'phone' | 'address';

export interface PiiFinding {
  kind: PiiKind;
  label: string;
  masked: string;
  raw: string;
}

export interface RedactPiiResult {
  redacted: string;
  count: number;
  counts: { iban: number; steuerId: number; email: number; phone: number };
}

function maskVal(val: string, keepStart = 4, keepEnd = 3): string {
  const s = val.trim();
  if (s.length <= keepStart + keepEnd + 2) return s.slice(0, 2) + '••••';
  return s.slice(0, keepStart) + '••••' + s.slice(-keepEnd);
}

const KIND_LABEL: Record<string, Partial<Record<PiiKind, string>>> = {
  sr: { phone: 'Broj telefona', address: 'Adresa' }, 'sr-Cyrl': { email: 'Имејл', phone: 'Број телефона', address: 'Адреса' }, bs: { phone: 'Broj telefona', address: 'Adresa' }, hr: { phone: 'Broj telefona', address: 'Adresa' },
  de: { email: 'E-Mail', phone: 'Telefonnummer', address: 'Adresse' }, fr: { email: 'E-mail', phone: 'Téléphone', address: 'Adresse' }, es: { email: 'Correo', phone: 'Teléfono', address: 'Dirección' },
  it: { phone: 'Telefono', address: 'Indirizzo' }, ar: { email: 'البريد الإلكتروني', phone: 'رقم الهاتف', address: 'العنوان' },
};
const kindLabel = (f: PiiFinding) => KIND_LABEL[getLang()]?.[f.kind] ?? f.label;

/** Scans document text offline for IBAN, German Steuer-ID, email, phone numbers, and German street/PLZ addresses. */
export function scanPii(text: string): PiiFinding[] {
  if (!text) return [];
  const findings: PiiFinding[] = [];
  const seen = new Set<string>();
  const add = (kind: PiiKind, label: string, raw: string, masked: string) => {
    const key = kind + ':' + raw.replace(/\s+/g, '').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ kind, label, raw, masked });
  };

  // 1) IBAN (DE + EU countries)
  const ibanRe = /\b([A-Z]{2}\d{2}(?:[\s-]?[0-9A-Z]{4}){3,7}(?:[\s-]?[0-9A-Z]{1,4})?)\b/g;
  let m: RegExpExecArray | null;
  while ((m = ibanRe.exec(text)) !== null) {
    const compact = m[1].replace(/[\s-]+/g, '');
    if (compact.length >= 15 && compact.length <= 34 && /\d{8}/.test(compact)) {
      add('iban', 'IBAN', m[1], maskVal(compact, 4, 4));
    }
  }

  // 2) German Steuer-ID (11 digits near Steuer-ID / IdNr / TIN / Identifikationsnummer)
  const taxRe = /(?:steuer[\s-]*id(?:entifikationsnummer)?|idnr\.?|tin|poreski\s*id)[^\d]{0,20}(\d[\d\s]{9,13}\d)/gi;
  while ((m = taxRe.exec(text)) !== null) {
    const digits = m[1].replace(/\s+/g, '');
    if (digits.length === 11) {
      add('taxId', 'Steuer-ID', m[1].trim(), maskVal(digits, 2, 3));
    }
  }

  // 3) Email
  const emailRe = /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
  while ((m = emailRe.exec(text)) !== null) {
    add('email', 'Email', m[1], maskVal(m[1], 3, 6));
  }

  // 4) Phone numbers (+49, +381, +387, +385, 01xx)
  const phoneRe = /(?:\+(?:49|43|41|381|387|385|386)|01[567]\d)[\s./-]?(?:\d[\s./-]?){6,11}\d/g;
  while ((m = phoneRe.exec(text)) !== null) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 9 && digits.length <= 15) {
      add('phone', 'Phone', m[0].trim(), maskVal(m[0].trim(), 4, 3));
    }
  }

  // 5) German street + house number
  const addrRe = /\b([A-ZÄÖÜ][a-zäöüß-]+(?:straße|strasse|str\.|weg|platz|allee|gasse)\s+\d+[a-zA-Z]?)\b/gi;
  while ((m = addrRe.exec(text)) !== null) {
    add('address', 'Address', m[1].trim(), maskVal(m[1].trim(), 5, 2));
  }

  return findings;
}

/**
 * v7.0: Auto-redacts IBAN, German Steuer-ID (11 digits), email addresses, and phone numbers
 * into [IBAN], [STEUER-ID], [EMAIL], [PHONE] before sending text to an online AI provider.
 */
export function redactPiiText(text: string): RedactPiiResult {
  const counts = { iban: 0, steuerId: 0, email: 0, phone: 0 };
  if (!text) return { redacted: '', count: 0, counts };

  let out = text;

  // 1) IBAN
  out = out.replace(/\b([A-Z]{2}\d{2}(?:[\s-]?[0-9A-Z]{4}){3,7}(?:[\s-]?[0-9A-Z]{1,4})?)\b/g, (full) => {
    const compact = full.replace(/[\s-]+/g, '');
    if (compact.length >= 15 && compact.length <= 34 && /\d{8}/.test(compact)) {
      counts.iban++;
      return '[IBAN]';
    }
    return full;
  });

  // 2) German Steuer-ID (11 digits, either labelled or standalone 2+3+3+3 / 11 digits)
  out = out.replace(
    /((?:steuer[\s-]*id(?:entifikationsnummer)?|idnr\.?|tin|poreski\s*id)[^\d]{0,20})(\d[\d\s]{9,13}\d)/gi,
    (full, prefix, num) => {
      const digits = String(num).replace(/\s+/g, '');
      if (digits.length === 11) {
        counts.steuerId++;
        return prefix + '[STEUER-ID]';
      }
      return full;
    },
  );
  // Standalone 11-digit German Steuer-ID format (e.g. 28 078 436 594 or 28078436594)
  out = out.replace(/\b(\d{2}\s\d{3}\s\d{3}\s\d{3})\b/g, () => {
    counts.steuerId++;
    return '[STEUER-ID]';
  });

  // 3) Email
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, () => {
    counts.email++;
    return '[EMAIL]';
  });

  // 4) Phone numbers
  out = out.replace(/(?:\+(?:49|43|41|381|387|385|386)|01[567]\d)[\s./-]?(?:\d[\s./-]?){6,11}\d/g, (full) => {
    const digits = full.replace(/\D/g, '');
    if (digits.length >= 9 && digits.length <= 15) {
      counts.phone++;
      return '[PHONE]';
    }
    return full;
  });

  const count = counts.iban + counts.steuerId + counts.email + counts.phone;
  return { redacted: out, count, counts };
}

/**
 * Checks document text for sensitive personal data before sharing/exporting.
 */
export function confirmShareWithPiiCheck(
  text: string,
  cbs: {
    onRedact?: () => void;
    onCleanShare?: () => void;
    onContinue: () => void;
  },
): void {
  const findings = scanPii(text);
  if (!findings.length) {
    cbs.onContinue();
    return;
  }

  const list = h('div', { class: 'stack' },
    ...findings.slice(0, 10).map(f =>
      h('div', { class: 'einvoice-row' },
        h('span', {}, '⚠️ ' + kindLabel(f)),
        h('code', {}, f.masked),
      ),
    ),
  );

  const actions = h('div', { class: 'row wrap end' });
  const m = modal('🛡️ ' + t7('aiMaskDetected') + ' (' + findings.length + ')', h('div', { class: 'stack', 'data-testid': 'pii-warning-modal' },
    list,
    actions,
  ));

  if (cbs.onRedact) {
    actions.appendChild(h('button', { class: 'btn primary', 'data-testid': 'pii-redact-btn', onclick: () => { m.close(); cbs.onRedact!(); } }, '⬛ Redact'));
  }
  if (cbs.onCleanShare) {
    actions.appendChild(h('button', { class: 'btn', 'data-testid': 'pii-clean-btn', onclick: () => { m.close(); cbs.onCleanShare!(); } }, t7('shareCleanTitle')));
  }
  actions.appendChild(h('button', { class: 'btn', 'data-testid': 'pii-continue-btn', onclick: () => { m.close(); cbs.onContinue(); } }, 'OK'));
}


/** Own profile values (name, street, birth date ...) that must not leave the device either. */
function profileSecrets(): string[] {
  try {
    const p = loadFormsProfile(); // also works for the encrypted profile while the vault is unlocked
    return [p.fullName, p.street, p.city, p.dob, p.taxId, p.iban].map(x => (x ?? '').trim()).filter(v => v.length >= 5);
  } catch { return []; }
}
const PLZ_RE = /\b\d{5}\s+[A-ZÄÖÜ][a-zäöüß]{2,}(?:-[A-ZÄÖÜ][a-zäöüß]+)?/g;
/** v7.1: redactPiiText plus postal addresses and the user's own profile data. Used before every online AI request. */
export function redactForAi(text: string, secrets: string[] = profileSecrets()): RedactPiiResult & { other: number } {
  let other = 0;
  let src = text || '';
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) if (src.includes(s)) { other += src.split(s).length - 1; src = src.split(s).join('[PERSONAL]'); }
  const r = redactPiiText(src);
  let out = r.redacted;
  for (const f of scanPii(out)) if (f.kind === 'address') { out = out.split(f.raw).join('[ADDRESS]'); other++; }
  out = out.replace(PLZ_RE, () => { other++; return '[ADDRESS]'; });
  return { ...r, redacted: out, count: r.count + other, other };
}
/** Masks personal data with numbered marks that survive a translation, so the values can be put back locally. */
export function maskForRoundTrip(text: string, secrets: string[] = profileSecrets()): { masked: string; restore: (s: string) => string; count: number } {
  const vals = [...secrets, ...scanPii(text).map(f => f.raw), ...(text.match(PLZ_RE) ?? [])].filter((v, i, a) => v && text.includes(v) && a.indexOf(v) === i).sort((a, b) => b.length - a.length);
  let masked = text;
  const used: string[] = [];
  for (const v of vals) if (masked.includes(v)) { used.push(v); masked = masked.split(v).join('⟦' + used.length + '⟧'); }
  return { masked, count: used.length, restore: s => s.replace(/⟦\s*(\d+)\s*⟧/g, (m, n) => used[Number(n) - 1] ?? m) };
}
