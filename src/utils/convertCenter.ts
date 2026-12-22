// Convert Center (unified offline format converter) + PDF Quality Check / Preflight.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as mammoth from 'mammoth';
import { h, modal, toast, pickFile } from '../ui';
import { download } from '../share';
const saveConverted = (bytes: Uint8Array, filename: string, mime: string) => download(new Blob([bytes as BlobPart], { type: mime }), filename);
import { blocksToDocx, type Block } from '../core/docmodel';
import { fromXlsx, toCsv, toXlsxBytes } from '../core/xlsxio';
import { clusterPdfItemsToGrid, type PdfTextItem } from '../core/pdfconvert';
import { parseEInvoiceXml, openEInvoiceModal } from './einvoice';
import { toWinAnsi } from './behoerden';

// --- PDF Quality Check / Preflight ---

export interface PreflightIssue {
  level: 'ok' | 'warn' | 'error';
  message: string;
  action?: 'clean_meta' | 'run_ocr';
}

export interface PdfPreflightReport {
  pageCount: number;
  blankPages: number[];
  mixedOrientations: boolean;
  orientations: ('portrait' | 'landscape')[];
  hasMetadata: boolean;
  metadataFields: string[];
  hasSearchableText: boolean | null;
  issues: PreflightIssue[];
}

export async function runPdfPreflight(
  pdfBytes: Uint8Array,
  extractedTexts?: string[],
): Promise<PdfPreflightReport> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const pageCount = pages.length;
  const blankPages: number[] = [];
  const orientations: ('portrait' | 'landscape')[] = [];

  pages.forEach((p, idx) => {
    const { width, height } = p.getSize();
    const rot = p.getRotation().angle % 360;
    const effW = (rot === 90 || rot === 270) ? height : width;
    const effH = (rot === 90 || rot === 270) ? width : height;
    orientations.push(effW > effH ? 'landscape' : 'portrait');

    const contents = (p.node as any).Contents?.();
    const hasContents = Boolean(contents);
    const txt = extractedTexts?.[idx]?.trim();
    if (!hasContents || (extractedTexts && txt !== undefined && txt.length === 0 && !hasContents)) {
      blankPages.push(idx + 1);
    }
  });

  const mixedOrientations = new Set(orientations).size > 1;
  const metadataFields: string[] = [];
  if (doc.getTitle()) metadataFields.push('Naslov');
  if (doc.getAuthor()) metadataFields.push('Autor');
  if (doc.getCreator()) metadataFields.push('Creator');
  if (doc.getProducer()) metadataFields.push('Producer');
  if (doc.getSubject()) metadataFields.push('Predmet');
  const hasMetadata = metadataFields.length > 0;

  let hasSearchableText: boolean | null = null;
  if (extractedTexts && extractedTexts.length > 0) {
    const totalChars = extractedTexts.reduce((s, t) => s + t.trim().length, 0);
    hasSearchableText = totalChars >= 15;
  }

  const issues: PreflightIssue[] = [];
  issues.push({ level: 'ok', message: `Broj stranica: ${pageCount}` });

  if (blankPages.length > 0) {
    issues.push({ level: 'warn', message: `Pronađene moguće prazne stranice: ${blankPages.join(', ')}` });
  } else {
    issues.push({ level: 'ok', message: 'Nema praznih stranica.' });
  }

  if (mixedOrientations) {
    issues.push({ level: 'warn', message: 'Miješana orijentacija stranica (uspravne i položene stranice u istom PDF-u).' });
  } else {
    issues.push({ level: 'ok', message: `Ujednačena orijentacija (${orientations[0] === 'landscape' ? 'položeno' : 'uspravno'}).` });
  }

  if (hasSearchableText === false) {
    issues.push({ level: 'warn', message: 'PDF nema pretraživ tekstualni sloj (vjerovatno sken) — preporučen offline OCR.', action: 'run_ocr' });
  } else if (hasSearchableText === true) {
    issues.push({ level: 'ok', message: 'PDF sadrži pretraživ tekstualni sloj.' });
  }

  if (hasMetadata) {
    issues.push({ level: 'warn', message: `Prisutni skriveni metapodaci (${metadataFields.join(', ')}) — očisti prije slanja.`, action: 'clean_meta' });
  } else {
    issues.push({ level: 'ok', message: 'Metapodaci su čisti.' });
  }

  return {
    pageCount,
    blankPages,
    mixedOrientations,
    orientations,
    hasMetadata,
    metadataFields,
    hasSearchableText,
    issues,
  };
}

export async function openPdfPreflightModal(
  pdfBytes: Uint8Array,
  docName: string,
  extractedTexts?: string[],
  callbacks?: { onCleanMeta?: () => void; onRunOcr?: () => void },
) {
  const report = await runPdfPreflight(pdfBytes, extractedTexts);
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'pdf-preflight-modal' },
    h('p', { class: 'muted', style: { margin: '0 0 8px' } }, `Offline kontrola kvaliteta za "${docName}" prije slanja ili štampe.`),
    ...report.issues.map(iss => h('div', {
      class: 'v6-alert ' + (iss.level === 'ok' ? 'ok' : 'warn'),
      'data-testid': 'preflight-issue',
    },
      h('span', {}, (iss.level === 'ok' ? '✅ ' : '⚠️ ') + iss.message),
      iss.action === 'clean_meta' && callbacks?.onCleanMeta ? h('button', {
        class: 'btn',
        style: { marginLeft: '8px' },
        onclick: () => { m.close(); callbacks.onCleanMeta!(); },
      }, '🧹 Očisti metapodatke') : null,
      iss.action === 'run_ocr' && callbacks?.onRunOcr ? h('button', {
        class: 'btn',
        style: { marginLeft: '8px' },
        onclick: () => { m.close(); callbacks.onRunOcr!(); },
      }, '🔍 Pokreni OCR') : null,
    )),
  );
  const m = modal('✅ Kontrola kvaliteta PDF-a', wrap, { wide: true });
}

// --- Pure Offline Conversion Helpers ---

export async function textToPdfBytes(text: string, title = 'Dokument'): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([595.28, 841.89]);
  let y = 792;
  page.drawText(toWinAnsi(title), { x: 46, y, size: 14, font: bold, color: rgb(0.08, 0.14, 0.28) });
  y -= 24;

  const paragraphs = toWinAnsi(text).split(/\r?\n/);
  for (const para of paragraphs) {
    const wrapped: string[] = [];
    let rest = para;
    while (rest.length > 88) {
      let cut = rest.lastIndexOf(' ', 88);
      if (cut < 30) cut = 88;
      wrapped.push(rest.slice(0, cut));
      rest = rest.slice(cut).trimStart();
    }
    wrapped.push(rest);
    for (const line of wrapped) {
      if (y < 52) {
        page = doc.addPage([595.28, 841.89]);
        y = 792;
      }
      page.drawText(line, { x: 46, y, size: 10.5, font, color: rgb(0.12, 0.12, 0.12) });
      y -= 15;
    }
  }
  return new Uint8Array(await doc.save());
}

export async function textToDocxBytes(text: string, title = 'Dokument'): Promise<Uint8Array> {
  const blocks: Block[] = text.split(/\r?\n/).map(line => ({
    kind: 'p',
    runs: [{ text: line }],
  }));
  return blocksToDocx(blocks.length ? blocks : [{ kind: 'p', runs: [{ text: '' }] }], title);
}

export function xlsxToCsvBytes(xlsxBytes: Uint8Array): Uint8Array {
  const sheets = fromXlsx(xlsxBytes);
  const csv = sheets.length ? toCsv(sheets[0], sheets) : '';
  return new TextEncoder().encode(csv);
}

export async function einvoiceXmlToPdfBytes(xmlText: string): Promise<Uint8Array> {
  const inv = await parseEInvoiceXml(xmlText);
  if (!inv) return textToPdfBytes(xmlText, 'XML Dokument');
  const lines = [
    `Format: ${inv.standard}`,
    `Broj racuna: ${inv.invoiceNumber || '-'}`,
    `Datum: ${inv.issueDate || '-'} | Rok placanja: ${inv.dueDate || '-'}`,
    `Dobavljac: ${inv.seller.name || '-'}`,
    `Kupac: ${inv.buyer.name || '-'}`,
    `Neto: ${inv.netAmount ?? '-'} ${inv.currency} | PDV: ${inv.taxAmount ?? '-'} ${inv.currency} | Bruto: ${inv.grossAmount ?? '-'} ${inv.currency}`,
    `IBAN: ${inv.iban || '-'} | BIC: ${inv.bic || '-'}`,
    `Svrha uplate: ${inv.paymentReference || '-'}`,
    '',
    'Stavke:',
    ...inv.items.map((it, i) => `${i + 1}. ${it.name} (kol: ${it.qty ?? '-'}) — ${it.total ?? '-'} ${inv.currency}`),
  ];
  return textToPdfBytes(lines.join('\n'), `E-Racun ${inv.invoiceNumber || ''}`);
}

// --- Convert Center UI ---

interface ConvertRoute {
  id: string;
  from: string;
  to: string;
  accept: string;
  multiple?: boolean;
  hint: string;
  run: (files: File[]) => Promise<void>;
}

export function openConvertCenterModal() {
  const routes: ConvertRoute[] = [
    {
      id: 'txt-pdf', from: 'TXT', to: 'PDF', accept: '.txt,text/plain', hint: 'Čist A4 PDF dokument',
      run: async ([f]) => {
        const bytes = await textToPdfBytes(await f.text(), f.name.replace(/\.txt$/i, ''));
        saveConverted(bytes, f.name.replace(/\.txt$/i, '') + '.pdf', 'application/pdf');
      },
    },
    {
      id: 'txt-docx', from: 'TXT', to: 'DOCX', accept: '.txt,text/plain', hint: 'Word dokument za uređivanje',
      run: async ([f]) => {
        const bytes = await textToDocxBytes(await f.text(), f.name.replace(/\.txt$/i, ''));
        saveConverted(bytes, f.name.replace(/\.txt$/i, '') + '.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      },
    },
    {
      id: 'docx-pdf', from: 'DOCX', to: 'PDF', accept: '.docx', hint: 'Offline PDF iz Word dokumenta',
      run: async ([f]) => {
        const res = await mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() });
        const bytes = await textToPdfBytes(res.value || '', f.name.replace(/\.docx$/i, ''));
        saveConverted(bytes, f.name.replace(/\.docx$/i, '') + '.pdf', 'application/pdf');
      },
    },
    {
      id: 'docx-txt', from: 'DOCX', to: 'TXT', accept: '.docx', hint: 'Čist tekst bez formatiranja',
      run: async ([f]) => {
        const res = await mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() });
        saveConverted(new TextEncoder().encode(res.value || ''), f.name.replace(/\.docx$/i, '') + '.txt', 'text/plain');
      },
    },
    {
      id: 'xlsx-csv', from: 'XLSX', to: 'CSV', accept: '.xlsx,.xls', hint: 'Prvi list kao CSV tabela',
      run: async ([f]) => {
        const bytes = xlsxToCsvBytes(new Uint8Array(await f.arrayBuffer()));
        saveConverted(bytes, f.name.replace(/\.xlsx?$/i, '') + '.csv', 'text/csv');
      },
    },
    {
      id: 'xlsx-pdf', from: 'XLSX', to: 'PDF', accept: '.xlsx,.xls', hint: 'Pregled tabele u PDF-u',
      run: async ([f]) => {
        const csv = new TextDecoder().decode(xlsxToCsvBytes(new Uint8Array(await f.arrayBuffer())));
        const bytes = await textToPdfBytes(csv, f.name.replace(/\.xlsx?$/i, ''));
        saveConverted(bytes, f.name.replace(/\.xlsx?$/i, '') + '.pdf', 'application/pdf');
      },
    },
    {
      id: 'img-pdf', from: 'Slike (JPG/PNG)', to: 'PDF', accept: 'image/*', multiple: true, hint: 'Jedna ili više slika u A4 PDF',
      run: async (files) => {
        const doc = await PDFDocument.create();
        for (const f of files) {
          const buf = new Uint8Array(await f.arrayBuffer());
          const img = f.type.includes('png') ? await doc.embedPng(buf) : await doc.embedJpg(buf);
          const p = doc.addPage([595.28, 841.89]);
          const scale = Math.min(520 / img.width, 760 / img.height, 1);
          const w = img.width * scale, hImg = img.height * scale;
          p.drawImage(img, { x: (595.28 - w) / 2, y: (841.89 - hImg) / 2, width: w, height: hImg });
        }
        const out = new Uint8Array(await doc.save());
        download(new Blob([out as BlobPart], { type: 'application/pdf' }), 'Slike_u_PDF.pdf');
      },
    },
    {
      id: 'xml-pdf', from: 'XML (XRechnung)', to: 'Pregled / PDF', accept: '.xml,text/xml,application/xml', hint: 'Čitljiv prikaz i PDF iz njemačkog e-računa',
      run: async ([f]) => {
        const xml = await f.text();
        const inv = await parseEInvoiceXml(xml);
        if (inv) openEInvoiceModal(inv, f.name);
        const bytes = await einvoiceXmlToPdfBytes(xml);
        saveConverted(bytes, f.name.replace(/\.xml$/i, '') + '.pdf', 'application/pdf');
      },
    },
    {
      id: 'pdf-txt', from: 'PDF', to: 'TXT / DOCX / XLSX', accept: '.pdf,application/pdf', hint: 'Izvuci tekst iz PDF-a u TXT, Word ili Excel',
      run: async ([f]) => {
        const pdfjs = await import('pdfjs-dist');
        const bytes = new Uint8Array(await f.arrayBuffer());
        const task = pdfjs.getDocument({ data: bytes });
        const pdf = await task.promise;
        const allLines: string[] = [];
        const items: PdfTextItem[] = [];
        for (let p = 1; p <= pdf.numPages; p++) {
          const page = await pdf.getPage(p);
          const tc = await page.getTextContent();
          const strs: string[] = [];
          for (const it of tc.items as any[]) {
            if (typeof it.str === 'string' && it.str.trim()) {
              strs.push(it.str);
              items.push({ str: it.str, x: it.transform?.[4] || 0, y: it.transform?.[5] || 0, w: it.width || 0, h: it.height || 10 });
            }
          }
          allLines.push(strs.join(' '));
        }
        const plain = allLines.join('\n\n');
        const base = f.name.replace(/\.pdf$/i, '');
        if (items.length > 0 && plain.length < 4000) {
          const sheet = clusterPdfItemsToGrid(items, 'PDF');
          download(new Blob([toXlsxBytes([sheet]) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), base + '.xlsx');
        }
        download(new Blob([new TextEncoder().encode(plain) as BlobPart], { type: 'text/plain' }), base + '.txt');
      },
    },
  ];

  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'convert-center-modal' },
    h('div', { class: 'v6-alert info' }, '🔄 Sve konverzije rade 100% offline na uređaju. Originalni fajl ostaje netaknut. Kod složenog preloma PDF/Word fajlova izgled se može pojednostaviti.'),
    h('div', { class: 'v6-convert-grid' },
      ...routes.map(r => h('button', {
        class: 'v6-convert-card',
        'data-testid': 'convert-' + r.id,
        onclick: async () => {
          const files = await pickFile(r.accept, Boolean(r.multiple));
          if (!files.length) return;
          try {
            await r.run(files);
            toast(`Konverzija ${r.from} → ${r.to} završena ✓`, 2600);
          } catch (e: any) {
            toast('Greška pri konverziji: ' + (e?.message || e), 3200);
          }
        },
      },
        h('strong', {}, `${r.from} → ${r.to}`),
        h('small', { class: 'muted' }, r.hint),
      )),
    ),
  );

  modal('🔄 Convert Center', wrap, { wide: true });
}
