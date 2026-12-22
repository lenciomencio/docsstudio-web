// Offline German E-Invoice parser: XRechnung (CII & UBL) + ZUGFeRD / Factur-X embedded in PDF.
import { copyTextToClipboard } from '../android';
import { h, modal, toast } from '../ui';
import { exportIcsEvent } from './deadlines';
import { openGiroCodeModal } from './girocode';
import { addBill } from './billsTracker';

export interface EInvoiceParty {
  name: string;
  street?: string;
  postalCode?: string;
  city?: string;
  vatId?: string;
}

export interface EInvoiceLineItem {
  name: string;
  qty?: string;
  unitPrice?: string;
  total?: string;
}

export interface ParsedEInvoice {
  standard: 'XRechnung CII' | 'XRechnung UBL' | 'ZUGFeRD / Factur-X';
  invoiceNumber: string;
  issueDate?: string;   // YYYY-MM-DD
  dueDate?: string;     // YYYY-MM-DD
  currency: string;
  seller: EInvoiceParty;
  buyer: EInvoiceParty;
  netAmount?: string;
  taxAmount?: string;
  grossAmount?: string;
  iban?: string;
  bic?: string;
  paymentReference?: string;
  items: EInvoiceLineItem[];
}

function fmtDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (/^\d{8}$/.test(s)) return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return s;
}

function localName(el: Element): string {
  const n = el.localName || el.nodeName || '';
  const idx = n.indexOf(':');
  return idx >= 0 ? n.slice(idx + 1) : n;
}

function childElements(node: Element | Document): Element[] {
  const out: Element[] = [];
  const children = node.childNodes;
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (c.nodeType === 1) out.push(c as Element);
  }
  return out;
}

function findFirst(root: Element | Document, names: string[]): Element | null {
  const wanted = new Set(names);
  const stack: (Element | Document)[] = [root];
  while (stack.length) {
    const cur = stack.shift()!;
    for (const ch of childElements(cur)) {
      if (wanted.has(localName(ch))) return ch;
      stack.push(ch);
    }
  }
  return null;
}

function findAll(root: Element | Document, name: string): Element[] {
  const out: Element[] = [];
  const stack: (Element | Document)[] = [root];
  while (stack.length) {
    const cur = stack.shift()!;
    for (const ch of childElements(cur)) {
      if (localName(ch) === name) out.push(ch);
      stack.push(ch);
    }
  }
  return out;
}

function textOf(root: Element | Document | null, path: string[]): string | undefined {
  let cur: Element | Document | null = root;
  for (const seg of path) {
    if (!cur) return undefined;
    cur = findFirst(cur, [seg]);
  }
  const t = cur?.textContent?.trim();
  return t || undefined;
}

async function parseXmlDoc(xmlText: string): Promise<Document | null> {
  try {
    if (typeof DOMParser !== 'undefined') {
      const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
      if (doc && doc.documentElement && localName(doc.documentElement) !== 'parsererror') return doc;
    }
  } catch { /* fallback below */ }
  try {
    const xmldom = await import('@xmldom/xmldom');
    const doc = new xmldom.DOMParser().parseFromString(xmlText, 'application/xml');
    if (doc && doc.documentElement) return doc as unknown as Document;
  } catch { /* */ }
  return null;
}

/** Parses an XRechnung / ZUGFeRD / Factur-X XML string (both CII and UBL formats) completely offline. */
export async function parseEInvoiceXml(xmlText: string, fromPdf = false): Promise<ParsedEInvoice | null> {
  if (!xmlText || !xmlText.includes('<')) return null;
  const doc = await parseXmlDoc(xmlText);
  if (!doc || !doc.documentElement) return null;
  const rootName = localName(doc.documentElement);

  if (rootName === 'CrossIndustryInvoice') {
    const exDoc = findFirst(doc, ['ExchangedDocument']);
    const tx = findFirst(doc, ['SupplyChainTradeTransaction']);
    const agr = tx ? findFirst(tx, ['ApplicableHeaderTradeAgreement']) : null;
    const set = tx ? findFirst(tx, ['ApplicableHeaderTradeSettlement']) : null;
    const sum = set ? findFirst(set, ['SpecifiedTradeSettlementHeaderMonetarySummation']) : null;

    const sellerEl = agr ? findFirst(agr, ['SellerTradeParty']) : null;
    const buyerEl = agr ? findFirst(agr, ['BuyerTradeParty']) : null;
    const payMeans = set ? findFirst(set, ['SpecifiedTradeSettlementPaymentMeans']) : null;
    const payTerms = set ? findFirst(set, ['SpecifiedTradePaymentTerms']) : null;

    const items: EInvoiceLineItem[] = tx ? findAll(tx, 'IncludedSupplyChainTradeLineItem').map(li => ({
      name: textOf(li, ['SpecifiedTradeProduct', 'Name']) || 'Stavka',
      qty: textOf(li, ['SpecifiedLineTradeDelivery', 'BilledQuantity']),
      unitPrice: textOf(li, ['SpecifiedLineTradeAgreement', 'NetPriceProductTradePrice', 'ChargeAmount']),
      total: textOf(li, ['SpecifiedLineTradeSettlement', 'SpecifiedTradeSettlementLineMonetarySummation', 'LineTotalAmount']),
    })) : [];

    return {
      standard: fromPdf ? 'ZUGFeRD / Factur-X' : 'XRechnung CII',
      invoiceNumber: textOf(exDoc, ['ID']) || '—',
      issueDate: fmtDate(textOf(exDoc, ['IssueDateTime', 'DateTimeString']) || textOf(exDoc, ['IssueDateTime'])),
      dueDate: fmtDate(textOf(payTerms, ['DueDateDateTime', 'DateTimeString']) || textOf(payTerms, ['DueDateDateTime'])),
      currency: textOf(set, ['InvoiceCurrencyCode']) || 'EUR',
      seller: {
        name: textOf(sellerEl, ['Name']) || '—',
        street: textOf(sellerEl, ['PostalTradeAddress', 'LineOne']),
        postalCode: textOf(sellerEl, ['PostalTradeAddress', 'PostcodeCode']),
        city: textOf(sellerEl, ['PostalTradeAddress', 'CityName']),
        vatId: textOf(sellerEl, ['SpecifiedTaxRegistration', 'ID']),
      },
      buyer: {
        name: textOf(buyerEl, ['Name']) || '—',
        street: textOf(buyerEl, ['PostalTradeAddress', 'LineOne']),
        postalCode: textOf(buyerEl, ['PostalTradeAddress', 'PostcodeCode']),
        city: textOf(buyerEl, ['PostalTradeAddress', 'CityName']),
      },
      netAmount: textOf(sum, ['TaxBasisTotalAmount']) || textOf(sum, ['LineTotalAmount']),
      taxAmount: textOf(sum, ['TaxTotalAmount']),
      grossAmount: textOf(sum, ['DuePayableAmount']) || textOf(sum, ['GrandTotalAmount']),
      iban: textOf(payMeans, ['PayeePartyCreditorFinancialAccount', 'IBANID']),
      bic: textOf(payMeans, ['PayeeSpecifiedCreditorFinancialInstitution', 'BICID']),
      paymentReference: textOf(set, ['PaymentReference']) || textOf(exDoc, ['ID']),
      items,
    };
  }

  if (rootName === 'Invoice' || rootName === 'CreditNote') {
    const sellerEl = findFirst(doc, ['AccountingSupplierParty']);
    const buyerEl = findFirst(doc, ['AccountingCustomerParty']);
    const totalEl = findFirst(doc, ['LegalMonetaryTotal']);
    const taxEl = findFirst(doc, ['TaxTotal']);
    const payEl = findFirst(doc, ['PaymentMeans']);

    const items: EInvoiceLineItem[] = findAll(doc, 'InvoiceLine').map(li => ({
      name: textOf(li, ['Item', 'Name']) || textOf(li, ['Item', 'Description']) || 'Stavka',
      qty: textOf(li, ['InvoicedQuantity']),
      unitPrice: textOf(li, ['Price', 'PriceAmount']),
      total: textOf(li, ['LineExtensionAmount']),
    }));

    return {
      standard: 'XRechnung UBL',
      invoiceNumber: textOf(doc, ['ID']) || '—',
      issueDate: fmtDate(textOf(doc, ['IssueDate'])),
      dueDate: fmtDate(textOf(doc, ['DueDate'])),
      currency: textOf(doc, ['DocumentCurrencyCode']) || 'EUR',
      seller: {
        name: textOf(sellerEl, ['PartyLegalEntity', 'RegistrationName']) || textOf(sellerEl, ['PartyName', 'Name']) || '—',
        street: textOf(sellerEl, ['PostalAddress', 'StreetName']),
        postalCode: textOf(sellerEl, ['PostalAddress', 'PostalZone']),
        city: textOf(sellerEl, ['PostalAddress', 'CityName']),
        vatId: textOf(sellerEl, ['PartyTaxScheme', 'CompanyID']),
      },
      buyer: {
        name: textOf(buyerEl, ['PartyLegalEntity', 'RegistrationName']) || textOf(buyerEl, ['PartyName', 'Name']) || '—',
        street: textOf(buyerEl, ['PostalAddress', 'StreetName']),
        postalCode: textOf(buyerEl, ['PostalAddress', 'PostalZone']),
        city: textOf(buyerEl, ['PostalAddress', 'CityName']),
      },
      netAmount: textOf(totalEl, ['TaxExclusiveAmount']) || textOf(totalEl, ['LineExtensionAmount']),
      taxAmount: textOf(taxEl, ['TaxAmount']),
      grossAmount: textOf(totalEl, ['PayableAmount']) || textOf(totalEl, ['TaxInclusiveAmount']),
      iban: textOf(payEl, ['PayeeFinancialAccount', 'ID']),
      bic: textOf(payEl, ['FinancialInstitutionBranch', 'ID']),
      paymentReference: textOf(payEl, ['PaymentID']) || textOf(doc, ['ID']),
      items,
    };
  }

  return null;
}

/** Extracts an embedded ZUGFeRD / Factur-X XML attachment from a PDF byte buffer if present. */
export async function extractZugferdFromPdf(pdfBytes: Uint8Array): Promise<ParsedEInvoice | null> {
  try {
    const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, decodePDFRawStream } = await import('pdf-lib');
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
    const efTree = names?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
    if (!efTree) return null;

    const specs: any[] = [];
    const walk = (node: any) => {
      if (!(node instanceof PDFDict)) return;
      const arr = node.lookupMaybe(PDFName.of('Names'), PDFArray);
      if (arr) {
        for (let i = 0; i < arr.size(); i += 2) {
          const spec = arr.lookup(i + 1);
          if (spec instanceof PDFDict) specs.push(spec);
        }
      }
      const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
      if (kids) {
        for (let i = 0; i < kids.size(); i++) walk(kids.lookup(i));
      }
    };
    walk(efTree);

    for (const spec of specs) {
      const ef = spec.lookupMaybe(PDFName.of('EF'), PDFDict);
      if (!ef) continue;
      const stream = ef.lookup(PDFName.of('F')) || ef.lookup(PDFName.of('UF'));
      if (stream instanceof PDFRawStream) {
        const rawBytes = decodePDFRawStream(stream).decode();
        const xmlText = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
        if (xmlText.includes('CrossIndustryInvoice') || xmlText.includes(':Invoice') || xmlText.includes('<Invoice')) {
          const parsed = await parseEInvoiceXml(xmlText, true);
          if (parsed) return parsed;
        }
      }
    }
  } catch { /* ignore non-ZUGFeRD PDFs */ }
  return null;
}

/** Displays a clean German/Serbian E-Invoice summary modal with 1-tap Calendar (.ics) and GiroCode QR. */
export function openEInvoiceModal(inv: ParsedEInvoice, docName?: string) {
  const copy = async (val: string, label: string) => {
    if (await copyTextToClipboard(val)) toast('Kopirano: ' + label, 1800);
    else toast(label + ': ' + val, 3000);
  };

  const rows: [string, string | undefined][] = [
    ['Standard', inv.standard],
    ['Broj računa', inv.invoiceNumber],
    ['Datum računa', inv.issueDate],
    ['Rok plaćanja', inv.dueDate],
    ['Dobavljač', [inv.seller.name, inv.seller.street, [inv.seller.postalCode, inv.seller.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')],
    ['Kupac', [inv.buyer.name, inv.buyer.street, [inv.buyer.postalCode, inv.buyer.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')],
    ['Neto iznos', inv.netAmount ? inv.netAmount + ' ' + inv.currency : undefined],
    ['PDV / MwSt', inv.taxAmount ? inv.taxAmount + ' ' + inv.currency : undefined],
    ['Ukupno za uplatu', inv.grossAmount ? inv.grossAmount + ' ' + inv.currency : undefined],
    ['IBAN', inv.iban],
    ['BIC', inv.bic],
    ['Svrha uplate (Verwendungszweck)', inv.paymentReference],
  ];

  const table = h('div', { class: 'einvoice-grid', 'data-testid': 'einvoice-summary' },
    ...rows.filter(([, v]) => v).map(([k, v]) =>
      h('div', { class: 'einvoice-row' },
        h('span', { class: 'muted' }, k),
        h('strong', {}, v!),
      ),
    ),
  );

  const itemsList = inv.items.length ? h('div', { class: 'stack' },
    h('strong', {}, 'Stavke (' + inv.items.length + ')'),
    ...inv.items.slice(0, 20).map(it =>
      h('div', { class: 'einvoice-row' },
        h('span', {}, it.name + (it.qty ? ' × ' + it.qty : '')),
        h('strong', {}, (it.total || it.unitPrice || '') + (it.total || it.unitPrice ? ' ' + inv.currency : '')),
      ),
    ),
  ) : null;

  const actions = h('div', { class: 'row wrap' });
  if (inv.dueDate) {
    actions.appendChild(h('button', {
      class: 'btn primary',
      onclick: () => exportIcsEvent({
        title: 'Plaćanje računa ' + inv.invoiceNumber + ' (' + inv.seller.name + ')',
        dateISO: inv.dueDate!,
        description: 'Iznos: ' + (inv.grossAmount || '') + ' ' + inv.currency + (inv.iban ? '\nIBAN: ' + inv.iban : ''),
        docName: docName || inv.invoiceNumber,
      }),
    }, '📅 Dodaj rok (' + inv.dueDate + ')'));
  }
  if (inv.iban) {
    actions.appendChild(h('button', {
      class: 'btn primary',
      onclick: () => openGiroCodeModal({
        name: inv.seller.name,
        iban: inv.iban!,
        bic: inv.bic || '',
        amount: inv.grossAmount || '',
        purpose: inv.paymentReference || inv.invoiceNumber,
      }),
    }, '💳 Prikaži GiroCode QR'));
    actions.appendChild(h('button', { class: 'btn', onclick: () => copy(inv.iban!, 'IBAN') }, '📋 Kopiraj IBAN'));
  }
  const grossNum = parseFloat((inv.grossAmount || '').replace(',', '.'));
  if (Number.isFinite(grossNum) && grossNum > 0) {
    actions.appendChild(h('button', {
      class: 'btn',
      'data-testid': 'einvoice-save-bill-btn',
      onclick: () => {
        addBill({
          vendor: inv.seller.name || docName || 'Dobavljač',
          category: 'Ostalo',
          dateISO: inv.issueDate || new Date().toISOString().slice(0, 10),
          amountEur: grossNum,
          dueDateISO: inv.dueDate,
          paid: false,
          note: 'E-račun ' + inv.invoiceNumber,
        });
        toast('Sačuvano u Račune kroz vrijeme (Neplaćeno) ✓', 2400);
      },
    }, '💶 Sačuvaj u Račune'));
  }
  if (inv.paymentReference) {
    actions.appendChild(h('button', { class: 'btn', onclick: () => copy(inv.paymentReference!, 'Svrha uplate') }, '📋 Kopiraj svrhu'));
  }

  modal('🧾 E-račun (' + inv.standard + ')', h('div', { class: 'stack' },
    h('p', { class: 'ai-privacy' }, '🔒 E-račun je pročitan 100% offline na uređaju.'),
    table,
    ...(itemsList ? [itemsList] : []),
    actions,
  ), { wide: true });
}
