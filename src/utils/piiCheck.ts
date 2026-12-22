// Offline Pre-Share Sensitive Data (PII) Check: warns about IBAN, Steuer-ID, address, email, phone before sharing.
import { h, modal } from '../ui';

export type PiiKind = 'iban' | 'taxId' | 'email' | 'phone' | 'address';

export interface PiiFinding {
  kind: PiiKind;
  label: string;
  masked: string;
  raw: string;
}

function maskVal(val: string, keepStart = 4, keepEnd = 3): string {
  const s = val.trim();
  if (s.length <= keepStart + keepEnd + 2) return s.slice(0, 2) + '••••';
  return s.slice(0, keepStart) + '••••' + s.slice(-keepEnd);
}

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
      add('taxId', 'Steuer-ID / Poreski ID', m[1].trim(), maskVal(digits, 2, 3));
    }
  }

  // 3) Email
  const emailRe = /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
  while ((m = emailRe.exec(text)) !== null) {
    add('email', 'Email adresa', m[1], maskVal(m[1], 3, 6));
  }

  // 4) Phone numbers (+49, +381, +387, +385, 01xx)
  const phoneRe = /(?:\+(?:49|43|41|381|387|385|386)|01[567]\d)[\s./-]?(?:\d[\s./-]?){6,11}\d/g;
  while ((m = phoneRe.exec(text)) !== null) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 9 && digits.length <= 15) {
      add('phone', 'Broj telefona', m[0].trim(), maskVal(m[0].trim(), 4, 3));
    }
  }

  // 5) German postal code + city or Street + house number
  const addrRe = /\b([A-ZÄÖÜ][a-zäöüß-]+(?:straße|strasse|str\.|weg|platz|allee|gasse)\s+\d+[a-zA-Z]?)\b/gi;
  while ((m = addrRe.exec(text)) !== null) {
    add('address', 'Adresa', m[1].trim(), maskVal(m[1].trim(), 5, 2));
  }

  return findings;
}

/**
 * Checks document text for sensitive personal data before sharing/exporting.
 * If findings exist, shows a clear Serbian warning modal with Redact / Clean Share / Continue choices.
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
        h('span', {}, '⚠️ ' + f.label),
        h('code', {}, f.masked),
      ),
    ),
  );

  const actions = h('div', { class: 'row wrap end' });
  const m = modal('🛡️ Provjera osjetljivih podataka prije slanja', h('div', { class: 'stack', 'data-testid': 'pii-warning-modal' },
    h('p', { style: { margin: '0' } }, 'U dokumentu su pronađeni osjetljivi lični podaci (' + findings.length + '). Želiš li da ih zacrniš prije slanja?'),
    list,
    actions,
  ));

  if (cbs.onRedact) {
    actions.appendChild(h('button', { class: 'btn primary', 'data-testid': 'pii-redact-btn', onclick: () => { m.close(); cbs.onRedact!(); } }, '⬛ Zacrni podatke'));
  }
  if (cbs.onCleanShare) {
    actions.appendChild(h('button', { class: 'btn', 'data-testid': 'pii-clean-btn', onclick: () => { m.close(); cbs.onCleanShare!(); } }, '🛡️ Podijeli bez metapodataka'));
  }
  actions.appendChild(h('button', { class: 'btn', 'data-testid': 'pii-continue-btn', onclick: () => { m.close(); cbs.onContinue(); } }, 'Nastavi slanje'));
}
