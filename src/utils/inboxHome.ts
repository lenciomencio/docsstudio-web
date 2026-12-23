// Smart Inbox workspace: the start screen on desktop, phone and inside the Android app.
import { h, toast, choose, ask, modal, pickFile, fmtSize } from '../ui';
import { locale } from '../i18n';
import { t725, type K725 } from '../i18n725';
import { foldText } from '../core/fold';
import type { Meta } from '../store';
import { icon } from './icons';
import {
  DOC_GROUPS, DOC_STATUSES, SETTLED, classifyDocument, loadInboxMap, patchInbox, saveInboxMap, setDocStatus, statusMeta, upsertInboxFromDoc,
  type DocGroup, type DocStatus, type InboxRecord,
} from './smartInbox';
import { addCalendarEntry, dueItems, groupOf, inboxKpis, isDoneThisMonth, loadCalendar, missingRows, monthGrid, removeCalendarEntry, type DueItem } from './inboxModel';
import { exportIcsEvent } from './deadlines';
import { displayDE, inDays } from './letterAssist';
import { askDate, letterPanel, type LetterDoc } from './letterUi';
import { getTheme, setTheme } from './theme';
import { isoLocal } from './kit71';

export type HomeView = 'inbox' | 'categories' | 'calendar';
const SHOWN = 8;
/** Survives a refresh of the start screen (sync, status change). */
const ui: { view: HomeView; selected: string | null; group: DocGroup | null; status: DocStatus | null; kpi: 'new' | 'due' | 'done' | null; sort: 'new' | 'due' | 'name'; all: boolean; month: [number, number] | null } =
  { view: 'inbox', selected: null, group: null, status: null, kpi: null, sort: 'new', all: false, month: null };
export const setHomeView = (v: HomeView) => { ui.view = v; };

export interface InboxHomeOpts {
  /** Documents that may be shown (a locked vault hides its own) */
  docs: Meta[];
  lockedRow: HTMLElement | null;
  header: { sync: HTMLElement | null; lang: HTMLElement; tagline: string; offline: boolean };
  search: { input: HTMLInputElement; results: HTMLElement };
  alerts: HTMLElement[];
  openButton: HTMLElement;
  tagBar: HTMLElement;
  filter: HTMLInputElement;
  tagMatches: (id: string) => boolean;
  badge: (m: Meta) => HTMLElement;
  rowTitle: (m: Meta) => (HTMLElement | string | null)[];
  rowSub: (m: Meta) => string;
  rowTools: (m: Meta) => HTMLElement[];
  emptyText: string;
  noMatchText: string;
  /** Existing modules below the workspace */
  extras: (HTMLElement | null)[];
  foot: HTMLElement[];
  openDoc: (id: string) => void;
  importFiles: (f: File[]) => Promise<unknown>;
  createReply: (title: string, html: string) => void;
  nav: { wallet: () => void; compare: () => void; convert: () => void; scan: () => void; newPdf: () => void; backup: () => void };
}
export interface InboxHome { page: HTMLElement; refreshRows: () => void; setView: (v: HomeView) => void; selected: () => string | null; selectedDoc: () => Promise<LetterDoc | null> }

async function readDoc(m: Meta): Promise<LetterDoc> {
  const { loadDocPages } = await import('../core/pdftext');
  const pages = await loadDocPages(m.id, 12).catch(e => { console.error(e); return []; });
  return { id: m.id, name: m.name, text: pages.map(p => p.text).join('\n').slice(0, 60_000) };
}

/** Records for documents that have none yet. Older records are read again once, because 7.2.5 finds deadlines more precisely. */
const REV_KEY = 'ds_inbox_rev';
async function ensureRecords(docs: Meta[]): Promise<boolean> {
  const map = loadInboxMap();
  let again = false;
  try { again = localStorage.getItem(REV_KEY) !== '2'; } catch { /* private mode */ }
  let dirty = false;
  const { indexedPages } = await import('./searchIndex');
  const { getData } = await import('../store');
  for (const m of docs) {
    const old = map[m.id];
    if (old && (!again || old.deadlineUser || (old.recurrence && old.recurrence !== 'none'))) continue;
    let text = Object.values((await indexedPages(m.id).catch(() => null)) ?? {}).join('\n');
    if (!text && m.type === 'docx') text = String(((await getData<any>(m.id).catch(() => null)) as any)?.html ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    if (old && !text) continue;
    if (text) { upsertInboxFromDoc(m.id, m.name, text); if (old) patchInbox(m.id, r => { r.updatedAt = old.updatedAt; }); }
    else {
      const cur = loadInboxMap();
      const cls = classifyDocument(m.name, '');
      cur[m.id] = { docId: m.id, ...cls, title: m.name, status: cls.deadlineISO || cls.category === 'Mahnung' ? 'akcija' : 'novo', updatedAt: m.updated || Date.now() };
      saveInboxMap(cur);
    }
    dirty = true;
  }
  try { localStorage.setItem(REV_KEY, '2'); } catch { /* private mode */ }
  return dirty;
}

export function buildInboxHome(o: InboxHomeOpts): InboxHome {
  const byId = new Map(o.docs.map(m => [m.id, m]));
  if (ui.selected && !byId.has(ui.selected)) ui.selected = null;
  const recs = (): InboxRecord[] => { const map = loadInboxMap(); return o.docs.map(m => map[m.id] && { ...map[m.id], title: m.name }).filter(Boolean) as InboxRecord[]; };
  /** Calendar entries of a document in the locked vault stay hidden like the document itself. */
  const allIds = new Set(o.docs.map(m => m.id));
  const cal = () => loadCalendar().filter(c => !c.docId || allIds.has(c.docId));
  const due = () => dueItems(recs(), cal());

  // ---------- numbers ----------
  const kpis = h('div', { class: 'ib-kpis', 'data-testid': 'inbox-kpis' });
  const renderKpis = () => {
    const k = inboxKpis(recs(), cal(), o.docs.length);
    const card = (id: 'new' | 'due' | 'done' | 'total', ic: string, label: string, n: number, sub: string) => h('button', {
      type: 'button', class: 'ib-kpi k-' + id + (ui.kpi === id ? ' on' : ''), 'data-testid': 'kpi-' + id, 'aria-pressed': ui.kpi === id ? 'true' : 'false',
      onclick: () => { ui.kpi = id === 'total' || ui.kpi === id ? null : id; if (id === 'total') { ui.group = null; ui.status = null; ui.all = true; } setView('inbox'); renderAll(); },
    }, h('span', { class: 'ib-kpi-ic' }, icon(ic, 22)), h('span', { class: 'ib-kpi-t' }, h('span', {}, label), h('strong', {}, String(n)), h('small', {}, sub)));
    kpis.replaceChildren(
      card('new', 'doc', t725('kNew'), k.fresh, t725('kNewS')),
      card('due', 'alert', t725('kDue'), k.due7, k.overdue ? t725('kDueS', { n: k.overdue }) : ''),
      card('done', 'check', t725('kDone'), k.doneMonth, ''),
      card('total', 'folder', t725('kTotal'), k.total, t725('kTotalS')),
    );
  };

  // ---------- list ----------
  const list = h('div', { class: 'recent-list ib-list' });
  const more = h('button', { type: 'button', class: 'ib-more', 'data-testid': 'inbox-show-all', onclick: () => { ui.all = true; applyFilter(); } });
  const none = h('p', { class: 'muted empty', 'data-testid': 'recent-none', style: { display: 'none' } }, o.noMatchText);
  const clear = h('button', { type: 'button', class: 'ib-more', 'data-testid': 'inbox-clear-filter', onclick: () => { ui.group = null; ui.status = null; ui.kpi = null; renderAll(); } }, icon('close', 15), t725('clearFilter'));

  const pillSelect = (cls: string, testid: string, label: string, options: { value: string; label: string }[], value: string, change: (v: string) => void) => {
    const s = h('select', { class: 'ib-pill ' + cls, 'data-testid': testid, 'aria-label': label }, options.map(x => h('option', { value: x.value, selected: x.value === value }, x.label))) as HTMLSelectElement;
    s.onchange = () => change(s.value);
    return s;
  };
  const row = (m: Meta, r: InboxRecord | undefined) => {
    const g = r ? groupOf(r) : 'ostalo';
    const open = !!r?.deadlineISO && !SETTLED.includes(r.status);
    const late = open && dueItems([r!], [])[0].days <= 7;
    return h('div', { class: 'recent ib-row' + (ui.selected === m.id ? ' sel' : ''), 'data-doc-id': m.id },
      h('button', { class: 'recent-open', type: 'button', onclick: () => o.openDoc(m.id) }, o.badge(m),
        h('span', { class: 'recent-text' }, h('strong', {}, ...o.rowTitle(m)), h('small', {}, o.rowSub(m)))),
      h('div', { class: 'ib-pills' }, r ? [
        pillSelect('g-' + g, 'row-group', t725('categories'), DOC_GROUPS.map(x => ({ value: x, label: t725(('g_' + x) as K725) })), g, v => { patchInbox(m.id, x => { x.group = v as DocGroup; }); renderAll(); }),
        h('button', { type: 'button', class: 'ib-pill due' + (late ? ' hot' : '') + (r.deadlineISO ? '' : ' none'), 'data-testid': 'row-due', onclick: () => editDue(m, r) },
          icon('calendar', 13), r.deadlineISO ? t725('due', { d: displayDE(r.deadlineISO) }) : t725('addDue')),
        pillSelect('st-' + r.status, 'row-status', 'Status', DOC_STATUSES.map(x => ({ value: x.value, label: statusMeta(x.value).label })), r.status, v => { setDocStatus(m.id, v as DocStatus); renderAll(); }),
      ] : []),
      h('div', { class: 'ib-tools' },
        h('button', { type: 'button', class: 'icon-btn ib-explain', title: t725('explain'), 'data-testid': 'row-explain', onclick: () => select(m.id, true) }, icon('scales', 19)),
        ...o.rowTools(m)));
  };
  const editDue = async (m: Meta, r: InboxRecord) => {
    if (r.deadlineISO) {
      const act = await choose(m.name, [{ value: 'edit', label: t725('dueEdit') + ': ' + displayDE(r.deadlineISO) }, { value: 'none', label: t725('dueRemove') }]);
      if (!act) return;
      if (act === 'none') { patchInbox(m.id, x => { delete x.deadlineISO; delete x.deadlineLabel; x.deadlineUser = true; x.calendarAdded = false; }); renderAll(); return; }
    }
    const iso = await askDate(t725('dueEdit'), r.deadlineISO);
    if (iso) { patchInbox(m.id, x => { if (x.deadlineISO !== iso) x.calendarAdded = false; x.deadlineISO = iso; x.deadlineLabel = undefined; x.deadlineUser = true; }); renderAll(); }
  };
  const renderList = () => {
    const map = loadInboxMap();
    const docs = [...o.docs];
    if (ui.sort === 'name') docs.sort((a, b) => a.name.localeCompare(b.name));
    if (ui.sort === 'due') { const at = (m: Meta) => { const r = map[m.id]; return r?.deadlineISO && !SETTLED.includes(r.status) ? r.deadlineISO : '9'; }; docs.sort((a, b) => at(a).localeCompare(at(b)) || b.updated - a.updated); }
    list.replaceChildren(...(o.lockedRow ? [o.lockedRow] : []), ...docs.map(m => row(m, map[m.id])), none,
      ...(docs.length || o.lockedRow ? [] : [h('p', { class: 'muted empty' }, o.emptyText)]), more, clear);
    applyFilter();
  };
  /** Rows stay in the page and are only hidden, so filtering is instant. */
  const applyFilter = () => {
    const map = loadInboxMap(), q = foldText(o.filter.value.trim());
    const soon = new Set(ui.kpi === 'due' ? due().filter(d => d.days <= 7 && d.docId).map(d => d.docId) : []);
    const narrowed = !!q || !!ui.group || !!ui.status || !!ui.kpi;
    let hit = 0, hidden = 0;
    list.querySelectorAll<HTMLElement>('.ib-row').forEach(el => {
      const id = el.dataset.docId!, r = map[id];
      const ok = (!q || foldText(byId.get(id)!.name).includes(q)) && o.tagMatches(id)
        && (!ui.group || (r ? groupOf(r) : 'ostalo') === ui.group) && (!ui.status || r?.status === ui.status)
        && (!ui.kpi || (ui.kpi === 'new' ? r?.status === 'novo' : ui.kpi === 'done' ? !!r && isDoneThisMonth(r) : soon.has(id)));
      if (ok) hit++;
      const cut = ok && !narrowed && !ui.all && hit > SHOWN;
      if (cut) hidden++;
      el.style.display = ok && !cut ? '' : 'none';
    });
    none.style.display = o.docs.length && !hit ? '' : 'none';
    more.style.display = hidden ? '' : 'none'; more.textContent = t725('showAll', { n: hit });
    clear.style.display = ui.group || ui.status || ui.kpi ? '' : 'none';
    statusSel.value = ui.status ?? '';
  };
  o.filter.oninput = applyFilter;

  const statusSel = h('select', { class: 'ib-ctl', 'aria-label': t725('allStatuses'), 'data-testid': 'inbox-status-filter' }, h('option', { value: '' }, t725('allStatuses')), DOC_STATUSES.map(x => h('option', { value: x.value }, statusMeta(x.value).label))) as HTMLSelectElement;
  statusSel.onchange = () => { ui.status = (statusSel.value || null) as DocStatus | null; ui.kpi = null; renderAll(); };
  const sortSel = h('select', { class: 'ib-ctl', 'aria-label': t725('sNewest'), 'data-testid': 'inbox-sort' }, ([['new', 'sNewest'], ['due', 'sDue'], ['name', 'sName']] as const).map(([v, k]) => h('option', { value: v, selected: ui.sort === v }, t725(k)))) as HTMLSelectElement;
  sortSel.onchange = () => { ui.sort = sortSel.value as typeof ui.sort; renderList(); };
  const process = h('button', { type: 'button', class: 'btn primary ib-process', 'data-testid': 'inbox-process', onclick: async () => {
    process.disabled = true;
    let n = 0;
    try {
      for (const m of o.docs) {
        const d = await readDoc(m);
        if (d.text.trim()) { upsertInboxFromDoc(m.id, m.name, d.text); n++; }
        process.lastChild!.textContent = n + ' / ' + o.docs.length;
      }
      toast(t725('processed', { n }), 2500);
    } finally { process.disabled = false; process.lastChild!.textContent = t725('processAll', { n: o.docs.length }); renderAll(); }
  } }, icon('check', 17), h('span', {}, t725('processAll', { n: o.docs.length }))) as HTMLButtonElement;

  if (!o.docs.length) process.style.display = 'none';

  // ---------- widgets ----------
  const daysPill = (d: DueItem) => h('span', { class: 'ib-days' + (d.days <= 7 ? ' hot' : d.days <= 21 ? ' soon' : '') }, new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' }).format(d.days, 'day'));
  const dueRow = (d: DueItem, tools: (HTMLElement | null)[] = []) => h('div', { class: 'ib-due', 'data-testid': 'due-row' },
    h('button', { type: 'button', class: 'ib-due-main', onclick: () => { if (d.docId && byId.has(d.docId)) select(d.docId, true); } },
      h('i', { class: 'ib-dot' + (d.days <= 7 ? ' hot' : d.days <= 21 ? ' soon' : '') }), h('span', {}, h('strong', {}, displayDE(d.iso)), h('span', {}, d.title))), daysPill(d), ...tools);
  const upcoming = h('section', { class: 'ib-card', 'data-testid': 'widget-upcoming' });
  const missing = h('section', { class: 'ib-card', 'data-testid': 'widget-missing' });
  const setMissing = (docId: string, itemId: string, linked?: string) => {
    patchInbox(docId, r => { const it = r.missing?.find(x => x.id === itemId); if (it) { it.done = true; if (linked) it.linkedDocId = linked; } });
    renderAll();
  };
  const attach = async (docId: string, itemId: string, label: string) => {
    const others = o.docs.filter(m => m.id !== docId).slice(0, 12);
    const v = await choose(label, [{ value: '+', label: t725('upload') }, ...others.map(m => ({ value: m.id, label: m.name }))]);
    if (!v) return;
    if (v !== '+') { setMissing(docId, itemId, v); return; }
    const f = await pickFile('.pdf,.docx,.xlsx,.pptx,application/pdf,image/*', true);
    if (!f.length) return;
    const before = location.hash;
    await o.importFiles(f);
    if (location.hash !== before) setMissing(docId, itemId, decodeURIComponent(location.hash.replace('#/edit/', '')));
  };
  const renderWidgets = () => {
    const d = due(), m = missingRows(recs());
    upcoming.replaceChildren(h('header', {}, icon('calendar', 19), h('h3', {}, t725('upcoming')), h('button', { type: 'button', class: 'la-link', onclick: () => setView('calendar') }, t725('seeCal'))),
      ...(d.length ? d.slice(0, 5).map(x => dueRow(x)) : [h('p', { class: 'muted' }, t725('noUpcoming'))]));
    missing.replaceChildren(h('header', {}, icon('clip', 19), h('h3', {}, t725('missing')), m.length ? h('span', { class: 'ib-count', 'data-testid': 'missing-count' }, String(m.length)) : null),
      ...(m.length ? m.slice(0, 6).map(({ rec, item }) => h('div', { class: 'ib-miss', 'data-testid': 'missing-row' },
        h('i', { class: 'ib-miss-ic' }, icon('alert', 17)), h('span', {}, h('strong', {}, item.label), h('small', { class: 'muted' }, t725('forDoc', { d: rec.title }))),
        h('button', { type: 'button', class: 'ib-mini', 'data-testid': 'missing-add', onclick: () => attach(rec.docId, item.id, item.label) }, t725('add')),
        h('button', { type: 'button', class: 'ib-mini ok', 'data-testid': 'missing-done', onclick: () => setMissing(rec.docId, item.id) }, t725('done')))) : [h('p', { class: 'muted' }, t725('noMissing'))]));
  };

  // ---------- categories ----------
  const catView = h('div', { class: 'ib-cats', 'data-testid': 'view-categories' });
  const renderCats = () => {
    const all = recs();
    catView.replaceChildren(...DOC_GROUPS.map(g => {
      const mine = all.filter(r => groupOf(r) === g), act = mine.filter(r => r.status === 'akcija').length;
      return h('button', { type: 'button', class: 'ib-cat', 'data-testid': 'cat-' + g, onclick: () => { ui.group = g; ui.kpi = null; ui.status = null; setView('inbox'); renderAll(); } },
        h('span', { class: 'ib-cat-ic g-' + g }, icon('folder', 22)), h('strong', {}, t725(('g_' + g) as K725)), h('span', { class: 'muted' }, String(mine.length)), act ? h('span', { class: 'ib-pill st-akcija' }, statusMeta('akcija').label + ' · ' + act) : null);
    }));
  };

  // ---------- calendar ----------
  const calView = h('div', { class: 'ib-cal ib-card', 'data-testid': 'view-calendar' });
  const renderCal = () => {
    const now = new Date();
    const [y, mo] = ui.month ??= [now.getFullYear(), now.getMonth()];
    const items = due(), today = isoLocal(now);
    const step = (n: number) => { const d = new Date(y, mo + n, 1); ui.month = [d.getFullYear(), d.getMonth()]; renderCal(); };
    const inMonth = items.filter(d => d.iso.startsWith(y + '-' + String(mo + 1).padStart(2, '0')));
    const title = h('input', { class: 'input', placeholder: t725('evTitle'), 'aria-label': t725('evTitle'), 'data-testid': 'cal-title' }) as HTMLInputElement;
    const date = h('input', { class: 'input', type: 'date', value: today, 'aria-label': t725('dueEdit'), 'data-testid': 'cal-date' }) as HTMLInputElement;
    const wd = new Intl.DateTimeFormat(locale(), { weekday: 'short' });
    calView.replaceChildren(
      h('header', {}, h('button', { type: 'button', class: 'icon-btn', 'aria-label': '‹', 'data-testid': 'cal-prev', onclick: () => step(-1) }, icon('left')), h('h3', { 'data-testid': 'cal-month' }, new Date(y, mo, 1).toLocaleDateString(locale(), { month: 'long', year: 'numeric' })),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '›', 'data-testid': 'cal-next', onclick: () => step(1) }, icon('right'))),
      h('div', { class: 'ib-grid' }, ...Array.from({ length: 7 }, (_, i) => h('span', { class: 'ib-wd' }, wd.format(new Date(2024, 0, 1 + i)))),
        ...monthGrid(y, mo).flat().map(iso => {
          if (!iso) return h('span', {});
          const here = items.filter(d => d.iso === iso);
          return h('button', { type: 'button', class: 'ib-day' + (iso === today ? ' today' : '') + (here.length ? ' has' + (here.some(d => d.days <= 7) ? ' hot' : '') : ''), title: here.map(d => d.title).join('\n'), onclick: () => { date.value = iso; } },
            h('span', {}, String(Number(iso.slice(8)))), ...here.slice(0, 2).map(d => h('small', {}, d.title)), here.length > 2 ? h('small', {}, '+' + (here.length - 2)) : null);
        })),
      ...(inMonth.length ? inMonth.map(d => dueRow(d, [
        h('button', { type: 'button', class: 'ib-mini', 'data-testid': 'cal-ics', onclick: () => exportIcsEvent({ title: d.title, dateISO: d.iso, description: d.note, docName: d.title }) }, '.ics'),
        d.entryId ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': t725('dueRemove'), 'data-testid': 'cal-remove', onclick: () => { removeCalendarEntry(d.entryId!); renderAll(); } }, icon('close', 16)) : null,
      ])) : [h('p', { class: 'muted' }, t725('noEvents'))]),
      h('form', { class: 'ib-form', onsubmit: (e: Event) => {
        e.preventDefault();
        if (!title.value.trim() || !date.value) { title.focus(); return; }
        addCalendarEntry({ title: title.value.trim(), dateISO: date.value });
        const [yy, mm] = date.value.split('-').map(Number); ui.month = [yy, mm - 1];
        renderAll();
      } }, title, date, h('button', { class: 'btn primary', 'data-testid': 'cal-add' }, icon('plus', 17), t725('add'))),
    );
  };

  // ---------- assistant ----------
  const assistHead = () => h('header', { class: 'la-head' }, icon('scales', 26), h('div', {}, h('strong', {}, t725('assist')), h('small', {}, t725('assistS'))));
  const aside = h('aside', { class: 'ib-aside', 'data-testid': 'assist-panel' });
  const wide = () => matchMedia('(min-width: 1180px)').matches;
  let turn = 0;
  const reply = async (d: LetterDoc) => {
    const { openBehoerdenModal } = await import('./behoerden');
    await openBehoerdenModal({ docId: d.id, docName: d.name, text: d.text, onCreateReplyDoc: o.createReply });
  };
  const addMissing = (id: string) => h('button', { type: 'button', class: 'la-link la-add', 'data-testid': 'letter-add-missing', onclick: async () => {
    const v = (await ask(t725('missingName')))?.trim();
    if (v) { patchInbox(id, r => { (r.missing ??= []).push({ id: 'm' + Date.now().toString(36), label: v, done: false }); }); renderAll(); }
  } }, t725('addMissing'));
  const paintAssist = async (id: string | null, host: HTMLElement) => {
    const my = ++turn;
    const m = id ? byId.get(id) : undefined;
    if (!m) { host.replaceChildren(h('p', { class: 'la-empty muted' }, t725('assistEmpty'))); return; }
    host.replaceChildren(h('p', { class: 'la-empty muted' }, t725('reading')));
    const d = await readDoc(m);
    if (my !== turn) return;
    if (d.text.trim() && !loadInboxMap()[m.id]?.deadlineUser) { upsertInboxFromDoc(m.id, m.name, d.text); renderAll(); }
    host.replaceChildren(letterPanel(d, { onOpen: () => o.openDoc(m.id), onReply: () => void reply(d), onChanged: renderAll }), addMissing(m.id));
  };
  const asideBody = h('div', { class: 'la-scroll' });
  aside.append(assistHead(), asideBody);
  const select = (id: string, show: boolean) => {
    ui.selected = id;
    list.querySelectorAll<HTMLElement>('.ib-row').forEach(el => el.classList.toggle('sel', el.dataset.docId === id));
    if (wide()) void paintAssist(id, asideBody);
    else if (show) {
      const body = h('div', { class: 'la-sheet', 'data-testid': 'assist-sheet' });
      modal(t725('assist'), body, { wide: true });
      void paintAssist(id, body);
    }
  };

  // ---------- views and navigation ----------
  const inboxView = h('div', { class: 'ib-view', 'data-testid': 'view-inbox' },
    h('div', { class: 'ib-head' }, h('h2', {}, icon('inbox', 24), t725('smartInbox')), h('div', { class: 'ib-ctls' }, process, statusSel, sortSel)),
    o.tagBar, o.filter, list, h('div', { class: 'ib-widgets' }, missing, upcoming));
  const quick = h('nav', { class: 'ib-quick', 'aria-label': t725('quick') },
    ...([['camera', 'scanner', o.nav.scan], ['swap', 'converter', o.nav.convert], ['spark', 'ai', () => void openAi()], ['plus', 'newPdf', o.nav.newPdf]] as const).map(([ic, k, run]) =>
      h('button', { type: 'button', 'data-testid': 'quick-' + k, onclick: run }, icon(ic, 22), h('span', {}, t725(k)))));

  const selectedDoc = async () => { const m = ui.selected ? byId.get(ui.selected) : undefined; return m ? readDoc(m) : null; };
  let aiToggle: HTMLElement | null = null;
  const openAi = async (settings = false) => {
    const { attachAiControls } = await import('../ai/panel');
    aiToggle ??= attachAiControls(page, {
      title: () => (ui.selected ? byId.get(ui.selected)?.name : undefined) ?? 'DocsStudio',
      getDocumentText: async () => (await selectedDoc())?.text ?? '',
      getSelectedOrCurrentText: async () => (await selectedDoc())?.text ?? '',
    }).buttons[1];
    if (!page.classList.contains('ai-open')) aiToggle.click();
    if (settings && !page.querySelector('.ai-panel.settings-open')) page.querySelector<HTMLElement>('[data-testid="ai-settings-btn"]')?.click();
  };
  const readAloud = async () => {
    if (!ui.selected) { toast(t725('pickFirst'), 2500); return; }
    const { openReadAloudBar } = await import('../core/tts');
    openReadAloudBar(page, async () => (await selectedDoc())?.text ?? '');
  };
  const themeBtn = h('button', { type: 'button', class: 'icon-btn ib-theme', 'data-testid': 'theme-toggle', onclick: () => { setTheme(getTheme() === 'dark' ? 'light' : 'dark'); paintTheme(); } });
  const paintTheme = () => { const dark = getTheme() === 'dark', l = t725(dark ? 'themeLight' : 'themeDark'); themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon', 21)); themeBtn.title = l; themeBtn.setAttribute('aria-label', l); };
  paintTheme();
  const settings = () => {
    const theme = h('button', { class: 'btn', type: 'button', onclick: () => { themeBtn.click(); theme.textContent = themeBtn.title; } }, themeBtn.title);
    const m = modal(t725('settings'), h('div', { class: 'stack', 'data-testid': 'home-settings' },
      h('div', { class: 'ib-set' }, h('span', {}, t725('appearance')), theme),
      h('button', { class: 'btn', type: 'button', 'data-testid': 'settings-ai', onclick: () => { m.close(); void openAi(true); } }, icon('spark', 18), t725('aiKeys')),
      o.header.sync ? h('button', { class: 'btn', type: 'button', onclick: () => { m.close(); o.header.sync!.click(); } }, t725('driveSync')) : null,
      h('button', { class: 'btn', type: 'button', onclick: () => { m.close(); o.nav.backup(); } }, icon('shield', 18), 'Backup')));
  };
  const help = () => modal(t725('help'), h('div', { class: 'stack' }, h('p', {}, t725('help1')), h('p', {}, t725('help2')), h('p', {}, t725('help3')), h('p', { class: 'muted' }, t725('privacyT') + '. ' + t725('privacyS'))));

  const toList = () => { setView('inbox'); inboxView.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  const navBtns: [HTMLElement, HomeView | null][] = [];
  const nav = (ic: string, k: K725, run: () => void, view: HomeView | null = null, count?: number) => {
    const b = h('button', { type: 'button', 'data-testid': 'nav-' + k, onclick: run }, icon(ic), h('span', {}, t725(k)), count ? h('em', {}, String(count)) : null);
    navBtns.push([b, view]);
    return b;
  };
  const privacy = () => h('div', { class: 'ib-privacy', 'data-testid': 'privacy-badge' }, icon('shield', 26), h('div', {}, h('strong', {}, t725('privacyT')), h('small', {}, t725('privacyS'))));
  const side = h('nav', { class: 'ib-side', 'aria-label': 'DocsStudio' },
    nav('inbox', 'smartInbox', () => setView('inbox'), 'inbox'), nav('doc', 'documents', () => { ui.all = true; ui.group = null; ui.status = null; ui.kpi = null; renderAll(); toList(); }, null, o.docs.length),
    nav('folder', 'categories', () => setView('categories'), 'categories'), nav('calendar', 'calendar', () => setView('calendar'), 'calendar', due().length),
    nav('wallet', 'wallet', o.nav.wallet), nav('spark', 'ai', () => void openAi()), nav('sound', 'readAloud', () => void readAloud()), nav('compare', 'compare', o.nav.compare), nav('swap', 'converter', o.nav.convert),
    h('hr', {}), nav('gear', 'settings', settings), nav('help', 'help', help), privacy());
  const tabs = h('div', { class: 'ib-tabs', role: 'tablist' }, ...([['inbox', 'smartInbox'], ['categories', 'categories'], ['calendar', 'calendar']] as const).map(([v, k]) => {
    const b = h('button', { type: 'button', role: 'tab', 'data-testid': 'tab-' + v, onclick: () => setView(v) }, v === 'inbox' ? 'Inbox' : t725(k));
    navBtns.push([b, v]);
    return b;
  }));
  const bottom = h('nav', { class: 'ib-bottom', 'aria-label': 'DocsStudio' },
    ...([['home', 'home', () => { setView('inbox'); main.scrollTo({ top: 0, behavior: 'smooth' }); }], ['search', 'search', () => { main.scrollTo({ top: 0 }); o.search.input.focus(); }], ['doc', 'documents', toList], ['gear', 'settings', settings]] as const).map(([ic, k, run]) =>
      h('button', { type: 'button', 'data-testid': 'bottom-' + k, onclick: run }, icon(ic, 22), h('span', {}, t725(k)))));

  const main = h('div', { class: 'ib-main' },
    ...o.alerts, tabs, kpis,
    h('div', { class: 'ib-start' }, o.openButton, quick),
    inboxView, catView, calView,
    h('h2', { class: 'section' }, t725('tools')), ...o.extras, h('div', { class: 'ib-privacy-m' }, privacy()), ...o.foot);
  const page = h('div', { class: 'home' },
    h('header', { class: 'home-head' },
      h('div', { class: 'logo' }, h('img', { class: 'logo-img', src: './icons/icon-192.png', alt: '' })),
      h('div', { class: 'ib-brand' }, h('h1', {}, 'DocsStudio'), h('p', { class: 'muted' }, o.header.tagline)),
      h('div', { class: 'ib-search' }, o.search.input, o.search.results),
      o.header.offline ? h('span', { class: 'ib-offline', 'data-testid': 'offline-ready' }, icon('check', 16), t725('offlineOk')) : null,
      h('div', { class: 'ib-head-tools' }, o.header.sync, themeBtn, o.header.lang)),
    h('div', { class: 'ib-body' }, side, main, aside), bottom);

  function setView(v: HomeView) {
    ui.view = v;
    inboxView.style.display = v === 'inbox' ? '' : 'none';
    catView.style.display = v === 'categories' ? '' : 'none';
    calView.style.display = v === 'calendar' ? '' : 'none';
    for (const [b, w] of navBtns) if (w) { b.classList.toggle('on', w === v); if (b.getAttribute('role') === 'tab') b.setAttribute('aria-selected', String(w === v)); }
  }
  function renderAll() { renderKpis(); renderList(); renderWidgets(); renderCats(); renderCal(); }

  renderAll();
  setView(ui.view);
  void ensureRecords(o.docs).then(changed => {
    if (changed) renderAll();
    if (!wide()) return;
    // the letter that needs attention first opens by itself in the side panel
    const first = ui.selected ?? due().find(d => d.docId)?.docId ?? o.docs[0]?.id ?? null;
    if (first && page.isConnected) select(first, false); else void paintAssist(null, asideBody);
  }).catch(e => console.error(e));
  return { page, refreshRows: applyFilter, setView, selected: () => ui.selected, selectedDoc };
}
