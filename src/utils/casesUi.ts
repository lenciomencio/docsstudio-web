// Screens for cases, the guided document workflow and the personal dashboard.
import { h, modal, toast, confirmBox, ask } from '../ui';
import { listRecent, renameDoc, getMeta } from '../store';
import { t71, type K71 } from '../i18n71';
import { locale, getLang } from '../i18n';
import { formatIsoDE } from './holidays';
import { loadBills } from './billsTracker';
import { loadInboxMap } from './smartInbox';
import { loadContracts, saveContract } from './contracts';
import { loadExpirations, collectExpirations, getThresholds } from './expirations';
import { loadWalletCards } from './docWallet';
import { loadShifts, calcShiftNetHours } from './arbeitszeit';
import { loadTermine } from './behoerdenPro';
import { isDocLocked, isVaultSessionUnlocked } from '../core/vault';
import { buildDashboard, getDashPrefs, toggleDashCard, setDashHome, DASH_CARDS, type DashCard, type DashItem } from './dashboard';
import {
  CASE_ICONS, CASE_TYPES, loadCases, createCase, updateCase, deleteCase, linkDoc, unlinkDoc, linkBill, linkContract, addNote, addDeadline, buildCaseTimeline,
  runDocumentWorkflow, applyDocumentWorkflow, smartDocName, getNamePattern, setNamePattern, DEFAULT_NAME_PATTERN, analyzeCaseDocuments, buildCasePrompt,
  type CaseRec, type CaseType, type CaseStatus, type CaseDocText, type WorkflowPlan,
} from './cases';
import { extractRequests, summarizeOffline, type GermanDocType } from '../ai/localAi';
import { btn, field, inp, area, sel, check, muted, quote, saveIcs, isoLocal, isIso, eur } from './kit71';

export const deadlineLabel = (label: string) => {
  const map: Record<string, K71> = { 'Rok plaćanja': 'dlPay', 'Rok za otkaz / prigovor': 'dlCancel', 'Zvanični rok (Frist)': 'dlOfficial', 'Zakazani termin': 'dlAppt', 'Rok': 'dlOfficial', 'Deadline / Due date': 'dlOfficial', 'Pronađeni datum': 'dlDate', Frist: 'dlOfficial', letter: 'dlLetter' };
  return map[label] ? t71(map[label]) : label;
};
export const docTypeLabel = (d: GermanDocType) => t71(('dt_' + d) as K71);
export const caseTypeLabel = (c: CaseType) => t71(('ct_' + c) as K71);
const statusLabel = (s: CaseStatus) => t71(('cs_' + s) as K71);
const STATUS_COLOR: Record<CaseStatus, string> = { open: '#2563eb', waiting: '#d97706', resolved: '#16a34a' };
const openDoc = (id: string) => { location.hash = '#/edit/' + encodeURIComponent(id); };
const day = (n?: number) => (n === undefined ? '' : n < 0 ? t71('overdue', { n: -n }) : n === 0 ? t71('today') : t71('inDays', { n }));

// ---------- cases ----------
export async function openCasesModal(o: { caseId?: string; onChanged?: () => void } = {}) {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'cases-modal' });
  modal(t71('hubCases'), wrap, { wide: true, onClose: o.onChanged });
  let showArchived = false;
  const list = () => {
    const all = loadCases();
    const shown = all.filter(c => showArchived === c.archived);
    const title = inp('case-new-title', '', { placeholder: t71('caseTitlePh') });
    const type = sel('case-new-type', CASE_TYPES.map(c => ({ value: c, label: CASE_ICONS[c] + ' ' + caseTypeLabel(c) })), 'finanzamt');
    wrap.replaceChildren(
      muted(t71('casesIntro')),
      h('div', { class: 'v6-form-grid' }, title, type, btn('➕ ' + t71('caseNew'), 'case-add-btn', () => { detail(createCase({ title: title.value.trim() || caseTypeLabel(type.value as CaseType), type: type.value as CaseType }).id); }, 'primary')),
      h('div', { class: 'v6-list' }, ...(shown.length ? shown.map(c => h('button', { class: 'v6-card k71-row', type: 'button', 'data-testid': 'case-row', onclick: () => detail(c.id) },
        h('span', { class: 'v6-card-head' }, h('strong', {}, CASE_ICONS[c.type] + ' ' + c.title), h('span', { class: 'v6-pill', style: { background: STATUS_COLOR[c.status], color: '#fff' } }, statusLabel(c.status))),
        h('small', { class: 'muted' }, t71('caseCounts', { d: c.docs.length, r: c.deadlines.filter(x => !x.done).length }) + (c.nextStep ? ' · → ' + c.nextStep : '')))) : [muted(t71('casesEmpty'))])),
      all.some(c => c.archived) || showArchived ? btn(showArchived ? t71('showActive') : t71('showArchived'), 'case-archived-toggle', () => { showArchived = !showArchived; list(); }) : '',
    );
  };
  const detail = async (id: string) => {
    const c = loadCases().find(x => x.id === id);
    if (!c) return list();
    const again = () => { void detail(id); };
    const [recent, bills, contracts] = [await listRecent(), loadBills(), loadContracts()];
    const vis = recent.filter(m => isVaultSessionUnlocked() || !isDocLocked(m.id));
    const status = sel('case-status', (['open', 'waiting', 'resolved'] as CaseStatus[]).map(s => ({ value: s, label: statusLabel(s) })), c.status);
    status.onchange = () => { updateCase(id, { status: status.value as CaseStatus }); };
    const next = inp('case-next', c.nextStep, { placeholder: t71('caseNextPh') }); next.onchange = () => { updateCase(id, { nextStep: next.value.trim() }); };
    const ref = inp('case-ref', c.ref); ref.onchange = () => { updateCase(id, { ref: ref.value.trim() }); };
    const pick = (testid: string, label: string, opts: { value: string; label: string }[], add: (v: string) => void) => {
      if (!opts.length) return '';
      const s = sel(testid, [{ value: '', label }, ...opts], '');
      s.onchange = () => { if (s.value) { add(s.value); again(); } };
      return s;
    };
    const role = sel('case-doc-role', [{ value: 'in', label: '📥 ' + t71('tl_letter') }, { value: 'out', label: '📤 ' + t71('tl_reply') }], 'in');
    const tl = buildCaseTimeline(c, { bills, contracts });
    const ICON = { letter: '📥', reply: '📤', deadline: '⏰', bill: '🧾', payment: '✅', contract: '📑', note: '📝' };
    const noteIn = inp('case-note', '', { placeholder: t71('caseNotePh') });
    const dlDate = inp('case-dl-date', '', { type: 'date' }), dlText = inp('case-dl-text', '', { placeholder: t71('deadline') });
    const intel = h('div', {});
    wrap.replaceChildren(
      h('div', { class: 'row wrap' }, btn('‹ ' + t71('hubCases'), 'case-back', list),
        btn('✎', 'case-rename', async () => { const n = await ask(t71('caseTitlePh'), { value: c.title }); if (n?.trim()) { updateCase(id, { title: n.trim() }); again(); } }),
        btn(c.archived ? t71('unarchive') : '🗄️ ' + t71('archive'), 'case-archive', () => { updateCase(id, { archived: !c.archived }); list(); }),
        btn('🗑', 'case-delete', async () => { if (await confirmBox(c.title, t71('caseDeleteAsk'))) { deleteCase(id); list(); } })),
      h('h3', { 'data-testid': 'case-title' }, CASE_ICONS[c.type] + ' ' + c.title),
      h('div', { class: 'v6-form-grid' }, field(t71('status'), status), field(t71('caseNext'), next), field(t71('refNo'), ref)),
      h('strong', {}, '🕒 ' + t71('timeline')),
      h('div', { class: 'k71-timeline', 'data-testid': 'case-timeline' }, ...(tl.length ? tl.map(e => h('div', { class: 'k71-tl ' + e.kind + (e.done ? ' done' : '') },
        h('span', { class: 'k71-tl-date' }, formatIsoDE(e.iso)), h('span', { class: 'k71-tl-text' }, ICON[e.kind] + ' ' + t71(('tl_' + e.kind) as K71) + ': ' + (e.kind === 'deadline' ? deadlineLabel(e.text) : e.text)),
        e.kind === 'letter' || e.kind === 'reply' ? h('span', { class: 'row' }, btn(t71('open'), 'case-open-doc', () => openDoc(e.refId!)), btn('✕', 'case-unlink-doc', () => { unlinkDoc(id, e.refId!); again(); }))
          : e.kind === 'deadline' ? h('span', { class: 'row' }, btn('📅', 'case-dl-ics', () => saveIcs(c.title, [{ title: c.title + ': ' + deadlineLabel(e.text), iso: e.iso }])), btn(e.done ? '↺' : '✓', 'case-dl-done', () => { updateCase(id, x => { const d = x.deadlines.find(y => y.id === e.refId); if (d) d.done = !d.done; }); again(); })) : null)) : [muted(t71('timelineEmpty'))])),
      h('strong', {}, '🔗 ' + t71('linkTo')),
      h('div', { class: 'v6-form-grid' }, role,
        pick('case-link-doc', '📄 ' + t71('linkDoc'), vis.filter(m => !c.docs.some(d => d.id === m.id)).map(m => ({ value: m.id, label: m.name })), v => { const m = vis.find(x => x.id === v)!; linkDoc(id, { id: v, name: m.name, role: role.value as 'in' | 'out', dateISO: isoLocal(new Date(m.updated)) }); }),
        pick('case-link-bill', '🧾 ' + t71('linkBill'), bills.filter(b => !c.billIds.includes(b.id)).map(b => ({ value: b.id, label: b.vendor + ' ' + eur(b.amountEur) })), v => { linkBill(id, v); }),
        pick('case-link-contract', '📑 ' + t71('linkContract'), contracts.filter(k => !c.contractIds.includes(k.id)).map(k => ({ value: k.id, label: k.provider })), v => { linkContract(id, v); const k = contracts.find(x => x.id === v); if (k) saveContract({ ...k, caseId: id }); })),
      h('div', { class: 'row' }, noteIn, btn('📝 ' + t71('addNote'), 'case-add-note', () => { if (noteIn.value.trim()) { addNote(id, noteIn.value); again(); } })),
      h('div', { class: 'row wrap' }, dlDate, dlText, btn('⏰ ' + t71('addDeadline'), 'case-add-dl', () => { if (isIso(dlDate.value)) { addDeadline(id, { iso: dlDate.value, label: dlText.value.trim() || t71('deadline') }); again(); } })),
      c.docs.length >= 2 ? h('div', { class: 'row wrap' }, btn('🔎 ' + t71('intelOffline'), 'case-intel', () => showIntel(c, intel), 'primary'), btn('✨ ' + t71('intelAi'), 'case-intel-ai', () => showIntelAi(c, intel))) : '',
      intel);
  };
  const texts = async (c: CaseRec): Promise<CaseDocText[]> => {
    const { loadDocPages } = await import('../core/pdftext');
    const out: CaseDocText[] = [];
    for (const d of c.docs) if (isVaultSessionUnlocked() || !isDocLocked(d.id)) out.push({ id: d.id, name: d.name, pages: (await loadDocPages(d.id)).filter(p => p.text.trim()) });
    return out;
  };
  const showIntel = async (c: CaseRec, box: HTMLElement) => {
    box.replaceChildren(muted(t71('working')));
    const docs = await texts(c);
    const r = analyzeCaseDocuments(docs);
    const src = (s: { doc: string; page: number }) => s.doc + ', ' + t71('pageN', { n: s.page });
    box.replaceChildren(h('div', { class: 'v6-card', 'data-testid': 'case-intel-result' },
      h('strong', {}, '⚠️ ' + t71('conflicts')),
      ...(r.conflicts.length ? r.conflicts.map(k => h('div', { class: 'v6-alert warn', 'data-testid': 'case-conflict' }, h('div', {}, h('strong', {}, k.kind === 'deadline' ? deadlineLabel(k.label) : k.label), ...k.values.map(v => h('div', {}, (k.kind === 'deadline' ? formatIsoDE(v.value) : v.value) + ' (' + src(v.src) + ')'))))) : [muted(t71('noConflicts'))]),
      h('strong', {}, '🕒 ' + t71('jointTimeline')),
      ...r.timeline.map(e => h('div', { class: 'v6-subrow' }, h('span', {}, formatIsoDE(e.iso) + ' · ' + deadlineLabel(e.label)), h('small', { class: 'muted' }, src(e.src)))),
      ...docs.filter(d => !d.pages.length).map(d => h('div', { class: 'v6-warn-line' }, d.name + ': ' + t71('noText')))));
  };
  const showIntelAi = async (c: CaseRec, box: HTMLElement) => {
    const { askConfiguredAi, uiLangName } = await import('../ai/panel');
    const p = buildCasePrompt(await texts(c), uiLangName());
    box.replaceChildren(muted(t71('working')));
    try {
      const a = await askConfiguredAi(c.title, p.question, p.context);
      const { renderMarkdown } = await import('../ai/md');
      box.replaceChildren(a === null ? '' : h('div', { class: 'v6-card' }, renderMarkdown(a), muted(t71('aiCheck'))));
    } catch (e) { box.replaceChildren(h('p', { class: 'error' }, (e as Error).message)); }
  };
  if (o.caseId) await detail(o.caseId); else list();
}

// ---------- guided workflow ----------
/** Offline explanation in the app language; quotes from the letter stay in German. */
export function explainOffline(plan: WorkflowPlan, text: string): HTMLElement {
  const req = extractRequests(text, 4), sum = summarizeOffline(text, 3);
  const nx: K71 = plan.deadlines.length ? (plan.docType === 'Bescheid' ? 'nx_bescheid' : plan.docType === 'Rechnung' || plan.docType === 'Mahnung' ? 'nx_pay' : 'nx_reply') : plan.docType === 'Rechnung' || plan.docType === 'Mahnung' ? 'nx_pay' : req.length ? 'nx_reply' : 'nx_file';
  return h('div', { class: 'stack k71-tight', 'data-testid': 'wf-explain' },
    h('div', {}, t71('exIntro', { type: docTypeLabel(plan.docType), issuer: plan.issuer.replace(/_/g, ' ') || t71('unknown') }) + (plan.amount ? ' ' + t71('exAmount', { a: eur(plan.amount) }) : '')),
    req.length ? h('div', {}, h('strong', {}, t71('exAsked')), ...req.map(quote)) : h('div', {}, h('strong', {}, t71('exSummary')), ...sum.map(quote)),
    h('div', {}, h('strong', {}, t71('caseNext') + ': '), t71(nx)),
    muted(t71('offlineNote')));
}

export async function openWorkflowModal(o: { docId: string; docName: string; getText: () => Promise<string>; ocr?: (onP: (a: number, b: number) => void) => Promise<string>; onRename?: (name: string) => Promise<void> | void; onChanged?: () => void }) {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'workflow-modal' }, muted(t71('working')));
  const m = modal(t71('wfTitle'), wrap, { wide: true });
  let text = await o.getText().catch(() => '');
  const step = (n: number, title: string, ...body: (HTMLElement | string | null)[]) => h('section', { class: 'v6-card k71-step', 'data-testid': 'wf-step-' + n }, h('strong', {}, h('span', { class: 'k71-num' }, String(n)), ' ' + title), ...body);
  const render = () => {
    const plan = runDocumentWorkflow({ docId: o.docId, docName: o.docName, text });
    const cases = loadCases().filter(c => !c.archived);
    const date = inp('wf-date', plan.letterDateISO ?? isoLocal(), { type: 'date' });
    const pattern = inp('wf-pattern', getNamePattern());
    const name = inp('wf-name', plan.fileName);
    const rename = () => { name.value = smartDocName({ dateISO: isIso(date.value) ? date.value : isoLocal(), issuer: plan.issuer, type: plan.docType, ref: plan.ref, amount: plan.amount }, pattern.value.trim() || DEFAULT_NAME_PATTERN); };
    date.onchange = rename; pattern.oninput = rename;
    const cs = sel('wf-case', [{ value: 'new', label: '➕ ' + t71('caseNew') }, ...cases.map(c => ({ value: c.id, label: CASE_ICONS[c.type] + ' ' + c.title })), { value: '', label: t71('noCase') }], plan.suggestedCaseId ?? 'new');
    const newTitle = inp('wf-case-title', plan.suggestedCaseTitle);
    const sync = () => { newTitle.style.display = cs.value === 'new' ? '' : 'none'; };
    cs.onchange = sync; sync();
    const dls = plan.deadlines.map((d, i) => ({ d, c: check(formatIsoDE(d.iso) + ' · ' + deadlineLabel(d.label) + (d.rolled ? ' (' + formatIsoDE(d.rawISO) + ' → § 193 BGB)' : ''), 'wf-dl-' + i, d.confirmed) }));
    const manual = inp('wf-dl-manual', '', { type: 'date' });
    const cal = check(t71('wfIcs'), 'wf-ics', false), arch = check(t71('wfArchive'), 'wf-archive', true);
    const err = h('p', { class: 'error', style: { display: 'none' } });
    const ai = h('div', {});
    wrap.replaceChildren(
      step(1, t71('wfText'), plan.needsOcr ? h('div', { class: 'v6-alert warn' }, h('span', {}, t71('wfNoText')), o.ocr ? btn('🔠 OCR', 'wf-ocr', async () => {
        const note = muted(t71('working')); wrap.replaceChildren(note);
        try { text = await o.ocr!((a, b) => { note.textContent = 'OCR ' + a + ' / ' + b; }); } catch (e) { toast((e as Error).message, 4000); }
        render();
      }, 'primary') : null) : h('div', { class: 'v6-alert ok' }, t71('wfTextOk'))),
      step(2, t71('wfFound'), h('div', { class: 'v6-form-grid', 'data-testid': 'wf-found' }, ...([['issuer', plan.issuer.replace(/_/g, ' ') || t71('unknown')], ['docType', docTypeLabel(plan.docType)], ['refNo', plan.ref || '—'], ['amount', plan.amount ? eur(plan.amount) : '—']] as [K71, string][]).map(([k, v]) => h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, t71(k)), h('strong', {}, v))))),
      step(3, t71('wfName'), h('div', { class: 'v6-form-grid' }, field(t71('letterDate'), date), field(t71('wfPattern'), pattern)), name, muted('{YYYY} {MM} {DD} {Issuer} {Type} {Ref} {Amount}')),
      step(4, t71('wfExplain'), explainOffline(plan, text), btn('✨ ' + t71('wfAi'), 'wf-ai', async () => {
        ai.replaceChildren(muted(t71('working')));
        try {
          const { askConfiguredAi, uiLangName } = await import('../ai/panel');
          const a = await askConfiguredAi(o.docName, 'Explain this official letter in simple ' + uiLangName() + ': what is wanted, deadlines, amounts, next step. Quote the decisive German sentences. This is information, not legal advice.', text);
          const { renderMarkdown } = await import('../ai/md');
          ai.replaceChildren(a === null ? '' : h('div', { class: 'v6-card' }, renderMarkdown(a)));
        } catch (e) { ai.replaceChildren(h('p', { class: 'error' }, (e as Error).message)); }
      }), ai),
      step(5, t71('wfCase'), cs, newTitle),
      step(6, t71('wfDeadline'), ...(dls.length ? dls.map(x => x.c.el) : [muted(t71('wfNoDeadline'))]), field(t71('wfOtherDate'), manual), cal.el, muted(t71('checkOriginal'))),
      step(7, t71('archive'), arch.el), err,
      h('div', { class: 'row end' }, btn(t71('cancel'), 'wf-cancel', () => m.close()), btn('✓ ' + t71('wfApply'), 'wf-apply', async () => {
        const chosen = dls.filter(x => x.c.box.checked).map(x => ({ iso: x.d.iso, label: x.d.label }));
        if (isIso(manual.value)) chosen.push({ iso: manual.value, label: 'Rok' });
        try {
          const wasName = o.docName;
          const p = { ...plan, letterDateISO: isIso(date.value) ? date.value : plan.letterDateISO };
          const r = applyDocumentWorkflow(p, { fileName: name.value, caseId: cs.value && cs.value !== 'new' ? cs.value : null, newCaseTitle: cs.value === 'new' ? newTitle.value.trim() || p.suggestedCaseTitle : undefined, deadlines: chosen, archive: arch.box.checked }, text);
          setNamePattern(pattern.value);
          if (r.name !== wasName) { if (o.onRename) await o.onRename(r.name); else await renameDoc(o.docId, r.name); }
          if (cal.box.checked && chosen.length) saveIcs(r.name, chosen.map(d => ({ title: (r.caseRec?.title ?? r.name) + ': ' + deadlineLabel(d.label), iso: d.iso, description: r.name })));
          m.close(); toast(t71('wfDone', { name: r.name }), 3200); o.onChanged?.();
        } catch (e) { err.textContent = (e as Error).message; err.style.display = ''; }
      }, 'primary')));
  };
  render();
}
/** Starts the guided workflow for a document that is not open. */
export async function openWorkflowForDoc(id: string, onChanged?: () => void) {
  const meta = await getMeta(id);
  if (!meta) return;
  const { loadDocPages, ocrPdfPages } = await import('../core/pdftext');
  await openWorkflowModal({
    docId: id, docName: meta.name, onChanged, getText: async () => (await loadDocPages(id, 15)).map(p => p.text).join('\n\n'),
    ocr: meta.type === 'pdf' ? async onP => {
      const { getData } = await import('../store');
      const { autoOcrLangs } = await import('../core/ocr');
      const d = await getData<any>(id);
      const out: string[] = [];
      for (const s of d?.srcs ?? []) out.push(...(await ocrPdfPages(s, autoOcrLangs(getLang()), onP)).map(p => p.text));
      return out.join('\n\n');
    } : undefined,
  });
}

// ---------- dashboard ----------
async function gather(now = new Date()) {
  const contracts = loadContracts();
  const th = getThresholds();
  const locked = (id?: string) => !!id && !isVaultSessionUnlocked() && isDocLocked(id);
  const inbox = Object.fromEntries(Object.entries(loadInboxMap()).filter(([id]) => !locked(id)));
  return buildDashboard({
    inbox, cases: loadCases(), bills: loadBills(), shifts: loadShifts(), contracts, termine: loadTermine(),
    expiring: collectExpirations(loadExpirations(), await loadWalletCards(), contracts, now, th), hoursOf: s => calcShiftNetHours(s.startTime, s.endTime, s.breakMin),
  }, now);
}
const CARD_ICON: Record<DashCard, string> = { deadlines: '⏰', cases: '📂', bills: '🧾', renewals: '🔁', hours: '⏱️', expiring: '🪪' };
const cardLabel = (c: DashCard) => t71(('dc_' + c) as K71);

/** Compact strip for the home screen; a tap opens the full overview. */
export async function dashboardStrip(onChanged: () => void): Promise<HTMLElement | null> {
  const p = getDashPrefs();
  if (!p.home) return null;
  const d = await gather();
  const val: Record<DashCard, string> = { deadlines: String(d.deadlines.length), cases: String(d.cases.length), bills: d.bills.length ? eur(d.billsTotal) : '0', renewals: String(d.renewals.length), hours: d.hours + ' h', expiring: String(d.expiring.length) };
  return h('button', { class: 'k71-strip', type: 'button', 'data-testid': 'home-dashboard-strip', 'aria-label': t71('dashTitle'), onclick: () => openDashboardModal(onChanged) },
    h('strong', {}, '📊 ' + t71('dashTitle')),
    h('span', { class: 'k71-strip-items' }, ...DASH_CARDS.filter(c => !p.hidden.includes(c)).map(c => h('span', { class: 'k71-chip' + (c === 'deadlines' && d.deadlines.some(x => (x.days ?? 99) <= 3) ? ' hot' : ''), title: cardLabel(c) }, CARD_ICON[c] + ' ' + val[c]))));
}

export async function openDashboardModal(onChanged?: () => void) {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'dashboard-modal' });
  const m = modal(t71('dashTitle'), wrap, { wide: true, onClose: onChanged });
  const render = async () => {
    const p = getDashPrefs(), d = await gather();
    const rows = (a: DashItem[]) => a.length ? a.slice(0, 8).map(x => h('div', { class: 'v6-subrow' }, h('span', {}, x.text.replace(/: (.+)$/, (_, l) => ': ' + deadlineLabel(l))), h('span', { class: 'row' }, x.iso ? h('span', { class: 'v6-pill' + ((x.days ?? 9) < 0 ? ' overdue' : (x.days ?? 9) <= 3 ? ' urgent' : (x.days ?? 9) <= 7 ? ' soon' : '') }, formatIsoDE(x.iso) + ' · ' + day(x.days)) : null,
      x.caseId ? btn('📂', 'dash-open-case', () => { m.close(); void openCasesModal({ caseId: x.caseId, onChanged }); }) : x.docId ? btn('📄', 'dash-open-doc', () => openDoc(x.docId!)) : null))) : [muted(t71('nothingHere'))];
    const body: Record<DashCard, () => HTMLElement[]> = {
      deadlines: () => rows(d.deadlines), cases: () => rows(d.cases), renewals: () => rows(d.renewals), expiring: () => rows(d.expiring),
      bills: () => [...(d.bills.length ? [h('strong', {}, eur(d.billsTotal))] : []), ...rows(d.bills)],
      hours: () => [h('div', {}, h('strong', {}, d.hours + ' h'), ' · ' + t71('shiftsN', { n: d.shifts }) + ' · ' + new Date().toLocaleDateString(locale(), { month: 'long', year: 'numeric' }))],
    };
    const home = check(t71('dashHome'), 'dash-home-toggle', p.home);
    home.box.onchange = () => setDashHome(home.box.checked);
    wrap.replaceChildren(
      h('div', { class: 'k71-dash' }, ...DASH_CARDS.filter(c => !p.hidden.includes(c)).map(c => h('section', { class: 'v6-card', 'data-testid': 'dash-card-' + c }, h('strong', {}, CARD_ICON[c] + ' ' + cardLabel(c)), ...body[c]()))),
      h('details', {}, h('summary', { 'data-testid': 'dash-config' }, '⚙️ ' + t71('dashConfig')), home.el, ...DASH_CARDS.map(c => { const k = check(CARD_ICON[c] + ' ' + cardLabel(c), 'dash-toggle-' + c, !p.hidden.includes(c)); k.box.onchange = () => { toggleDashCard(c); void render().then(() => wrap.querySelector('details')?.setAttribute('open', '')); }; return k.el; })));
  };
  await render();
}
