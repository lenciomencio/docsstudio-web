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

export async function openBillsTrackerModal(onChanged?: () => void) {
  let activeTab: 'bills' | 'dupes' = 'bills';
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'bills-tracker-modal' });
  const tabsEl = h('div', { class: 'v6-tabs' });
  const bodyEl = h('div', { class: 'v6-list' });

  const render = async () => {
    tabsEl.replaceChildren(
      h('button', { class: 'btn v6-tab' + (activeTab === 'bills' ? ' primary' : ''), 'data-testid': 'bills-tab-bills', onclick: () => { activeTab = 'bills'; void render(); } }, '💶 Računi kroz vrijeme'),
      h('button', { class: 'btn v6-tab' + (activeTab === 'dupes' ? ' primary' : ''), 'data-testid': 'bills-tab-dupes', onclick: () => { activeTab = 'dupes'; void render(); } }, '👯 Detekcija duplikata'),
    );

    if (activeTab === 'dupes') {
      bodyEl.replaceChildren(h('p', { class: 'muted' }, 'Skeniram lokalne dokumente (SHA-256 + sadržaj)…'));
      const recent = await listRecent();
      const cands: DuplicateCandidate[] = [];
      for (const m of recent) {
        const data = await getData<any>(m.id).catch(() => undefined);
        let bytes: Uint8Array | undefined;
        let text = '';
        if (data?.srcs?.[0] instanceof Uint8Array) bytes = data.srcs[0];
        else if (typeof data?.html === 'string') {
          text = data.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          bytes = new TextEncoder().encode(data.html);
        }
        cands.push({ id: m.id, title: m.name, type: m.type, bytes, text });
      }
      const dupes = await findDuplicateDocuments(cands);
      if (!dupes.length) {
        bodyEl.replaceChildren(h('div', { class: 'v6-alert ok', 'data-testid': 'dupes-empty' }, '✅ Nisu pronađeni dupli ili skoro isti dokumenti.'));
        return;
      }
      bodyEl.replaceChildren(
        ...dupes.map(g => h('div', { class: 'v6-card', 'data-testid': 'dupe-group' },
          h('strong', {}, '👯 ' + g.label),
          ...g.items.map(it => h('div', { class: 'v6-subrow' },
            h('span', {}, `${it.title} (${it.type.toUpperCase()})`),
            h('button', {
              class: 'btn',
              onclick: async () => {
                if (!await confirmBox('Premjesti u Kantu za smeće', `Premjestiti duplikat "${it.title}" u Kantu za smeće?`)) return;
                const prev = await getData(it.id);
                const meta = recent.find(r => r.id === it.id);
                if (meta) await moveToTrash(meta, prev);
                await deleteDoc(it.id);
                await removeFromSearchIndex(it.id);
                toast('Premješteno u Kantu za smeće ✓');
                onChanged?.();
                void render();
              },
            }, '🗑 U Kantu'),
          )),
        )),
      );
      return;
    }

    // Bills view
    const bills = loadBills();
    const totals = getBillsTotals(bills);
    const vendors = analyzeVendorHistory(bills);

    const kpiRow = h('div', { class: 'v6-kpi-grid' },
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, 'Ovaj mjesec'), h('strong', {}, totals.monthTotal.toFixed(2) + ' €')),
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, 'Ova godina'), h('strong', {}, totals.yearTotal.toFixed(2) + ' €')),
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, 'Neplaćeno'), h('strong', { style: { color: totals.unpaidTotal > 0 ? '#ef4444' : '#16a34a' } }, totals.unpaidTotal.toFixed(2) + ' €')),
    );

    const vendorIn = h('input', { class: 'v6-input', placeholder: 'Dobavljač (npr. MONTANA, Naturstrom, Telekom)', 'data-testid': 'bill-vendor-in' }) as HTMLInputElement;
    const catSel = h('select', { class: 'tts-select', 'data-testid': 'bill-cat-sel' },
      ...BILL_CATEGORIES.map(c => h('option', { value: c }, c)),
    ) as HTMLSelectElement;
    const dateIn = h('input', { class: 'v6-input', type: 'date', value: new Date().toISOString().slice(0, 10), 'data-testid': 'bill-date-in' }) as HTMLInputElement;
    const amtIn = h('input', { class: 'v6-input', type: 'number', step: '0.01', placeholder: 'Iznos (€)', 'data-testid': 'bill-amount-in' }) as HTMLInputElement;
    const addBtn = h('button', {
      class: 'btn primary',
      'data-testid': 'bill-add-btn',
      onclick: () => {
        const amt = parseFloat(amtIn.value.replace(',', '.'));
        if (!vendorIn.value.trim() || !Number.isFinite(amt) || amt <= 0) {
          toast('Unesi dobavljača i ispravan iznos u €.', 2400);
          return;
        }
        addBill({ vendor: vendorIn.value.trim(), category: catSel.value as BillCategory, dateISO: dateIn.value || new Date().toISOString().slice(0, 10), amountEur: amt, paid: false });
        vendorIn.value = ''; amtIn.value = '';
        toast('Račun dodat (status: Neplaćeno) ✓');
        onChanged?.();
        void render();
      },
    }, '➕ Dodaj račun');

    const formCard = h('div', { class: 'v6-card' },
      h('strong', {}, 'Evidentiraj račun (ručno plaćeno / neplaćeno)'),
      h('div', { class: 'v6-form-grid' }, vendorIn, catSel, dateIn, amtIn),
      addBtn,
    );

    const alerts = vendors.filter(v => v.priceHikeAlert).map(v =>
      h('div', { class: 'v6-alert warn', 'data-testid': 'bill-hike-alert' },
        `📈 Skok cijene kod "${v.vendor}": +${v.pctChange}% (${v.previousEur?.toFixed(2)} € → ${v.latestEur.toFixed(2)} €)`,
      ),
    );

    const vendorCards = vendors.map(v => h('div', { class: 'v6-card', 'data-testid': 'bill-vendor-card' },
      h('div', { class: 'v6-card-head' },
        h('strong', {}, `${v.vendor} (${v.count} računa)`),
        h('span', { class: 'v6-pill' },
          `Ukupno ${v.totalEur.toFixed(2)} €` + (v.pctChange !== null ? ` · ${v.pctChange >= 0 ? '+' : ''}${v.pctChange}%` : ''),
        ),
      ),
      ...v.entries.map(e => h('div', { class: 'v6-subrow', 'data-testid': 'bill-entry-row' },
        h('span', {}, `${e.dateISO} · ${e.category} · ${e.amountEur.toFixed(2)} €`),
        h('div', { class: 'v6-card-actions' },
          h('button', {
            class: 'btn' + (e.paid ? '' : ' primary'),
            'data-testid': 'bill-toggle-paid',
            onclick: () => { toggleBillPaid(e.id); void render(); },
          }, e.paid ? '✅ Plaćeno' : '⏳ Neplaćeno'),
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
      ...(vendorCards.length ? vendorCards : [h('p', { class: 'muted' }, 'Još nema unesenih računa. Dodaj prvi račun iznad ili jednim dodirom iz XRechnung / ZUGFeRD e-računa.')]),
    );
  };

  wrap.append(tabsEl, bodyEl);
  modal('💶 Računi kroz vrijeme & Duplikati', wrap, { wide: true });
  void render();
}
