import { download } from '../share';
import { printDocument } from '../android';
import { t7 } from '../i18n7';
import { getLang } from '../i18n';

const BILL_CAT_EN: Record<string, string> = {
  'Struja': 'Electricity', 'Internet/Telefon': 'Internet / Phone', 'Kirija': 'Rent',
  'Osiguranje': 'Insurance', 'Zdravlje': 'Health', 'Ostalo': 'Other',
};
const BILL_CAT_DE: Record<string, string> = {
  'Struja': 'Strom', 'Internet/Telefon': 'Internet / Telefon', 'Kirija': 'Miete',
  'Osiguranje': 'Versicherung', 'Zdravlje': 'Gesundheit', 'Ostalo': 'Sonstiges',
};
function trBillCat(c: string): string {
  const l = getLang();
  if (l === 'de') return BILL_CAT_DE[c] || c;
  if (l === 'sr' || l === 'sr-Cyrl' || l === 'bs' || l === 'hr') return c;
  return BILL_CAT_EN[c] || c;
}
// Računi kroz vrijeme (Bills & Cost Tracker with price-hike alerts) + 3-level Duplicate/Similar Document Detector.
import { h, modal, toast, confirmBox } from '../ui';
import { listRecent, getData, deleteDoc } from '../store';
import { moveToTrash } from './versions';
import { removeFromSearchIndex } from './searchIndex';

export const BILLS_STORAGE_KEY = 'ds_bills_v1';

export const BILL_CATEGORIES = [
  'Struja',
  'Internet/Telefon',
  'Kirija',
  'Osiguranje',
  'Zdravlje',
  'Ostalo',
] as const;

export type BillCategory = typeof BILL_CATEGORIES[number];

export const TAX_CATEGORIES = [
  'Werbungskosten',
  'Sonderausgaben',
  'Haushaltsnahe Dienstleistungen',
  'Sonstiges',
] as const;
export type TaxCategory = typeof TAX_CATEGORIES[number];

export interface SubscriptionSummary {
  vendor: string;
  count: number;
  avgEur: number;
  estMonthlyEur: number;
  estYearlyEur: number;
  lastDateISO: string;
}

export interface BillEntry {
  id: string;
  vendor: string;
  category: BillCategory;
  dateISO: string;
  amountEur: number;
  dueDateISO?: string;
  paid: boolean;
  docId?: string;
  note?: string;
  taxCategory?: TaxCategory;
  createdAt: number;
}

export interface VendorSummary {
  vendor: string;
  count: number;
  totalEur: number;
  latestEur: number;
  previousEur: number | null;
  pctChange: number | null;
  priceHikeAlert: boolean;
  entries: BillEntry[];
}

export function loadBills(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): BillEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(BILLS_STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

export function saveBills(
  bills: BillEntry[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  if (!storage) return;
  try { storage.setItem(BILLS_STORAGE_KEY, JSON.stringify(bills)); } catch { /* quota */ }
}

/** Always initializes paid=false unless user explicitly passes paid=true (never auto-marks paid). */
export function addBill(
  input: Omit<BillEntry, 'id' | 'createdAt' | 'paid'> & { paid?: boolean },
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): BillEntry {
  const bills = loadBills(storage);
  const entry: BillEntry = {
    id: 'b_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    vendor: input.vendor.trim() || 'Dobavljač',
    category: input.category,
    dateISO: input.dateISO,
    amountEur: Math.round(input.amountEur * 100) / 100,
    dueDateISO: input.dueDateISO || undefined,
    paid: Boolean(input.paid),
    docId: input.docId,
    note: input.note?.trim() || undefined,
    taxCategory: input.taxCategory,
    createdAt: Date.now(),
  };
  bills.unshift(entry);
  saveBills(bills, storage);
  return entry;
}

export function toggleBillPaid(
  id: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): BillEntry | null {
  const bills = loadBills(storage);
  const found = bills.find(b => b.id === id);
  if (!found) return null;
  found.paid = !found.paid;
  saveBills(bills, storage);
  return found;
}

export function deleteBill(
  id: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  saveBills(loadBills(storage).filter(b => b.id !== id), storage);
}

export function analyzeVendorHistory(bills: BillEntry[]): VendorSummary[] {
  const groups = new Map<string, BillEntry[]>();
  for (const b of bills) {
    const key = b.vendor.trim().toLowerCase();
    const arr = groups.get(key) || [];
    arr.push(b);
    groups.set(key, arr);
  }

  const out: VendorSummary[] = [];
  for (const entries of groups.values()) {
    const sorted = [...entries].sort((a, b) => a.dateISO.localeCompare(b.dateISO));
    const latest = sorted[sorted.length - 1];
    const prev = sorted.length >= 2 ? sorted[sorted.length - 2] : null;
    const pctChange = prev && prev.amountEur > 0
      ? Math.round(((latest.amountEur - prev.amountEur) / prev.amountEur) * 1000) / 10
      : null;
    const totalEur = Math.round(sorted.reduce((s, e) => s + e.amountEur, 0) * 100) / 100;
    out.push({
      vendor: latest.vendor,
      count: sorted.length,
      totalEur,
      latestEur: latest.amountEur,
      previousEur: prev ? prev.amountEur : null,
      pctChange,
      priceHikeAlert: pctChange !== null && pctChange >= 10,
      entries: sorted.reverse(),
    });
  }
  return out.sort((a, b) => b.totalEur - a.totalEur);
}

export function getBillsTotals(bills: BillEntry[], refDate = new Date()) {
  const ym = `${refDate.getFullYear()}-${String(refDate.getMonth() + 1).padStart(2, '0')}`;
  const yr = String(refDate.getFullYear());
  const monthTotal = Math.round(bills.filter(b => b.dateISO.startsWith(ym)).reduce((s, b) => s + b.amountEur, 0) * 100) / 100;
  const yearTotal = Math.round(bills.filter(b => b.dateISO.startsWith(yr)).reduce((s, b) => s + b.amountEur, 0) * 100) / 100;
  const unpaidTotal = Math.round(bills.filter(b => !b.paid).reduce((s, b) => s + b.amountEur, 0) * 100) / 100;
  return { monthTotal, yearTotal, unpaidTotal };
}

// --- 3-Level Duplicate & Similar Document Detector ---

export interface DuplicateCandidate {
  id: string;
  title: string;
  type: string;
  bytes?: Uint8Array;
  text?: string;
  vendor?: string;
  amountEur?: number;
  dateISO?: string;
}

export type DuplicateLevel = 'exact' | 'same_bill' | 'similar';

export interface DuplicateGroup {
  level: DuplicateLevel;
  label: string;
  score: number;
  items: { id: string; title: string; type: string }[];
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const digest = await crypto.subtle.digest('SHA-256', ab);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  // Fallback FNV-1a hex
  let h1 = 2166136261;
  for (let i = 0; i < bytes.length; i++) { h1 ^= bytes[i]; h1 = Math.imul(h1, 16777619); }
  return (h1 >>> 0).toString(16);
}

function tokenize(str: string): Set<string> {
  const words = str.toLowerCase().match(/\p{L}{3,}|\d{3,}/gu) || [];
  return new Set(words);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

export async function findDuplicateDocuments(docs: DuplicateCandidate[]): Promise<DuplicateGroup[]> {
  const groups: DuplicateGroup[] = [];
  const paired = new Set<string>();

  // Level 1: Exact SHA-256 hash match
  const hashMap = new Map<string, DuplicateCandidate[]>();
  for (const d of docs) {
    if (!d.bytes || d.bytes.length === 0) continue;
    const hHex = await sha256Hex(d.bytes);
    const arr = hashMap.get(hHex) || [];
    arr.push(d);
    hashMap.set(hHex, arr);
  }
  for (const arr of hashMap.values()) {
    if (arr.length >= 2) {
      groups.push({
        level: 'exact',
        label: 'Identičan fajl (SHA-256)',
        score: 1,
        items: arr.map(x => ({ id: x.id, title: x.title, type: x.type })),
      });
      for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) paired.add([arr[i].id, arr[j].id].sort().join('|'));
      }
    }
  }

  // Level 2: Same vendor + amount + date
  const billMap = new Map<string, DuplicateCandidate[]>();
  for (const d of docs) {
    if (!d.vendor || !d.amountEur || !d.dateISO) continue;
    const key = `${d.vendor.trim().toLowerCase()}|${d.amountEur.toFixed(2)}|${d.dateISO}`;
    const arr = billMap.get(key) || [];
    arr.push(d);
    billMap.set(key, arr);
  }
  for (const arr of billMap.values()) {
    if (arr.length >= 2) {
      const k = [arr[0].id, arr[1].id].sort().join('|');
      if (!paired.has(k)) {
        groups.push({
          level: 'same_bill',
          label: 'Isti dokument (isti dobavljač, iznos i datum)',
          score: 0.95,
          items: arr.map(x => ({ id: x.id, title: x.title, type: x.type })),
        });
        paired.add(k);
      }
    }
  }

  // Level 3: High title/text Jaccard similarity (>= 0.65)
  const tokMap = docs.map(d => ({ d, tok: tokenize(d.title + ' ' + (d.text || '')) }));
  for (let i = 0; i < tokMap.length; i++) {
    for (let j = i + 1; j < tokMap.length; j++) {
      const pairKey = [tokMap[i].d.id, tokMap[j].d.id].sort().join('|');
      if (paired.has(pairKey)) continue;
      const sim = jaccard(tokMap[i].tok, tokMap[j].tok);
      if (sim >= 0.65) {
        groups.push({
          level: 'similar',
          label: `Sličan dokument (${Math.round(sim * 100)}% podudaranje)`,
          score: Math.round(sim * 100) / 100,
          items: [
            { id: tokMap[i].d.id, title: tokMap[i].d.title, type: tokMap[i].d.type },
            { id: tokMap[j].d.id, title: tokMap[j].d.title, type: tokMap[j].d.type },
          ],
        });
        paired.add(pairKey);
      }
    }
  }

  return groups;
}

/** Detects recurring subscriptions (2+ bills from the same vendor with amounts within ±15% of their average). */
export function detectSubscriptions(bills: BillEntry[]): SubscriptionSummary[] {
  const byVendor = new Map<string, BillEntry[]>();
  for (const b of bills) {
    const key = b.vendor.trim().toLowerCase();
    if (!key) continue;
    const arr = byVendor.get(key) || [];
    arr.push(b);
    byVendor.set(key, arr);
  }
  const subs: SubscriptionSummary[] = [];
  for (const entries of byVendor.values()) {
    if (entries.length < 2) continue;
    const avg = entries.reduce((s, e) => s + e.amountEur, 0) / entries.length;
    if (avg <= 0) continue;
    const consistent = entries.every(e => Math.abs(e.amountEur - avg) / avg <= 0.15);
    if (!consistent) continue;
    const sorted = [...entries].sort((a, b) => b.dateISO.localeCompare(a.dateISO));
    const avgRounded = Math.round(avg * 100) / 100;
    subs.push({
      vendor: sorted[0].vendor,
      count: entries.length,
      avgEur: avgRounded,
      estMonthlyEur: avgRounded,
      estYearlyEur: Math.round(avgRounded * 12 * 100) / 100,
      lastDateISO: sorted[0].dateISO,
    });
  }
  return subs.sort((a, b) => b.estYearlyEur - a.estYearlyEur);
}

export function groupBillsByTaxCategory(bills: BillEntry[]): Record<TaxCategory, { count: number; totalEur: number; entries: BillEntry[] }> {
  const res: Record<TaxCategory, { count: number; totalEur: number; entries: BillEntry[] }> = {
    Werbungskosten: { count: 0, totalEur: 0, entries: [] },
    Sonderausgaben: { count: 0, totalEur: 0, entries: [] },
    'Haushaltsnahe Dienstleistungen': { count: 0, totalEur: 0, entries: [] },
    Sonstiges: { count: 0, totalEur: 0, entries: [] },
  };
  for (const b of bills) {
    const cat: TaxCategory = b.taxCategory && TAX_CATEGORIES.includes(b.taxCategory) ? b.taxCategory : 'Sonstiges';
    res[cat].count++;
    res[cat].totalEur = Math.round((res[cat].totalEur + b.amountEur) * 100) / 100;
    res[cat].entries.push(b);
  }
  return res;
}

export function exportBillsToCsv(bills: BillEntry[]): string {
  const esc = (v: string | number | boolean | undefined) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const rows = [['Date', 'Vendor', 'Category', 'TaxCategory', 'AmountEUR', 'Paid', 'Note'].join(',')];
  for (const b of bills) {
    rows.push([esc(b.dateISO), esc(b.vendor), esc(b.category), esc(b.taxCategory || 'Sonstiges'), esc(b.amountEur.toFixed(2)), esc(b.paid ? 'YES' : 'NO'), esc(b.note || '')].join(','));
  }
  return rows.join('\n');
}

export function exportTaxSummaryCsv(bills: BillEntry[]): string {
  const grouped = groupBillsByTaxCategory(bills);
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const rows = [['TaxCategory', 'BillCount', 'TotalEUR'].join(',')];
  for (const cat of TAX_CATEGORIES) {
    rows.push([esc(cat), esc(grouped[cat].count), esc(grouped[cat].totalEur.toFixed(2))].join(','));
  }
  return rows.join('\n');
}

export async function openBillsTrackerModal(onChanged?: () => void) {
  let tab: 'bills' | 'subs' | 'tax' | 'dups' = 'bills';
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'bills-tracker-modal' });
  const tabsEl = h('div', { class: 'v6-tabs' });
  const bodyEl = h('div', { class: 'v6-list' });

  const vendorIn = h('input', { class: 'v6-input', placeholder: t7('billsVendor'), 'data-testid': 'bill-vendor-in' }) as HTMLInputElement;
  const amountIn = h('input', { class: 'v6-input', type: 'number', step: '0.01', placeholder: t7('billsAmount'), 'data-testid': 'bill-amount-in' }) as HTMLInputElement;
  const dateIn = h('input', { class: 'v6-input', type: 'date', value: new Date().toISOString().slice(0, 10), 'data-testid': 'bill-date-in' }) as HTMLInputElement;
  const catSel = h('select', { class: 'tts-select', 'data-testid': 'bill-cat-sel' },
    ...BILL_CATEGORIES.map(c => h('option', { value: c }, trBillCat(c))),
  ) as HTMLSelectElement;
  const taxSel = h('select', { class: 'tts-select', 'data-testid': 'bill-tax-sel' },
    ...TAX_CATEGORIES.map(c => h('option', { value: c }, c)),
  ) as HTMLSelectElement;

  const render = async () => {
    const bills = loadBills();
    const subs = detectSubscriptions(bills);
    tabsEl.replaceChildren(
      h('button', { class: 'btn v6-tab' + (tab === 'bills' ? ' primary' : ''), 'data-testid': 'bills-tab-bills', onclick: () => { tab = 'bills'; void render(); } }, `💶 (${bills.length})`),
      h('button', { class: 'btn v6-tab' + (tab === 'subs' ? ' primary' : ''), 'data-testid': 'bills-tab-subs', onclick: () => { tab = 'subs'; void render(); } }, `🔁 (${subs.length})`),
      h('button', { class: 'btn v6-tab' + (tab === 'tax' ? ' primary' : ''), 'data-testid': 'bills-tab-tax', onclick: () => { tab = 'tax'; void render(); } }, '🧾 Steuer'),
      h('button', { class: 'btn v6-tab' + (tab === 'dups' ? ' primary' : ''), 'data-testid': 'bills-tab-dupes', onclick: () => { tab = 'dups'; void render(); } }, t7('billsDupTitle')),
    );

    if (tab === 'dups') {
      const docs = await listRecent();
      const cands: DuplicateCandidate[] = [];
      for (const d of docs) {
        const data = await getData(d.id).catch(() => undefined);
        const bytes: Uint8Array | undefined = data?.bytes instanceof Uint8Array
          ? data.bytes
          : (data?.bytes ? new Uint8Array(data.bytes) : undefined);
        const text = typeof data?.html === 'string' ? data.html.replace(/<[^>]+>/g, ' ') : (typeof data?.text === 'string' ? data.text : '');
        cands.push({ id: d.id, title: d.name, type: d.type, bytes, text });
      }
      const groups = await findDuplicateDocuments(cands);
      if (!groups.length) {
        bodyEl.replaceChildren(h('div', { class: 'v6-alert ok', 'data-testid': 'dupes-empty' }, '✅ ' + t7('billsDupNone')));
      } else {
        bodyEl.replaceChildren(...groups.map(g => h('div', { class: 'v6-card', 'data-testid': 'dupe-group' },
          h('div', { class: 'v6-card-head' },
            h('strong', {}, g.level.toUpperCase()),
            h('span', { class: 'v6-pill warn' }, `${g.items.length}x`),
          ),
          h('small', { class: 'muted' }, g.label),
          ...g.items.map(it => h('div', { class: 'v6-subrow' }, h('span', {}, '📄 ' + it.title), h('small', { class: 'muted' }, it.type.toUpperCase()))),
        )));
      }
      return;
    }

    if (tab === 'subs') {
      const totalMonthly = subs.reduce((s, x) => s + x.estMonthlyEur, 0);
      const totalYearly = subs.reduce((s, x) => s + x.estYearlyEur, 0);
      bodyEl.replaceChildren(
        h('div', { class: 'v6-card', 'data-testid': 'bills-subscriptions-card' },
          h('div', { class: 'v6-card-head' },
            h('strong', {}, t7('billsSubsTitle')),
            h('span', { class: 'v6-pill' }, `${totalMonthly.toFixed(2)} € ${t7('billsSubsPerMonth')} · ${totalYearly.toFixed(2)} € ${t7('billsSubsPerYear')}`),
          ),
          ...(subs.length
            ? subs.map(s => h('div', { class: 'v6-subrow', 'data-testid': 'bill-sub-row' },
                h('span', {}, `🔁 ${s.vendor} (${s.count}x)`),
                h('strong', {}, `${s.estMonthlyEur.toFixed(2)} € ${t7('billsSubsPerMonth')} (${s.estYearlyEur.toFixed(2)} € ${t7('billsSubsPerYear')})`),
              ))
            : [h('p', { class: 'muted' }, t7('billsSubsEmpty'))]),
        ),
      );
      return;
    }

    if (tab === 'tax') {
      const grouped = groupBillsByTaxCategory(bills);
      bodyEl.replaceChildren(
        h('div', { class: 'v6-card', 'data-testid': 'bills-tax-card' },
          h('div', { class: 'v6-card-head' },
            h('strong', {}, t7('billsTaxTitle')),
            h('div', { class: 'row', style: { gap: '6px' } },
              h('button', {
                class: 'btn primary',
                'data-testid': 'bills-tax-csv-btn',
                onclick: () => {
                  const csv = exportTaxSummaryCsv(bills);
                  download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'DocsStudio-Steuererklaerung.csv');
                  toast('CSV ✓');
                },
              }, t7('billsTaxExportCsv')),
              h('button', {
                class: 'btn',
                'data-testid': 'bills-tax-print-btn',
                onclick: () => printDocument('DocsStudio-Steuererklaerung'),
              }, t7('billsTaxPrint')),
            ),
          ),
          ...TAX_CATEGORIES.map(cat => h('div', { class: 'v6-subrow', 'data-testid': 'bill-tax-row' },
            h('span', {}, `${cat} (${grouped[cat].count})`),
            h('strong', {}, `${grouped[cat].totalEur.toFixed(2)} €`),
          )),
        ),
      );
      return;
    }

    const totals = getBillsTotals(bills);
    const vendors = analyzeVendorHistory(bills);

    const kpiRow = h('div', { class: 'v6-kpi-grid' },
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, t7('billsMonthlyTotal')), h('strong', {}, totals.monthTotal.toFixed(2) + ' €')),
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, t7('billsYearlyTotal')), h('strong', {}, totals.yearTotal.toFixed(2) + ' €')),
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, t7('billsUnpaidTotal')), h('strong', {}, totals.unpaidTotal.toFixed(2) + ' €')),
    );

    const addBtn = h('button', {
      class: 'btn primary',
      'data-testid': 'bill-add-btn',
      onclick: () => {
        const v = vendorIn.value.trim();
        const a = parseFloat(amountIn.value);
        if (!v || !Number.isFinite(a) || a <= 0) return;
        addBill({ vendor: v, amountEur: a, dateISO: dateIn.value || new Date().toISOString().slice(0, 10), category: catSel.value as BillCategory, taxCategory: taxSel.value as TaxCategory, paid: false });
        vendorIn.value = '';
        amountIn.value = '';
        toast('✓');
        onChanged?.();
        void render();
      },
    }, t7('billsAddBtn'));

    const csvBtn = h('button', {
      class: 'btn',
      'data-testid': 'bills-export-csv',
      onclick: () => {
        const csv = exportBillsToCsv(bills);
        download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'DocsStudio-Bills.csv');
        toast('CSV ✓');
      },
    }, t7('exportCsv'));

    const formCard = h('div', { class: 'v6-card' },
      h('div', { class: 'v6-card-head' }, h('strong', {}, t7('billsAddBtn')), csvBtn),
      h('div', { class: 'v6-form-grid' }, vendorIn, amountIn, dateIn, catSel, taxSel),
      addBtn,
    );

    const alerts = vendors.filter(v => v.priceHikeAlert).map(v =>
      h('div', { class: 'v6-alert warn', 'data-testid': 'bill-hike-alert' },
        `📈 ${t7('billsPriceJump')} "${v.vendor}": +${v.pctChange}% (${v.previousEur?.toFixed(2)} € → ${v.latestEur.toFixed(2)} €)`,
      ),
    );

    const vendorCards = vendors.map(v => h('div', { class: 'v6-card', 'data-testid': 'bill-vendor-card' },
      h('div', { class: 'v6-card-head' },
        h('strong', {}, `${v.vendor} (${v.count})`),
        h('span', { class: 'v6-pill' },
          `${v.totalEur.toFixed(2)} €` + (v.pctChange !== null ? ` · ${v.pctChange >= 0 ? '+' : ''}${v.pctChange}%` : ''),
        ),
      ),
      ...v.entries.map(e => h('div', { class: 'v6-subrow', 'data-testid': 'bill-entry-row' },
        h('span', {}, `${e.dateISO} · ${trBillCat(e.category)}${e.taxCategory ? ' · ' + e.taxCategory : ''} · ${e.amountEur.toFixed(2)} €`),
        h('div', { class: 'v6-card-actions' },
          h('button', {
            class: 'btn' + (e.paid ? '' : ' primary'),
            'data-testid': 'bill-toggle-paid',
            onclick: () => { toggleBillPaid(e.id); void render(); },
          }, e.paid ? '✅ ' + t7('billsPaid') : '⏳ ' + t7('billsUnpaid')),
          h('button', {
            class: 'btn',
            onclick: () => { deleteBill(e.id); void render(); },
          }, '🗑'),
        ),
      )),
    ));

    bodyEl.replaceChildren(
      kpiRow,
      ...alerts,
      formCard,
      ...(vendorCards.length ? vendorCards : [h('p', { class: 'muted' }, t7('billsEmpty'))]),
    );
  };

  wrap.append(tabsEl, bodyEl);
  modal(t7('billsTitle'), wrap, { wide: true });
  void render();
}
