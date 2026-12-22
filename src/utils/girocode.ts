// GiroCode (EPC069-12 SEPA QR Code) Generator & Scanner (100% offline).
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { copyTextToClipboard } from '../android';
import { h, modal, pickFile, readAsDataURL, toast } from '../ui';
import { download } from '../share';

export interface GiroCodeData {
  name: string;
  iban: string;
  bic?: string;
  amount?: string;    // e.g. "149.90" or "149,90"
  reference?: string; // structured creditor reference (RF...)
  purpose?: string;   // unstructured remittance text (Verwendungszweck)
}

export function normalizeIban(iban: string): string {
  return (iban || '').replace(/\s+/g, '').toUpperCase();
}

export function normalizeAmount(amount?: string): string {
  if (!amount) return '';
  const cleaned = amount.replace(/[^0-9.,]/g, '').replace(',', '.');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return '';
  return 'EUR' + num.toFixed(2);
}

/** Builds a standards-compliant EPC069-12 GiroCode payload string. */
export function buildEpcPayload(data: GiroCodeData): string {
  const iban = normalizeIban(data.iban);
  if (!iban || iban.length < 15) throw new Error('Unesi ispravan IBAN.');
  const name = (data.name || '').trim().slice(0, 70);
  if (!name) throw new Error('Unesi naziv primaoca.');
  const bic = (data.bic || '').replace(/\s+/g, '').toUpperCase().slice(0, 11);
  const amt = normalizeAmount(data.amount);
  const ref = (data.reference || '').trim().slice(0, 35);
  const purpose = (data.purpose || '').trim().slice(0, 140);

  return [
    'BCD',
    '002',
    '1',
    'SCT',
    bic,
    name,
    iban,
    amt,
    '',
    ref,
    purpose,
  ].join('\n');
}

/** Parses an EPC069-12 GiroCode QR payload into structured payment fields. */
export function parseEpcPayload(raw: string): GiroCodeData | null {
  if (!raw) return null;
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  if (lines[0]?.trim() !== 'BCD' || lines[3]?.trim() !== 'SCT') return null;
  const bic = (lines[4] || '').trim();
  const name = (lines[5] || '').trim();
  const iban = normalizeIban(lines[6] || '');
  if (!name || !iban) return null;
  const rawAmt = (lines[7] || '').trim();
  const amount = rawAmt.startsWith('EUR') ? rawAmt.slice(3) : rawAmt;
  const reference = (lines[9] || '').trim();
  const purpose = (lines[10] || '').trim();
  return { name, iban, bic: bic || undefined, amount: amount || undefined, reference: reference || undefined, purpose: purpose || undefined };
}

/** Renders an EPC069-12 GiroCode as a crisp PNG data URL. */
export async function generateGiroCodeDataUrl(data: GiroCodeData, size = 320): Promise<string> {
  const payload = buildEpcPayload(data);
  return QRCode.toDataURL(payload, { errorCorrectionLevel: 'M', width: size, margin: 2 });
}

/** Decodes a GiroCode QR from raw RGBA ImageData (e.g. from canvas/photo/PDF page). */
export function scanGiroCodeFromImageData(img: { data: Uint8ClampedArray; width: number; height: number }): GiroCodeData | null {
  const code = jsQR(img.data, img.width, img.height);
  if (!code?.data) return null;
  return parseEpcPayload(code.data);
}

/** Opens the GiroCode Generator & Scanner modal. */
export function openGiroCodeModal(
  initial: Partial<GiroCodeData> = {},
  onInsertQr?: (dataUrl: string, data: GiroCodeData) => void,
) {
  let tab: 'create' | 'scan' = 'create';
  const body = h('div', { class: 'stack' });
  const m = modal('💳 GiroCode (SEPA QR plaćanje)', body, { wide: true });

  const nameIn = h('input', { class: 'input', type: 'text', value: initial.name || '', placeholder: 'Naziv primaoca / firme', 'data-testid': 'giro-name' }) as HTMLInputElement;
  const ibanIn = h('input', { class: 'input', type: 'text', value: initial.iban || '', placeholder: 'DE89 3704 0044 0532 0130 00', 'data-testid': 'giro-iban' }) as HTMLInputElement;
  const bicIn = h('input', { class: 'input', type: 'text', value: initial.bic || '', placeholder: 'Opciono (npr. COBADEFFXXX)' }) as HTMLInputElement;
  const amtIn = h('input', { class: 'input', type: 'text', value: initial.amount || '', placeholder: 'npr. 149.90', 'data-testid': 'giro-amount' }) as HTMLInputElement;
  const purpIn = h('input', { class: 'input', type: 'text', value: initial.purpose || '', placeholder: 'Svrha uplate / Broj računa', 'data-testid': 'giro-purpose' }) as HTMLInputElement;

  const qrPreview = h('div', { class: 'giro-preview' });
  const scanOut = h('div', { class: 'stack' });
  let lastDataUrl = '';
  let lastData: GiroCodeData | null = null;

  async function renderQr() {
    qrPreview.replaceChildren();
    try {
      const data: GiroCodeData = {
        name: nameIn.value.trim(),
        iban: ibanIn.value.trim(),
        bic: bicIn.value.trim() || undefined,
        amount: amtIn.value.trim() || undefined,
        purpose: purpIn.value.trim() || undefined,
      };
      const url = await generateGiroCodeDataUrl(data, 280);
      lastDataUrl = url;
      lastData = data;
      const img = h('img', { src: url, alt: 'GiroCode QR', style: { width: '210px', height: '210px', borderRadius: '8px', background: '#fff', padding: '6px' } });
      const btns = h('div', { class: 'row wrap' },
        h('button', { class: 'btn', onclick: async () => {
          const res = await fetch(url);
          download(await res.blob(), 'girocode-' + normalizeIban(data.iban).slice(-6) + '.png');
          toast('GiroCode PNG sačuvan ✓');
        } }, '⬇️ Sačuvaj PNG'),
      );
      if (onInsertQr) {
        btns.prepend(h('button', { class: 'btn primary', 'data-testid': 'giro-insert-btn', onclick: () => {
          onInsertQr(lastDataUrl, lastData!);
          m.close();
        } }, '➕ Ubaci u dokument / fakturu'));
      }
      qrPreview.append(img, btns);
    } catch (e) {
      qrPreview.append(h('p', { class: 'error' }, (e as Error).message));
    }
  }

  async function scanImageFile(file: File) {
    scanOut.replaceChildren(h('p', { class: 'muted' }, 'Čitam QR kod…'));
    try {
      const url = await readAsDataURL(file);
      const img = new Image();
      await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = rej; img.src = url; });
      const c = document.createElement('canvas');
      const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      const ctx = c.getContext('2d')!;
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const id = ctx.getImageData(0, 0, c.width, c.height);
      const parsed = scanGiroCodeFromImageData(id);
      if (!parsed) {
        scanOut.replaceChildren(h('p', { class: 'error' }, 'Nije pronađen važeći GiroCode (EPC SEPA) QR kod na ovoj slici.'));
        return;
      }
      const copyVal = async (v: string, l: string) => {
        if (await copyTextToClipboard(v)) toast('Kopirano: ' + l, 1800); else toast(l + ': ' + v, 2500);
      };
      scanOut.replaceChildren(
        h('div', { class: 'einvoice-grid' },
          h('div', { class: 'einvoice-row' }, h('span', { class: 'muted' }, 'Primalac'), h('strong', {}, parsed.name)),
          h('div', { class: 'einvoice-row' }, h('span', { class: 'muted' }, 'IBAN'), h('strong', {}, parsed.iban)),
          ...(parsed.bic ? [h('div', { class: 'einvoice-row' }, h('span', { class: 'muted' }, 'BIC'), h('strong', {}, parsed.bic))] : []),
          ...(parsed.amount ? [h('div', { class: 'einvoice-row' }, h('span', { class: 'muted' }, 'Iznos'), h('strong', {}, parsed.amount + ' EUR'))] : []),
          ...(parsed.purpose || parsed.reference ? [h('div', { class: 'einvoice-row' }, h('span', { class: 'muted' }, 'Svrha'), h('strong', {}, parsed.purpose || parsed.reference || ''))] : []),
        ),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn primary', onclick: () => copyVal(parsed.iban, 'IBAN') }, '📋 Kopiraj IBAN'),
          ...(parsed.amount ? [h('button', { class: 'btn', onclick: () => copyVal(parsed.amount!, 'Iznos') }, '📋 Kopiraj iznos')] : []),
          ...(parsed.purpose ? [h('button', { class: 'btn', onclick: () => copyVal(parsed.purpose!, 'Svrha') }, '📋 Kopiraj svrhu')] : []),
        ),
      );
    } catch (e) {
      scanOut.replaceChildren(h('p', { class: 'error' }, 'Greška: ' + (e as Error).message));
    }
  }

  function render() {
    const tabs = h('div', { class: 'row wrap' },
      h('button', { class: 'btn' + (tab === 'create' ? ' primary' : ''), onclick: () => { tab = 'create'; render(); } }, '✨ Napravi GiroCode QR'),
      h('button', { class: 'btn' + (tab === 'scan' ? ' primary' : ''), onclick: () => { tab = 'scan'; render(); } }, '📷 Skeniraj GiroCode QR'),
    );
    if (tab === 'create') {
      body.replaceChildren(
        tabs,
        h('p', { class: 'muted', style: { margin: '0', fontSize: '12px' } }, 'Standardni njemački SEPA QR kod (EPC069-12) koji svaka bankarska aplikacija (DKB, Sparkasse, ING…) odmah očitava.'),
        h('label', { class: 'field' }, h('span', {}, 'Primalac'), nameIn),
        h('label', { class: 'field' }, h('span', {}, 'IBAN'), ibanIn),
        h('div', { class: 'row wrap' },
          h('label', { class: 'field', style: { flex: '1' } }, h('span', {}, 'Iznos (EUR)'), amtIn),
          h('label', { class: 'field', style: { flex: '1' } }, h('span', {}, 'BIC (opciono)'), bicIn),
        ),
        h('label', { class: 'field' }, h('span', {}, 'Svrha uplate / Broj računa'), purpIn),
        h('div', { class: 'row end' },
          h('button', { class: 'btn primary', 'data-testid': 'giro-gen-btn', onclick: () => renderQr() }, 'Generiši QR kod'),
        ),
        qrPreview,
      );
      if (initial.iban && initial.name) renderQr();
    } else {
      body.replaceChildren(
        tabs,
        h('p', { class: 'muted', style: { margin: '0', fontSize: '12px' } }, 'Izaberi fotografiju računa ili snimak ekrana sa GiroCode QR kodom — očitavanje radi 100% offline.'),
        h('button', { class: 'btn primary', onclick: async () => {
          const files = await pickFile('image/*', false);
          if (files[0]) await scanImageFile(files[0]);
        } }, '📷 Izaberi sliku / fotografiši QR kod'),
        scanOut,
      );
    }
  }
  render();
}
