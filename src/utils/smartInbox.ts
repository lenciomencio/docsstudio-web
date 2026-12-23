// Smart Inbox, Document Statuses, Calendar Reminder Warnings, Unanswered Letter Tracker & Fristen 2.0 Dashboard (100% offline).
import { h, modal, toast, ask } from '../ui';
import { listRecent, getData } from '../store';
import { extractDeadlines, exportIcsEvent } from './deadlines';
import { findLetterDeadline, requestedDocs } from './letterAssist';
import {
  BUNDESLAENDER,
  type BundeslandCode,
  getSelectedBundesland,
  setSelectedBundesland,
  applyBgb193Rollover,
  formatIsoDE,
  addMonthsISO,
} from './holidays';
import { download } from '../share';
import { t7 } from '../i18n7';

export const INBOX_STORAGE_KEY = 'ds_inbox_meta_v1';

export type DocStatus = 'novo' | 'akcija' | 'ceka_odgovor' | 'odgovor_poslat' | 'placeno' | 'u_redu' | 'zavrseno' | 'arhivirano';
export type DeadlineRecurrence = 'none' | 'monthly' | 'quarterly' | 'yearly';

export const DOC_STATUSES: readonly { value: DocStatus; label: string; color: string }[] = [
  { value: 'novo', label: 'Novo', color: '#3b82f6' },
  { value: 'akcija', label: 'Potrebna akcija', color: '#ef4444' },
  { value: 'ceka_odgovor', label: 'Čeka odgovor', color: '#f59e0b' },
  { value: 'odgovor_poslat', label: 'Odgovor poslat', color: '#0d9488' },
  { value: 'placeno', label: 'Plaćeno', color: '#10b981' },
  { value: 'u_redu', label: 'U redu', color: '#16a34a' },
  { value: 'zavrseno', label: 'Završeno', color: '#22c55e' },
  { value: 'arhivirano', label: 'Arhivirano', color: '#64748b' },
];

/** Nothing is left to do for these, so their deadlines no longer count. */
export const SETTLED: readonly DocStatus[] = ['odgovor_poslat', 'placeno', 'u_redu', 'zavrseno', 'arhivirano'];

/** Category badges of the Smart Inbox. */
export const DOC_GROUPS = ['porezi', 'osiguranje', 'racuni', 'posao', 'ugovori', 'bankarstvo', 'behoerden', 'licno', 'ostalo'] as const;
export type DocGroup = typeof DOC_GROUPS[number];

export interface MissingItem { id: string; label: string; done: boolean; linkedDocId?: string }

export type DocCategory =
  | 'Finanzamt'
  | 'Krankenkasse'
  | 'Stromrechnung / Račun'
  | 'Mietvertrag / Ugovor'
  | 'Arbeitsvertrag'
  | 'Mahnung'
  | 'Bankovni izvod'
  | 'Behördenbrief'
  | 'Lični dokument'
  | 'Ostalo';

export interface InboxRecord {
  docId: string;
  title: string;
  category: DocCategory;
  sender: string;
  amountEur?: number;
  deadlineISO?: string;
  deadlineLabel?: string;
  status: DocStatus;
  calendarAdded?: boolean;
  replySentAt?: number;
  caseName?: string;
  suggestedAction: string;
  updatedAt: number;
  /** Badge chosen by hand; without it the badge follows the category */
  group?: DocGroup;
  /** Set by hand: automatic recognition must not overwrite them */
  statusUser?: boolean;
  deadlineUser?: boolean;
  /** When the document was marked as done, paid or answered */
  completedAt?: number;
  /** Documents the letter asks for */
  missing?: MissingItem[];
  /** v7.0: Recurring deadline cadence */
  recurrence?: DeadlineRecurrence;
  /** v7.0: Wiedervorlage / snooze until ISO date (YYYY-MM-DD) */
  snoozedUntil?: string;
}

export function statusMeta(st: DocStatus) {
  const base = DOC_STATUSES.find(s => s.value === st) || DOC_STATUSES[0];
  return { ...base, label: t7(('status_' + base.value) as 'status_novo') };
}

function parseEurAmount(text: string): number | undefined {
  const m = text.match(/(?:gesamtbetrag|endbetrag|zahlbetrag|betrag|summe|ukupno|iznos|fällig|zahlen sie)[^\n\d]{0,30}(\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2}))\s*(?:€|EUR)?/i)
    || text.match(/(\d{1,3}(?:\.\d{3})*,\d{2})\s*(?:€|EUR)/i)
    || text.match(/(?:€|EUR)\s*(\d{1,3}(?:\.\d{3})*,\d{2})/i);
  if (!m) return undefined;
  const raw = m[1].replace(/\./g, '').replace(',', '.');
  const num = parseFloat(raw);
  return Number.isFinite(num) && num > 0 ? Math.round(num * 100) / 100 : undefined;
}

export function classifyDocument(title: string, text: string): Omit<InboxRecord, 'docId' | 'status' | 'updatedAt'> {
  const full = (title + '\n' + text).trim();
  const low = full.toLowerCase();
  const deadlines = extractDeadlines(full);
  // the date right after "bis", "Frist", "zahlbar"; a bare date in the text (the date of the letter) is no deadline
  const exact = findLetterDeadline(full);
  const firstDl = exact ? { dateISO: exact.iso, label: exact.label } : deadlines.find(d => d.priority === 'high');
  const amountEur = parseEurAmount(full);

  let category: DocCategory = 'Ostalo';
  let sender = '';
  let suggestedAction = 'Pregledaj dokument i po potrebi promijeni status.';

  if (/\bmahnung\b|zahlungsaufforderung|inkasso|opomena/i.test(low)) {
    category = 'Mahnung';
    sender = 'Opomena / Mahnung';
    suggestedAction = 'Hitno provjeri iznos i rok plaćanja i dodaj podsjetnik u kalendar.';
  } else if (/finanzamt|einkommensteuer|steuerbescheid|elster|steuer-?id/i.test(low)) {
    category = 'Finanzamt';
    sender = 'Finanzamt';
    suggestedAction = 'Provjeri rok za odgovor ili uplatu i pripremi priloge u Behörden-Assistentu.';
  } else if (/krankenkasse|\baok\b|\btk\b|techniker|barmer|\bdak\b|ikk|gesundheitskarte/i.test(low)) {
    category = 'Krankenkasse';
    sender = (full.match(/\b(AOK|Techniker Krankenkasse|TK|BARMER|DAK|IKK|Krankenkasse)\b/i)?.[1]) || 'Krankenkasse';
    suggestedAction = 'Provjeri traži li Krankenkasse potvrdu ili dodatni dokument.';
  } else if (/ausländerbehörde|bürgeramt|jobcenter|familienkasse|wohngeldstelle|rundfunkbeitrag|rentenversicherung|agentur für arbeit|amtsgericht|\bzoll\b/i.test(low)) {
    category = 'Behördenbrief';
    sender = (full.match(/(Ausländerbehörde|Bürgeramt|Jobcenter|Familienkasse|Wohngeldstelle|Rundfunkbeitrag|Deutsche Rentenversicherung|Agentur für Arbeit|Amtsgericht|Zoll)/i)?.[1]) || 'Njemačka institucija';
    suggestedAction = 'Otvori Behörden-Assistent za objašnjenje, ček-listu priloga i formalni odgovor.';
  } else if (/arbeitsvertrag|lohnabrechnung|gehaltsabrechnung|entgeltabrechnung|platna lista/i.test(low)) {
    category = 'Arbeitsvertrag';
    sender = 'Poslodavac / Lohnabrechnung';
    suggestedAction = 'Uporedi sate u modulu Radni sati (Arbeitszeit) i sačuvaj u arhivi.';
  } else if (/mietvertrag|nebenkostenabrechnung|mieterhöhung|vermieter|stanarina|kirija/i.test(low)) {
    category = 'Mietvertrag / Ugovor';
    sender = 'Stanodavac / Vermieter';
    suggestedAction = 'Provjeri uslove ugovora, otkazni rok i rok plaćanja.';
  } else if (/kontoauszug|bankovni izvod|\bdkb\b|sparkasse|commerzbank|volksbank|ing-diba/i.test(low)) {
    category = 'Bankovni izvod';
    sender = (full.match(/\b(DKB|Sparkasse|Commerzbank|Volksbank|ING|Deutsche Bank|Western Union)\b/i)?.[1]) || 'Banka';
    suggestedAction = 'Sačuvaj izvod u arhivi ili provjeri uplate.';
  } else if (/strom|naturstrom|montana|vattenfall|telekom|vodafone|o2|rechnung|faktura|račun|zahlbar bis/i.test(low)) {
    category = 'Stromrechnung / Račun';
    sender = (full.match(/\b(MONTANA|Naturstrom|EnBW|Vattenfall|E\.ON|Telekom|Vodafone|O2|1&1|Barkibu|Allianz)\b/i)?.[1]) || 'Dobavljač';
    suggestedAction = amountEur
      ? `Provjeri iznos (${amountEur.toFixed(2)} €), zabilježi u Računima i dodaj rok u kalendar.`
      : 'Provjeri rok plaćanja i dodaj račun u praćenje troškova.';
  } else if (/reisepass|personalausweis|aufenthaltstitel|führerschein|pasoš|lična karta/i.test(low)) {
    category = 'Lični dokument';
    sender = 'Lični dokument';
    suggestedAction = 'Dodaj u Digitalni novčanik sa datumom isteka za 90/60/30-dnevne alarme.';
  }

  return {
    title,
    category,
    sender: sender || category,
    amountEur,
    deadlineISO: firstDl?.dateISO,
    deadlineLabel: firstDl?.label,
    suggestedAction,
  };
}

export function loadInboxMap(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): Record<string, InboxRecord> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(INBOX_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

export function saveInboxMap(
  map: Record<string, InboxRecord>,
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  if (!storage) return;
  try { storage.setItem(INBOX_STORAGE_KEY, JSON.stringify(map)); } catch { /* quota */ }
}

export function upsertInboxFromDoc(
  docId: string,
  title: string,
  text: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): InboxRecord {
  const map = loadInboxMap(storage);
  const existing = map[docId];
  const cls = classifyDocument(title, text);
  const asked = ['Behördenbrief', 'Finanzamt', 'Krankenkasse', 'Mietvertrag / Ugovor', 'Ostalo'].includes(cls.category) ? requestedDocs(text) : [];
  const missing = [...(existing?.missing ?? []), ...asked.filter(a => !existing?.missing?.some(m => m.id === a.id)).map(a => ({ id: a.id, label: a.label, done: false }))];
  const defaultStatus: DocStatus = cls.deadlineISO || cls.category === 'Mahnung' ? 'akcija' : 'novo';
  const keepDeadline = !!existing && (existing.deadlineUser || !text.trim());
  const rec: InboxRecord = {
    ...existing,
    docId,
    title: title || existing?.title || 'Dokument',
    category: cls.category !== 'Ostalo' ? cls.category : (existing?.category || 'Ostalo'),
    sender: cls.sender !== 'Ostalo' ? cls.sender : (existing?.sender || cls.sender),
    amountEur: cls.amountEur ?? existing?.amountEur,
    deadlineISO: keepDeadline ? existing.deadlineISO : cls.deadlineISO,
    deadlineLabel: keepDeadline ? existing.deadlineLabel : cls.deadlineLabel,
    status: existing && (existing.statusUser || existing.status !== 'novo') ? existing.status : defaultStatus,
    missing: missing.length ? missing : undefined,
    calendarAdded: existing?.calendarAdded || false,
    replySentAt: existing?.replySentAt,
    caseName: existing?.caseName,
    suggestedAction: cls.suggestedAction,
    updatedAt: Date.now(),
  };
  map[docId] = rec;
  saveInboxMap(map, storage);
  return rec;
}

export function setDocStatus(
  docId: string,
  status: DocStatus,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): InboxRecord | null {
  const map = loadInboxMap(storage);
  const rec = map[docId];
  if (!rec) return null;
  if (SETTLED.includes(status) && status !== 'arhivirano' && rec.status !== status) rec.completedAt = Date.now();
  if (!SETTLED.includes(status)) delete rec.completedAt;
  rec.status = status;
  rec.statusUser = true;
  if (status === 'ceka_odgovor' && !rec.replySentAt) rec.replySentAt = Date.now();
  rec.updatedAt = Date.now();
  saveInboxMap(map, storage);
  return rec;
}

export function markCalendarAdded(
  docId: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  const map = loadInboxMap(storage);
  if (!map[docId]) return;
  map[docId].calendarAdded = true;
  map[docId].updatedAt = Date.now();
  saveInboxMap(map, storage);
}

export function markReplySent(
  docId: string,
  sentAt = Date.now(),
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  const map = loadInboxMap(storage);
  if (!map[docId]) return;
  map[docId].replySentAt = sentAt;
  map[docId].status = 'ceka_odgovor';
  map[docId].statusUser = true;
  map[docId].updatedAt = Date.now();
  saveInboxMap(map, storage);
}

export function setDocCase(
  docId: string,
  caseName: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  const map = loadInboxMap(storage);
  if (!map[docId]) return;
  map[docId].caseName = caseName.trim() || undefined;
  map[docId].updatedAt = Date.now();
  saveInboxMap(map, storage);
}

/** True when document has a detected deadline without an exported .ics reminder yet. */
export function hasCalendarReminderWarning(rec: InboxRecord): boolean {
  return Boolean(rec.deadlineISO && !rec.calendarAdded && !SETTLED.includes(rec.status));
}

/** True when a sent reply has waited > 14 days without resolution. */
export function hasUnansweredLetterWarning(rec: InboxRecord, now = Date.now()): boolean {
  if (rec.status !== 'ceka_odgovor') return false;
  const ref = rec.replySentAt || rec.updatedAt;
  return now - ref > 14 * 24 * 60 * 60 * 1000;
}

export interface UpcomingDeadlineItem {
  rec: InboxRecord;
  daysLeft: number;
  urgency: 'overdue' | 'urgent' | 'soon' | 'normal';
  effectiveISO?: string;
  rolledOver?: boolean;
  rolloverReasons?: string[];
}

export function setDocRecurrence(
  docId: string,
  recurrence: DeadlineRecurrence,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): InboxRecord | null {
  const map = loadInboxMap(storage);
  if (!map[docId]) return null;
  map[docId].recurrence = recurrence;
  map[docId].updatedAt = Date.now();
  saveInboxMap(map, storage);
  return map[docId];
}

export function advanceRecurringDeadline(
  docId: string,
  land: BundeslandCode = getSelectedBundesland(),
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): InboxRecord | null {
  const map = loadInboxMap(storage);
  const rec = map[docId];
  if (!rec || !rec.deadlineISO || !rec.recurrence || rec.recurrence === 'none') return null;
  const months = rec.recurrence === 'monthly' ? 1 : rec.recurrence === 'quarterly' ? 3 : 12;
  const nextRaw = addMonthsISO(rec.deadlineISO, months);
  const bgb = applyBgb193Rollover(nextRaw, land);
  rec.deadlineISO = bgb.effectiveISO;
  rec.deadlineUser = true;
  rec.calendarAdded = false;
  rec.snoozedUntil = undefined;
  rec.updatedAt = Date.now();
  saveInboxMap(map, storage);
  return rec;
}

export function snoozeInboxItem(
  docId: string,
  days: number,
  now = new Date(),
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): InboxRecord | null {
  const map = loadInboxMap(storage);
  const rec = map[docId];
  if (!rec) return null;
  const until = new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10);
  rec.snoozedUntil = until;
  rec.updatedAt = Date.now();
  saveInboxMap(map, storage);
  return rec;
}

export function unsnoozeInboxItem(
  docId: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): InboxRecord | null {
  const map = loadInboxMap(storage);
  const rec = map[docId];
  if (!rec) return null;
  rec.snoozedUntil = undefined;
  rec.updatedAt = Date.now();
  saveInboxMap(map, storage);
  return rec;
}

export function isSnoozed(rec: InboxRecord, todayISO = new Date().toISOString().slice(0, 10)): boolean {
  return !!rec.snoozedUntil && rec.snoozedUntil > todayISO;
}

export function getUpcomingDeadlines(
  map: Record<string, InboxRecord>,
  now = new Date(),
  land: BundeslandCode = getSelectedBundesland(),
): UpcomingDeadlineItem[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const list: UpcomingDeadlineItem[] = [];
  for (const rec of Object.values(map)) {
    if (!rec.deadlineISO || SETTLED.includes(rec.status)) continue;
    const bgb = applyBgb193Rollover(rec.deadlineISO, land);
    const parts = bgb.effectiveISO.split('-').map(Number);
    if (parts.length !== 3) continue;
    const dt = new Date(parts[0], parts[1] - 1, parts[2]).getTime();
    const daysLeft = Math.round((dt - today) / (24 * 60 * 60 * 1000));
    const urgency = daysLeft < 0 ? 'overdue' : daysLeft <= 7 ? 'urgent' : daysLeft <= 21 ? 'soon' : 'normal';
    list.push({
      rec,
      daysLeft,
      urgency,
      effectiveISO: bgb.effectiveISO,
      rolledOver: bgb.rolledOver,
      rolloverReasons: bgb.reasons,
    });
  }
  return list.sort((a, b) => a.daysLeft - b.daysLeft);
}

export function exportDeadlinesToCsv(
  map: Record<string, InboxRecord>,
  land: BundeslandCode = getSelectedBundesland(),
): string {
  const esc = (v: string | number | undefined) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const rows = [
    ['Title', 'Category', 'Sender', 'Status', 'OriginalDeadline', 'EffectiveDeadline_BGB193', 'Recurrence', 'AmountEUR', 'Case'].join(','),
  ];
  for (const r of Object.values(map)) {
    if (!r.deadlineISO) continue;
    const bgb = applyBgb193Rollover(r.deadlineISO, land);
    rows.push([
      esc(r.title),
      esc(r.category),
      esc(r.sender),
      esc(r.status),
      esc(r.deadlineISO),
      esc(bgb.effectiveISO),
      esc(r.recurrence || 'none'),
      esc(r.amountEur != null ? r.amountEur.toFixed(2) : ''),
      esc(r.caseName || ''),
    ].join(','));
  }
  return rows.join('\n');
}

export function countInboxAttention(map: Record<string, InboxRecord>, now = Date.now()): number {
  const todayISO = new Date(now).toISOString().slice(0, 10);
  return Object.values(map).filter(r =>
    !isSnoozed(r, todayISO) && (r.status === 'novo' || r.status === 'akcija' || hasCalendarReminderWarning(r) || hasUnansweredLetterWarning(r, now)),
  ).length;
}

/** Changes one record and saves the map. Null when the document has no record. */
export function patchInbox(
  docId: string,
  change: (r: InboxRecord) => void,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): InboxRecord | null {
  const map = loadInboxMap(storage);
  const rec = map[docId];
  if (!rec) return null;
  change(rec);
  saveInboxMap(map, storage);
  return rec;
}

function extractPlainTextFromStoredData(data: any): string {
  if (!data) return '';
  if (typeof data.html === 'string') return data.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (typeof data.text === 'string') return data.text;
  return '';
}

export async function openSmartInboxModal(onOpenDoc?: (id: string) => void, onChanged?: () => void) {
  const recent = await listRecent();
  const map = loadInboxMap();
  let dirty = false;
  for (const m of recent) {
    if (!map[m.id]) {
      const data = await getData(m.id).catch(() => undefined);
      const txt = extractPlainTextFromStoredData(data);
      const cls = classifyDocument(m.name, txt);
      map[m.id] = {
        docId: m.id,
        ...cls,
        title: m.name,
        status: cls.deadlineISO || cls.category === 'Mahnung' ? 'akcija' : 'novo',
        updatedAt: m.updated || Date.now(),
      };
      dirty = true;
    }
  }
  if (dirty) saveInboxMap(map);

  let activeTab: 'all' | 'novo' | 'akcija' | 'ceka_odgovor' | 'fristen' | 'predmeti' = 'all';
  let showSnoozed = false;
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'smart-inbox-modal' });
  const tabsEl = h('div', { class: 'v6-tabs' });
  const contentEl = h('div', { class: 'v6-list' });

  const landSel = h('select', {
    class: 'tts-select',
    'data-testid': 'inbox-bundesland-select',
    onchange: () => {
      setSelectedBundesland(landSel.value as BundeslandCode);
      render();
    },
  }, ...BUNDESLAENDER.map(b => h('option', { value: b.code, selected: b.code === getSelectedBundesland() }, `${b.code} · ${b.name}`))) as HTMLSelectElement;

  const snoozeToggle = h('input', {
    type: 'checkbox',
    'data-testid': 'inbox-show-snoozed',
    onchange: () => { showSnoozed = snoozeToggle.checked; render(); },
  }) as HTMLInputElement;

  const render = () => {
    const land = getSelectedBundesland();
    const curMap = loadInboxMap();
    const todayISO = new Date().toISOString().slice(0, 10);
    const allRecs = Object.values(curMap)
      .filter(r => showSnoozed || !isSnoozed(r, todayISO))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const fristen = getUpcomingDeadlines(curMap, new Date(), land).filter(it => showSnoozed || !isSnoozed(it.rec, todayISO));
    const unanswered = allRecs.filter(r => hasUnansweredLetterWarning(r));
    const noCalCount = allRecs.filter(r => hasCalendarReminderWarning(r)).length;

    const tabDefs: { id: typeof activeTab; label: string }[] = [
      { id: 'all', label: `${t7('inboxAllStatuses')} (${allRecs.length})` },
      { id: 'novo', label: `${t7('status_novo')} (${allRecs.filter(r => r.status === 'novo').length})` },
      { id: 'akcija', label: `${t7('status_akcija')} (${allRecs.filter(r => r.status === 'akcija').length})` },
      { id: 'ceka_odgovor', label: `${t7('status_ceka_odgovor')} (${allRecs.filter(r => r.status === 'ceka_odgovor').length})` },
      { id: 'fristen', label: `📅 Fristen (${fristen.length})` },
      { id: 'predmeti', label: '📁 Cases' },
    ];

    tabsEl.replaceChildren(...tabDefs.map(tb => h('button', {
      class: 'btn v6-tab' + (activeTab === tb.id ? ' primary' : ''),
      'data-testid': 'inbox-tab-' + tb.id,
      onclick: () => { activeTab = tb.id; render(); },
    }, tb.label)));

    const nodes: HTMLElement[] = [];

    if (noCalCount > 0) {
      nodes.push(h('div', { class: 'v6-alert warn', 'data-testid': 'inbox-cal-warning' },
        `${t7('inboxNoCalWarn')} (${noCalCount})`,
      ));
    }
    if (unanswered.length > 0) {
      nodes.push(h('div', { class: 'v6-alert warn', 'data-testid': 'inbox-unanswered-warning' },
        `${t7('inboxUnansweredWarn')} (${unanswered.length})`,
      ));
    }

    if (activeTab === 'fristen') {
      if (!fristen.length) {
        nodes.push(h('p', { class: 'muted' }, t7('inboxNoUpcoming')));
      } else {
        for (const item of fristen) {
          const r = item.rec;
          const badgeTxt = item.daysLeft < 0
            ? `-${Math.abs(item.daysLeft)}d`
            : item.daysLeft === 0 ? '0d' : `+${item.daysLeft}d`;
          const dateLabel = item.rolledOver && item.effectiveISO
            ? `${formatIsoDE(r.deadlineISO!)} → ${formatIsoDE(item.effectiveISO)} (§ 193 BGB)`
            : r.deadlineISO!;
          const recSel = h('select', {
            class: 'tts-select',
            'data-testid': 'fristen-recurrence-select',
            onchange: () => { setDocRecurrence(r.docId, recSel.value as DeadlineRecurrence); render(); },
          },
            ...(['none', 'monthly', 'quarterly', 'yearly'] as DeadlineRecurrence[]).map(rc =>
              h('option', { value: rc, selected: (r.recurrence || 'none') === rc }, t7(('rec_' + rc) as 'rec_none')),
            ),
          ) as HTMLSelectElement;

          nodes.push(h('div', { class: 'v6-card', 'data-testid': 'fristen-item' },
            h('div', { class: 'v6-card-head' },
              h('strong', {}, r.title),
              h('span', { class: 'v6-pill ' + item.urgency, 'data-testid': 'fristen-date-pill' }, `📅 ${dateLabel} · ${badgeTxt}`),
            ),
            h('small', { class: 'muted' }, `${r.category} · ${r.sender}${r.amountEur ? ' · ' + r.amountEur.toFixed(2) + ' €' : ''}`),
            item.rolledOver && item.rolloverReasons?.length
              ? h('div', { class: 'v6-hint', 'data-testid': 'fristen-bgb193-note' }, `⚖️ ${t7('inboxBgbRollover')} (${land}): ${item.rolloverReasons.join(', ')}`)
              : null,
            h('div', { class: 'v6-card-actions' },
              recSel,
              r.recurrence && r.recurrence !== 'none' ? h('button', {
                class: 'btn',
                'data-testid': 'fristen-next-recurrence',
                onclick: () => { advanceRecurringDeadline(r.docId, land); onChanged?.(); render(); },
              }, t7('inboxNextOccurrence')) : null,
              h('button', {
                class: 'btn primary',
                'data-testid': 'fristen-ics-btn',
                onclick: () => {
                  exportIcsEvent({ title: r.title, dateISO: item.effectiveISO || r.deadlineISO!, description: r.suggestedAction, docName: r.title });
                  markCalendarAdded(r.docId);
                  onChanged?.();
                  render();
                },
              }, r.calendarAdded ? '✅ .ics' : t7('inboxAddCal')),
              onOpenDoc ? h('button', { class: 'btn', onclick: () => { m.close(); onOpenDoc(r.docId); } }, t7('open')) : null,
            ),
          ));
        }
      }
    } else if (activeTab === 'predmeti') {
      const grouped = new Map<string, InboxRecord[]>();
      for (const r of allRecs) {
        const key = r.caseName || '—';
        const arr = grouped.get(key) || [];
        arr.push(r);
        grouped.set(key, arr);
      }
      for (const [caseTitle, items] of grouped.entries()) {
        nodes.push(h('div', { class: 'v6-card' },
          h('strong', {}, '📁 ' + caseTitle + ` (${items.length})`),
          ...items.map(r => h('div', { class: 'v6-subrow' },
            h('span', {}, r.title),
            h('span', { class: 'v6-pill', style: { background: statusMeta(r.status).color, color: '#fff' } }, statusMeta(r.status).label),
          )),
        ));
      }
    } else {
      const filtered = activeTab === 'all' ? allRecs : allRecs.filter(r => r.status === activeTab);
      if (!filtered.length) {
        nodes.push(h('p', { class: 'muted' }, t7('inboxEmpty')));
      } else {
        for (const r of filtered) {
          const bgb = r.deadlineISO ? applyBgb193Rollover(r.deadlineISO, land) : null;
          const stSel = h('select', {
            class: 'tts-select',
            'data-testid': 'inbox-status-select',
            onchange: () => {
              setDocStatus(r.docId, stSel.value as DocStatus);
              onChanged?.();
              render();
            },
          }, ...DOC_STATUSES.map(s => h('option', { value: s.value, selected: r.status === s.value }, statusMeta(s.value).label))) as HTMLSelectElement;

          nodes.push(h('div', { class: 'v6-card', 'data-testid': 'inbox-item' },
            h('div', { class: 'v6-card-head' },
              h('strong', {}, r.title),
              h('span', { class: 'v6-pill', style: { background: statusMeta(r.status).color, color: '#fff' } }, statusMeta(r.status).label),
            ),
            h('small', { class: 'muted' },
              `${r.category} · ${r.sender}`
              + (r.amountEur ? ` · ${r.amountEur.toFixed(2)} €` : '')
              + (bgb ? ` · 📅 ${bgb.rolledOver ? formatIsoDE(bgb.originalISO) + ' → ' + formatIsoDE(bgb.effectiveISO) + ' (§ 193 BGB)' : formatIsoDE(bgb.originalISO)}` : '')
              + (r.caseName ? ` · 📁 ${r.caseName}` : '')
              + (r.snoozedUntil ? ` · 💤 ${t7('inboxSnoozedUntil')} ${formatIsoDE(r.snoozedUntil)}` : ''),
            ),
            hasCalendarReminderWarning(r) ? h('div', { class: 'v6-warn-line' }, t7('inboxNoCalWarn')) : null,
            hasUnansweredLetterWarning(r) ? h('div', { class: 'v6-warn-line' }, t7('inboxUnansweredWarn')) : null,
            h('div', { class: 'v6-card-actions' },
              stSel,
              r.deadlineISO ? h('button', {
                class: 'btn',
                onclick: () => {
                  exportIcsEvent({ title: r.title, dateISO: bgb?.effectiveISO || r.deadlineISO!, description: r.suggestedAction, docName: r.title });
                  markCalendarAdded(r.docId);
                  onChanged?.();
                  render();
                },
              }, r.calendarAdded ? '✅ .ics' : '📅 .ics') : null,
              h('button', {
                class: 'btn',
                onclick: () => { markReplySent(r.docId); toast(t7('inboxMarkReplied') + ' ✓'); onChanged?.(); render(); },
              }, t7('inboxMarkReplied')),
              isSnoozed(r, todayISO)
                ? h('button', { class: 'btn', 'data-testid': 'inbox-unsnooze-btn', onclick: () => { unsnoozeInboxItem(r.docId); onChanged?.(); render(); } }, t7('inboxUnsnooze'))
                : h('span', { class: 'row', style: { gap: '4px' } },
                    h('button', { class: 'btn', 'data-testid': 'inbox-snooze-3', onclick: () => { snoozeInboxItem(r.docId, 3); onChanged?.(); render(); } }, t7('inboxSnooze3')),
                    h('button', { class: 'btn', 'data-testid': 'inbox-snooze-7', onclick: () => { snoozeInboxItem(r.docId, 7); onChanged?.(); render(); } }, t7('inboxSnooze7')),
                    h('button', { class: 'btn', 'data-testid': 'inbox-snooze-14', onclick: () => { snoozeInboxItem(r.docId, 14); onChanged?.(); render(); } }, t7('inboxSnooze14')),
                  ),
              h('button', {
                class: 'btn',
                onclick: async () => {
                  const nm = await ask(t7('inboxCasePlaceholder'), { value: r.caseName || '', placeholder: t7('inboxCasePlaceholder') });
                  if (nm !== null) { setDocCase(r.docId, nm); onChanged?.(); render(); }
                },
              }, '📁'),
              onOpenDoc ? h('button', { class: 'btn primary', onclick: () => { m.close(); onOpenDoc(r.docId); } }, t7('open')) : null,
            ),
          ));
        }
      }
    }

    contentEl.replaceChildren(...nodes);
  };

  const batchBtn = h('button', {
    class: 'btn primary',
    'data-testid': 'inbox-batch-btn',
    onclick: async () => {
      const docs = await listRecent();
      const { loadDocPages } = await import('../core/pdftext');
      for (const d of docs) {
        const pages = await loadDocPages(d.id, 5).catch(() => []);
        upsertInboxFromDoc(d.id, d.name, pages.map(p => p.text).join('\n'));
      }
      toast(`✓ (${docs.length})`, 2000);
      onChanged?.();
      render();
    },
  }, '⚡ Sync');

  const csvBtn = h('button', {
    class: 'btn',
    'data-testid': 'inbox-export-csv',
    onclick: () => {
      const csv = exportDeadlinesToCsv(loadInboxMap(), getSelectedBundesland());
      download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'DocsStudio-Fristen.csv');
    },
  }, t7('inboxCsvDeadlines'));

  wrap.append(
    h('div', { class: 'v6-toolbar', style: { flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
      batchBtn,
      csvBtn,
      h('label', { class: 'row', style: { gap: '4px', alignItems: 'center', fontSize: '12px' } }, t7('inboxBundesland'), landSel),
      h('label', { class: 'row', style: { gap: '4px', alignItems: 'center', fontSize: '12px' } }, snoozeToggle, t7('inboxShowSnoozed')),
    ),
    tabsEl,
    contentEl,
  );
  const m = modal(t7('inboxTitle'), wrap, { wide: true });
  render();
}
