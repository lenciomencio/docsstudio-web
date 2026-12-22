// Smart Inbox, Document Statuses, Calendar Reminder Warnings, Unanswered Letter Tracker & Fristen Dashboard (100% offline).
import { h, modal, toast, ask } from '../ui';
import { listRecent, getData } from '../store';
import { extractDeadlines, exportIcsEvent } from './deadlines';

export const INBOX_STORAGE_KEY = 'ds_inbox_meta_v1';

export type DocStatus = 'novo' | 'akcija' | 'ceka_odgovor' | 'placeno' | 'zavrseno' | 'arhivirano';

export const DOC_STATUSES: readonly { value: DocStatus; label: string; color: string }[] = [
  { value: 'novo', label: 'Novo', color: '#3b82f6' },
  { value: 'akcija', label: 'Potrebna akcija', color: '#ef4444' },
  { value: 'ceka_odgovor', label: 'Čeka odgovor', color: '#f59e0b' },
  { value: 'placeno', label: 'Plaćeno', color: '#10b981' },
  { value: 'zavrseno', label: 'Završeno', color: '#22c55e' },
  { value: 'arhivirano', label: 'Arhivirano', color: '#64748b' },
];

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
}

export function statusMeta(st: DocStatus) {
  return DOC_STATUSES.find(s => s.value === st) || DOC_STATUSES[0];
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
  const firstDl = deadlines[0];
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
  const defaultStatus: DocStatus = cls.deadlineISO || cls.category === 'Mahnung' ? 'akcija' : 'novo';
  const rec: InboxRecord = {
    docId,
    title: title || existing?.title || 'Dokument',
    category: cls.category !== 'Ostalo' ? cls.category : (existing?.category || 'Ostalo'),
    sender: cls.sender !== 'Ostalo' ? cls.sender : (existing?.sender || cls.sender),
    amountEur: cls.amountEur ?? existing?.amountEur,
    deadlineISO: cls.deadlineISO ?? existing?.deadlineISO,
    deadlineLabel: cls.deadlineLabel ?? existing?.deadlineLabel,
    status: existing?.status || defaultStatus,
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
  rec.status = status;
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
  return Boolean(rec.deadlineISO && !rec.calendarAdded && rec.status !== 'zavrseno' && rec.status !== 'arhivirano');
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
}

export function getUpcomingDeadlines(
  map: Record<string, InboxRecord>,
  now = new Date(),
): UpcomingDeadlineItem[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const list: UpcomingDeadlineItem[] = [];
  for (const rec of Object.values(map)) {
    if (!rec.deadlineISO || rec.status === 'zavrseno' || rec.status === 'arhivirano') continue;
    const parts = rec.deadlineISO.split('-').map(Number);
    if (parts.length !== 3) continue;
    const dt = new Date(parts[0], parts[1] - 1, parts[2]).getTime();
    const daysLeft = Math.round((dt - today) / (24 * 60 * 60 * 1000));
    const urgency = daysLeft < 0 ? 'overdue' : daysLeft <= 7 ? 'urgent' : daysLeft <= 21 ? 'soon' : 'normal';
    list.push({ rec, daysLeft, urgency });
  }
  return list.sort((a, b) => a.daysLeft - b.daysLeft);
}

export function countInboxAttention(map: Record<string, InboxRecord>, now = Date.now()): number {
  return Object.values(map).filter(r =>
    r.status === 'novo' || r.status === 'akcija' || hasCalendarReminderWarning(r) || hasUnansweredLetterWarning(r, now),
  ).length;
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
  // Ensure every local document has at least a baseline Inbox entry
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
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'smart-inbox-modal' });
  const tabsEl = h('div', { class: 'v6-tabs' });
  const contentEl = h('div', { class: 'v6-list' });

  const render = () => {
    const curMap = loadInboxMap();
    const allRecs = Object.values(curMap).sort((a, b) => b.updatedAt - a.updatedAt);
    const fristen = getUpcomingDeadlines(curMap);
    const unanswered = allRecs.filter(r => hasUnansweredLetterWarning(r));
    const noCalCount = allRecs.filter(r => hasCalendarReminderWarning(r)).length;

    const tabDefs: { id: typeof activeTab; label: string }[] = [
      { id: 'all', label: `Sve (${allRecs.length})` },
      { id: 'novo', label: `Novo (${allRecs.filter(r => r.status === 'novo').length})` },
      { id: 'akcija', label: `Akcija (${allRecs.filter(r => r.status === 'akcija').length})` },
      { id: 'ceka_odgovor', label: `Čeka (${allRecs.filter(r => r.status === 'ceka_odgovor').length})` },
      { id: 'fristen', label: `📅 Rokovi (${fristen.length})` },
      { id: 'predmeti', label: '📁 Predmeti' },
    ];

    tabsEl.replaceChildren(...tabDefs.map(tb => h('button', {
      class: 'btn v6-tab' + (activeTab === tb.id ? ' primary' : ''),
      'data-testid': 'inbox-tab-' + tb.id,
      onclick: () => { activeTab = tb.id; render(); },
    }, tb.label)));

    const nodes: HTMLElement[] = [];

    if (noCalCount > 0) {
      nodes.push(h('div', { class: 'v6-alert warn', 'data-testid': 'inbox-cal-warning' },
        `⚠️ ${noCalCount} dokument(a) ima prepoznat rok bez dodatog kalendarskog podsjetnika.`,
      ));
    }
    if (unanswered.length > 0) {
      nodes.push(h('div', { class: 'v6-alert warn', 'data-testid': 'inbox-unanswered-warning' },
        `✉️ ${unanswered.length} pismo/a čeka odgovor duže od 14 dana — da li ste dobili odgovor?`,
      ));
    }

    if (activeTab === 'fristen') {
      if (!fristen.length) {
        nodes.push(h('p', { class: 'muted' }, 'Trenutno nema aktivnih rokova. Otvori pismo ili pokreni obradu dokumenata.'));
      } else {
        for (const item of fristen) {
          const r = item.rec;
          const badgeTxt = item.daysLeft < 0
            ? `Kasni ${Math.abs(item.daysLeft)} d.`
            : item.daysLeft === 0 ? 'DANAS' : `za ${item.daysLeft} d.`;
          nodes.push(h('div', { class: 'v6-card', 'data-testid': 'fristen-item' },
            h('div', { class: 'v6-card-head' },
              h('strong', {}, r.title),
              h('span', { class: 'v6-pill ' + item.urgency }, `📅 ${r.deadlineISO} · ${badgeTxt}`),
            ),
            h('small', { class: 'muted' }, `${r.category} · ${r.sender}${r.amountEur ? ' · ' + r.amountEur.toFixed(2) + ' €' : ''}`),
            h('div', { class: 'v6-card-actions' },
              h('button', {
                class: 'btn primary',
                'data-testid': 'fristen-ics-btn',
                onclick: () => {
                  exportIcsEvent({ title: 'Rok: ' + r.title, dateISO: r.deadlineISO!, description: r.suggestedAction, docName: r.title });
                  markCalendarAdded(r.docId);
                  onChanged?.();
                  render();
                },
              }, r.calendarAdded ? '✅ U kalendaru (.ics ponovo)' : '📅 Dodaj u kalendar (.ics)'),
              onOpenDoc ? h('button', { class: 'btn', onclick: () => { m.close(); onOpenDoc(r.docId); } }, 'Otvori') : null,
            ),
          ));
        }
      }
    } else if (activeTab === 'predmeti') {
      const grouped = new Map<string, InboxRecord[]>();
      for (const r of allRecs) {
        const key = r.caseName || 'Bez predmeta';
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
        nodes.push(h('p', { class: 'muted' }, 'Nema dokumenata u ovoj grupi.'));
      } else {
        for (const r of filtered) {
          const stSel = h('select', {
            class: 'tts-select',
            'data-testid': 'inbox-status-select',
            onchange: () => {
              setDocStatus(r.docId, stSel.value as DocStatus);
              onChanged?.();
              render();
            },
          }, ...DOC_STATUSES.map(s => h('option', { value: s.value, selected: r.status === s.value }, s.label))) as HTMLSelectElement;

          nodes.push(h('div', { class: 'v6-card', 'data-testid': 'inbox-item' },
            h('div', { class: 'v6-card-head' },
              h('strong', {}, r.title),
              h('span', { class: 'v6-pill', style: { background: statusMeta(r.status).color, color: '#fff' } }, statusMeta(r.status).label),
            ),
            h('small', { class: 'muted' },
              `${r.category} · ${r.sender}`
              + (r.amountEur ? ` · ${r.amountEur.toFixed(2)} €` : '')
              + (r.deadlineISO ? ` · Rok: ${r.deadlineISO}` : '')
              + (r.caseName ? ` · 📁 ${r.caseName}` : ''),
            ),
            h('div', { class: 'v6-hint' }, r.suggestedAction),
            hasCalendarReminderWarning(r) ? h('div', { class: 'v6-warn-line' }, '⚠️ Rok bez podsjetnika u kalendaru') : null,
            hasUnansweredLetterWarning(r) ? h('div', { class: 'v6-warn-line' }, '✉️ Da li ste dobili odgovor na ovo pismo?') : null,
            h('div', { class: 'v6-card-actions' },
              stSel,
              r.deadlineISO ? h('button', {
                class: 'btn',
                onclick: () => {
                  exportIcsEvent({ title: 'Rok: ' + r.title, dateISO: r.deadlineISO!, description: r.suggestedAction, docName: r.title });
                  markCalendarAdded(r.docId);
                  onChanged?.();
                  render();
                },
              }, r.calendarAdded ? '✅ .ics' : '📅 .ics') : null,
              h('button', {
                class: 'btn',
                onclick: () => { markReplySent(r.docId); toast('Označeno: Odgovor poslan ✓'); onChanged?.(); render(); },
              }, '✉️ Odgovor poslan'),
              h('button', {
                class: 'btn',
                onclick: async () => {
                  const nm = await ask('Naziv predmeta (Case)', { value: r.caseName || '', placeholder: 'npr. Finanzamt 2026' });
                  if (nm !== null) { setDocCase(r.docId, nm); onChanged?.(); render(); }
                },
              }, '📁 Predmet'),
              onOpenDoc ? h('button', { class: 'btn primary', onclick: () => { m.close(); onOpenDoc(r.docId); } }, 'Otvori') : null,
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
      let count = 0;
      for (const d of docs) {
        const data = await getData(d.id).catch(() => undefined);
        upsertInboxFromDoc(d.id, d.name, extractPlainTextFromStoredData(data));
        count++;
      }
      toast(`Obrađeno ${count} dokumenata u Smart Inboxu ✓`, 2400);
      onChanged?.();
      render();
    },
  }, '⚡ Obradi nove dokumente');

  wrap.append(
    h('div', { class: 'v6-toolbar' }, batchBtn),
    tabsEl,
    contentEl,
  );
  const m = modal('📥 Smart Inbox & Rokovi (Fristen)', wrap, { wide: true });
  render();
}
