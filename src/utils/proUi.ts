// Screens for the Bescheid analyzer, appointments, contracts, cancellation letters and expiry dates.
import { h, modal, toast, confirmBox } from '../ui';
import { t71, type K71 } from '../i18n71';
import { listRecent } from '../store';
import { printDocument } from '../android';
import { formatIsoDE, BUNDESLAENDER, getSelectedBundesland, setSelectedBundesland, type BundeslandCode } from './holidays';
import { analyzeBescheid, loadTermine, saveTermin, deleteTermin, newTermin, terminSummaryBlocks, TERMIN_DOCS, TERMIN_KINDS, type TerminKind, type TerminRec, type TerminItem } from './behoerdenPro';
import { loadCases, addDeadline, linkDoc, linkContract, buildCaseTimeline, addNote } from './cases';
import { deadlineLabel } from './casesUi';
import { CONTRACT_DEFAULTS, CONTRACT_TYPES, loadContracts, saveContract, deleteContract, nextCancellation, buildKuendigung, needsPaperSignature, type ContractRec, type ContractType, type NoticeUnit } from './contracts';
import { ALL_THRESHOLDS, EXPIRY_KINDS, URGENCY_COLOR, addExpiration, collectExpirations, deleteExpiration, expiryIcs, getThresholds, loadExpirations, setThresholds, type ExpiryKind, type ExpiryView } from './expirations';
import { loadWalletCards } from './docWallet';
import { loadFormsProfile } from '../core/forms';
import { exportFile } from '../share';
import { btn, field, inp, area, sel, check, muted, quote, saveIcs, isoLocal, isIso, eur, storeNewWord } from './kit71';

const pdfOf = async (blocks: import('../core/docmodel').Block[]) => {
  const [{ blocksToPdf }, { loadFonts }] = await Promise.all([import('../core/docmodel'), import('../fonts')]);
  return blocksToPdf(blocks, await loadFonts());
};
const caseSel = (testid: string, value = '') => sel(testid, [{ value: '', label: t71('noCase') }, ...loadCases().filter(c => !c.archived).map(c => ({ value: c.id, label: c.title }))], value);

// ---------- Bescheid ----------
export async function openBescheidModal(o: { text?: string; docName?: string; docId?: string } = {}) {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'bescheid-modal' });
  modal(t71('hubBescheid'), wrap, { wide: true });
  const text = area('bescheid-text', o.text ?? '', o.text ? 3 : 7);
  text.placeholder = t71('bsPaste');
  const land = sel('bescheid-land', BUNDESLAENDER.map(b => ({ value: b.code, label: b.name })), getSelectedBundesland());
  const out = h('div', { class: 'v6-list' });
  const pick = sel('bescheid-doc', [{ value: '', label: '📄 ' + t71('bsPickDoc') }, ...(await listRecent()).map(m => ({ value: m.id, label: m.name }))]);
  pick.onchange = async () => { if (!pick.value) return; const { loadDocPages } = await import('../core/pdftext'); text.value = (await loadDocPages(pick.value, 20)).map(p => p.text).join('\n\n'); o.docId = pick.value; o.docName = pick.selectedOptions[0].text; if (!text.value.trim()) toast(t71('noText'), 3500); run(); };
  const run = () => {
    if (!text.value.trim()) { out.replaceChildren(); return; }
    const b = analyzeBescheid(text.value, { land: land.value as BundeslandCode });
    const sec = (title: string, testid: string, ...c: (HTMLElement | string | null)[]) => h('section', { class: 'v6-card', 'data-testid': testid }, h('strong', {}, title), ...c);
    const read = (s: string) => h('div', { class: 'k71-read' }, h('small', { class: 'muted' }, t71('ourReading')), h('div', {}, s));
    const cite = (a: string[]) => (a.length ? h('div', {}, h('small', { class: 'muted' }, t71('verbatim')), ...a.map(quote)) : null);
    const OUT = { approved: '✅ ', rejected: '⛔ ', partial: '🟡 ', unknown: '❔ ' };
    const title = (b.authority || o.docName || b.kind);
    const cs = caseSel('bescheid-case');
    const dates = [...(b.remedy?.effectiveISO ? [{ iso: b.remedy.effectiveISO, label: b.remedy.kind }] : []), ...b.deadlines.map(d => ({ iso: d.iso, label: d.label }))];
    out.replaceChildren(
      h('div', { class: 'v6-alert info', 'data-testid': 'bescheid-disclaimer' }, 'ℹ️ ' + t71('notLegal')),
      sec(b.kind + (b.authority ? ' · ' + b.authority : ''), 'bs-head', h('div', { class: 'muted' }, t71('letterDate') + ': ' + (b.letterDateISO ? formatIsoDE(b.letterDateISO) : t71('unknown')) + (b.ref ? ' · ' + t71('refNo') + ': ' + b.ref : '')), ...b.amounts.map(a => h('div', { class: 'v6-subrow' }, h('span', {}, a.label || t71('amount')), h('strong', {}, eur(a.value))))),
      sec(t71('bsOutcome'), 'bs-outcome', read(OUT[b.outcome] + t71(('oc_' + b.outcome) as K71)), cite(b.outcomeQuotes)),
      sec(t71('bsDuties'), 'bs-duties', b.obligations.length ? cite(b.obligations) : muted(t71('nothingFound'))),
      sec(t71('bsRemedy'), 'bs-remedy', ...(b.remedy ? [read(b.remedy.kind + ': ' + (b.remedy.effectiveISO ? t71('bsUntil', { d: formatIsoDE(b.remedy.effectiveISO) }) + (b.remedy.rolled ? ' (' + formatIsoDE(b.remedy.rawISO!) + ' → § 193 BGB, ' + land.value + ')' : '') : t71('bsNoDate')) + (b.remedy.assumed ? ' ' + t71('bsAssumed') : '')), muted(t71('bsCautious')), cite([b.remedy.quote])] : [muted(t71('nothingFound'))])),
      sec(t71('deadlines'), 'bs-deadlines', ...(b.deadlines.length ? b.deadlines.flatMap(d => [read(formatIsoDE(d.iso) + (d.rolled ? ' (' + formatIsoDE(d.rawISO) + ' → § 193 BGB, ' + land.value + ')' : '') + ' · ' + deadlineLabel(d.label)), quote(d.quote)]) : [muted(t71('nothingFound'))])),
      sec(t71('bsMissing'), 'bs-missing', b.missing.length ? h('ul', { class: 'v6-ul' }, ...b.missing.map(x => h('li', {}, x.germanTerm))) : muted(t71('nothingFound')), cite(b.missingQuotes)),
      dates.length ? h('div', { class: 'row wrap' }, cs, btn('📂 ' + t71('saveToCase'), 'bs-save-case', () => {
        if (!cs.value) { toast(t71('pickCase'), 2500); return; }
        if (o.docId) linkDoc(cs.value, { id: o.docId, name: o.docName ?? b.kind, dateISO: b.letterDateISO ?? undefined });
        for (const d of dates) addDeadline(cs.value, { ...d, docId: o.docId });
        toast(t71('saved'), 2000);
      }), btn('📅 .ics', 'bs-ics', () => saveIcs(title, dates.map(d => ({ title: title + ': ' + deadlineLabel(d.label), iso: d.iso }))))) : '');
  };
  land.onchange = () => { setSelectedBundesland(land.value as BundeslandCode); run(); };
  wrap.append(muted(t71('bsIntro')), h('div', { class: 'v6-form-grid' }, pick, land), text, h('div', { class: 'row wrap' }, btn('🔎 ' + t71('analyze'), 'bescheid-run', run, 'primary'), btn('✨ ' + t71('wfAi'), 'bescheid-ai', async () => {
    try {
      const { askConfiguredAi, uiLangName } = await import('../ai/panel');
      const a = await askConfiguredAi(o.docName ?? 'Bescheid', 'Analyse this German official notice in ' + uiLangName() + '. Sections: decision (approved / rejected), duties, deadlines, legal remedy, missing documents. For each point give first the exact German quote, then your interpretation, clearly separated. End with the note that this is not legal advice.', text.value);
      const { renderMarkdown } = await import('../ai/md');
      if (a) out.prepend(h('div', { class: 'v6-card' }, renderMarkdown(a), muted(t71('aiCheck'))));
    } catch (e) { toast((e as Error).message, 4500); }
  })), out);
  run();
}

// ---------- appointments ----------
const docLabel = (i: TerminItem) => (i.doc ? TERMIN_DOCS[i.doc] : i.label ?? '');
const docLabelTr = (i: TerminItem) => (i.doc ? TERMIN_DOCS[i.doc] + ' · ' + t71(('td_' + i.doc) as K71) : i.label ?? '');
export function openTerminModal(onChanged?: () => void) {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'termin-modal' });
  modal(t71('hubTermin'), wrap, { wide: true, onClose: onChanged });
  const kindLabel = (k: TerminKind) => t71(('tk_' + k) as K71);
  const list = () => {
    const kind = sel('termin-kind', TERMIN_KINDS.map(k => ({ value: k, label: kindLabel(k) })), 'buergeramt');
    const all = loadTermine();
    wrap.replaceChildren(muted(t71('tmIntro')), h('div', { class: 'row wrap' }, kind, btn('➕ ' + t71('tmNew'), 'termin-add', () => { const t = newTermin(kind.value as TerminKind); t.title = kindLabel(t.kind); saveTermin(t); edit(t); }, 'primary')),
      ...(all.length ? all.map(t => h('button', { class: 'v6-card k71-row', type: 'button', 'data-testid': 'termin-row', onclick: () => edit(t) }, h('strong', {}, t.title || kindLabel(t.kind)), h('small', { class: 'muted' }, formatIsoDE(t.dateISO) + ' ' + t.time + ' · ✓ ' + t.checklist.filter(c => c.done).length + '/' + t.checklist.length))) : [muted(t71('nothingHere'))]));
  };
  const edit = (t: TerminRec) => {
    const save = () => { saveTermin(t); };
    const bind = (k: 'title' | 'dateISO' | 'time' | 'place' | 'number' | 'pin' | 'notes', el: HTMLInputElement | HTMLTextAreaElement) => { el.onchange = () => { t[k] = el.value.trim(); save(); }; return el; };
    const cs = caseSel('termin-case', t.caseId); cs.onchange = () => { t.caseId = cs.value || undefined; save(); edit(t); };
    const c = loadCases().find(x => x.id === t.caseId);
    const addDoc = inp('termin-doc-new', '', { placeholder: t71('tmAddDoc') }), addQ = inp('termin-q-new', '', { placeholder: t71('tmAddQ') });
    const summary = () => pdfOf(terminSummaryBlocks(t, { heading: t71('hubTermin'), when: t71('tmWhen'), place: t71('tmPlace'), number: t71('tmNumber'), docs: t71('tmDocs'), questions: t71('tmQuestions'), caseDocs: t71('tmCaseDocs'), timeline: t71('timeline'), notes: t71('notes'), docLabel }, c ? { title: c.title, ref: c.ref, nextStep: c.nextStep, docs: c.docs, timeline: buildCaseTimeline(c) } : undefined));
    wrap.replaceChildren(
      h('div', { class: 'row wrap' }, btn('‹ ' + t71('back'), 'termin-back', list), btn('🗑', 'termin-delete', async () => { if (await confirmBox(t.title, t71('deleteAsk'))) { deleteTermin(t.id); list(); } })),
      h('div', { class: 'v6-form-grid' }, field(t71('title'), bind('title', inp('termin-title', t.title))), field(t71('date'), bind('dateISO', inp('termin-date', t.dateISO, { type: 'date' }))), field(t71('time'), bind('time', inp('termin-time', t.time, { type: 'time' }))), field(t71('tmPlace'), bind('place', inp('termin-place', t.place))), field(t71('tmNumber'), bind('number', inp('termin-number', t.number))), field('PIN', bind('pin', inp('termin-pin', t.pin))), field(t71('hubCases'), cs)),
      h('section', { class: 'v6-card' }, h('strong', {}, '📋 ' + t71('tmDocs')), ...t.checklist.map((i, n) => { const k = check(docLabelTr(i), 'termin-doc-' + n, i.done); k.box.onchange = () => { i.done = k.box.checked; save(); }; return h('div', { class: 'row k71-between' }, k.el, btn('✕', 'termin-doc-del', () => { t.checklist.splice(n, 1); save(); edit(t); })); }), h('div', { class: 'row' }, addDoc, btn('➕', 'termin-doc-add', () => { if (addDoc.value.trim()) { t.checklist.push({ label: addDoc.value.trim(), done: false }); save(); edit(t); } })), ...(c?.docs.length ? [muted(t71('tmCaseDocs') + ': ' + c.docs.map(d => d.name).join(', '))] : [])),
      h('section', { class: 'v6-card' }, h('strong', {}, '❓ ' + t71('tmQuestions')), muted(t71('tmQHint')), ...t.questions.map((q, n) => h('div', { class: 'row k71-between' }, h('span', { lang: 'de' }, q), btn('✕', 'termin-q-del', () => { t.questions.splice(n, 1); save(); edit(t); }))), h('div', { class: 'row' }, addQ, btn('➕', 'termin-q-add', () => { if (addQ.value.trim()) { t.questions.push(addQ.value.trim()); save(); edit(t); } }))),
      field(t71('notes'), bind('notes', area('termin-notes', t.notes, 2))),
      muted(t71('tmPinNote')),
      h('div', { class: 'row wrap' }, btn('📄 ' + t71('tmSummary'), 'termin-pdf', () => exportFile('Termin_' + t.dateISO, 'pdf', summary), 'primary'), btn('🖨️ ' + t71('print'), 'termin-print', async () => {
        const { storeNewPdf } = await import('./kit71');
        const id = await storeNewPdf(await summary(), 'Termin_' + t.dateISO);
        location.hash = '#/edit/' + id; setTimeout(() => printDocument('Termin'), 1800);
      }), btn('📅 .ics', 'termin-ics', () => { if (isIso(t.dateISO)) saveIcs('Termin_' + t.dateISO, [{ title: t.title + (t.time ? ' ' + t.time : ''), iso: t.dateISO, description: [t.place, t.number].filter(Boolean).join('\n') }]); })));
  };
  list();
}

// ---------- contracts ----------
export function openContractsModal(onChanged?: () => void) {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'contracts-modal' });
  const m = modal(t71('hubContracts'), wrap, { wide: true, onClose: onChanged });
  const typeLabel = (t: ContractType) => t + ' · ' + t71(('kt_' + CONTRACT_TYPES.indexOf(t)) as K71);
  const info = (c: ContractRec) => {
    const n = nextCancellation(c);
    const cls = n.kind === 'deadline' && n.daysLeft! <= 14 ? 'warn' : 'info';
    const s = n.kind === 'deadline' ? t71('kDeadline', { d: formatIsoDE(n.deadlineISO!), e: formatIsoDE(n.endISO) }) : n.kind === 'anytime' ? t71('kAnytime', { e: formatIsoDE(n.endISO) }) : n.kind === 'ends' ? t71('kEnds', { e: formatIsoDE(n.endISO) }) : t71('kCancelled', { e: formatIsoDE(n.endISO) });
    return { n, el: h('div', { class: 'v6-alert ' + cls, 'data-testid': 'contract-info' }, h('span', {}, s + (n.kind === 'deadline' ? ' (' + t71('inDays', { n: n.daysLeft! }) + ')' : ''))) };
  };
  const list = () => {
    const all = loadContracts();
    wrap.replaceChildren(muted(t71('kIntro')), btn('➕ ' + t71('kNew'), 'contract-new', () => edit(), 'primary'), ...(all.length ? all.map(c => {
      const i = info(c);
      return h('div', { class: 'v6-card', 'data-testid': 'contract-row' }, h('div', { class: 'v6-card-head' }, h('strong', {}, c.provider), h('span', { class: 'v6-pill' }, c.type)), h('small', { class: 'muted' }, [c.number, c.monthlyEur ? eur(c.monthlyEur) + ' / ' + t71('month') : ''].filter(Boolean).join(' · ')), i.el,
        h('div', { class: 'v6-card-actions' }, btn('✉️ ' + t71('kLetter'), 'contract-letter', () => letter(c)), i.n.kind === 'deadline' ? btn('📅 .ics', 'contract-ics', () => saveIcs('Kuendigung_' + c.provider, [{ title: t71('kIcs', { p: c.provider }), iso: i.n.sendByISO!, description: t71('kDeadline', { d: formatIsoDE(i.n.deadlineISO!), e: formatIsoDE(i.n.endISO) }), alarmDays: [30, 14, 3] }])) : null, btn('✎', 'contract-edit', () => edit(c)), btn('🗑', 'contract-delete', async () => { if (await confirmBox(c.provider, t71('deleteAsk'))) { deleteContract(c.id); list(); } })));
    }) : [muted(t71('nothingHere'))]));
  };
  const edit = (c?: ContractRec) => {
    const type = sel('contract-type', CONTRACT_TYPES.map(t => ({ value: t, label: typeLabel(t) })), c?.type ?? 'Strom/Gas');
    const provider = inp('contract-provider', c?.provider ?? ''), number = inp('contract-number', c?.number ?? '');
    const start = inp('contract-start', c?.startISO ?? isoLocal(), { type: 'date' });
    const num = (id: string, v: number) => inp(id, String(v), { type: 'number', min: '0', inputmode: 'numeric' });
    const d = c ?? CONTRACT_DEFAULTS['Strom/Gas'];
    const term = num('contract-term', d.termMonths), nv = num('contract-notice', d.noticeValue), renew = num('contract-renew', d.renewMonths), cost = inp('contract-cost', c?.monthlyEur ? String(c.monthlyEur) : '', { inputmode: 'decimal' });
    const nu = sel('contract-unit', (['days', 'weeks', 'months'] as NoticeUnit[]).map(u => ({ value: u, label: t71(('u_' + u) as K71) })), d.noticeUnit);
    const auto = check(t71('kAuto'), 'contract-auto', d.autoRenew), cs = caseSel('contract-case', c?.caseId);
    type.onchange = () => { const x = CONTRACT_DEFAULTS[type.value as ContractType]; term.value = String(x.termMonths); nv.value = String(x.noticeValue); nu.value = x.noticeUnit; renew.value = String(x.renewMonths); auto.box.checked = x.autoRenew; };
    const err = h('p', { class: 'error', style: { display: 'none' } });
    wrap.replaceChildren(h('div', { class: 'v6-form-grid' }, field(t71('kType'), type), field(t71('kProvider'), provider), field(t71('kNumber'), number), field(t71('kStart'), start), field(t71('kTerm'), term), field(t71('kNotice'), nv), field(t71('kUnit'), nu), field(t71('kRenew'), renew), field(t71('kCost'), cost), field(t71('hubCases'), cs)), auto.el, muted(t71('kHint')), err,
      h('div', { class: 'row end' }, btn(t71('cancel'), 'contract-cancel', list), btn(t71('save'), 'contract-save', () => {
        if (!provider.value.trim() || !isIso(start.value)) { err.textContent = t71('kNeed'); err.style.display = ''; return; }
        const n = (e: HTMLInputElement) => Math.max(0, Math.round(Number(e.value) || 0));
        const r = saveContract({ ...(c ?? {}), type: type.value as ContractType, provider: provider.value.trim(), number: number.value.trim(), startISO: start.value, termMonths: n(term), noticeValue: n(nv), noticeUnit: nu.value as NoticeUnit, autoRenew: auto.box.checked, renewMonths: n(renew), monthlyEur: Number(cost.value.replace(',', '.')) || undefined, caseId: cs.value || undefined });
        if (r.caseId) linkContract(r.caseId, r.id);
        list();
      }, 'primary')));
  };
  const letter = (c: ContractRec) => {
    const i = info(c);
    const k = buildKuendigung(c, loadFormsProfile(), i.n);
    const log = async (docId?: string) => {
      if (!c.caseId) return;
      if (docId) linkDoc(c.caseId, { id: docId, name: k.fileName, role: 'out', dateISO: isoLocal() }); else addNote(c.caseId, k.subject);
    };
    wrap.replaceChildren(btn('‹ ' + t71('back'), 'contract-letter-back', list), i.el,
      needsPaperSignature(c.type) ? h('div', { class: 'v6-alert warn', 'data-testid': 'contract-paper' }, '✍️ ' + t71('kPaper')) : muted(t71('kSend')),
      h('pre', { class: 'k71-letter', 'data-testid': 'contract-letter-text', lang: 'de' }, k.text), muted(t71('kProfile')),
      h('div', { class: 'row wrap' }, btn('✎ ' + t71('kOpenEditor'), 'contract-open-editor', async () => { const id = await storeNewWord(k.html, k.fileName); await log(id); m.close(); location.hash = '#/edit/' + id; }, 'primary'),
        btn('📄 PDF', 'contract-pdf', () => { void exportFile(k.fileName, 'pdf', () => pdfOf(k.blocks)); void log(); }), btn('📝 Word', 'contract-docx', () => { void exportFile(k.fileName, 'docx', async () => (await import('../core/docmodel')).blocksToDocx(k.blocks, k.subject)); void log(); }),
        btn(c.cancelledISO ? '↺ ' + t71('kUndoCancel') : '✓ ' + t71('kMarkCancelled'), 'contract-mark', () => { saveContract({ ...c, cancelledISO: c.cancelledISO ? undefined : i.n.endISO }); list(); })));
  };
  list();
}

// ---------- expiry dates ----------
export async function openExpirationsModal(onChanged?: () => void) {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'expirations-modal' });
  modal(t71('hubExpiry'), wrap, { wide: true, onClose: onChanged });
  const wallet = await loadWalletCards();
  const docs = await listRecent();
  let cal = false;
  const kind = (k: ExpiryKind) => t71(('xk_' + k) as K71);
  const left = (e: ExpiryView) => (e.daysLeft < 0 ? t71('expiredAgo', { n: -e.daysLeft }) : e.daysLeft === 0 ? t71('today') : t71('inDays', { n: e.daysLeft }));
  const render = () => {
    const th = getThresholds();
    const items = collectExpirations(loadExpirations(), wallet, loadContracts(), new Date(), th);
    const title = inp('exp-title', '', { placeholder: t71('title') }), k = sel('exp-kind', EXPIRY_KINDS.map(x => ({ value: x, label: kind(x) }))), d = inp('exp-date', '', { type: 'date' });
    const doc = sel('exp-doc', [{ value: '', label: '📄 ' + t71('linkDoc') }, ...docs.map(m => ({ value: m.id, label: m.name }))]);
    const ics = (x: ExpiryView[], name: string) => saveIcs(name, expiryIcs(x, th, e => kind(e.kind) + ': ' + e.title));
    const row = (e: ExpiryView) => h('div', { class: 'v6-card k71-exp', 'data-testid': 'exp-row', 'data-urgency': e.urgency, style: { borderInlineStart: '5px solid ' + URGENCY_COLOR[e.urgency] } }, h('div', { class: 'v6-card-head' }, h('strong', {}, e.title), h('span', { class: 'v6-pill', style: { background: URGENCY_COLOR[e.urgency], color: '#fff' } }, left(e))), h('small', { class: 'muted' }, kind(e.kind) + ' · ' + formatIsoDE(e.expiryISO) + (e.source === 'wallet' ? ' · ' + t71('fromWallet') : e.source === 'contract' ? ' · ' + t71('fromContract') : '')),
      h('div', { class: 'v6-card-actions' }, e.daysLeft >= 0 ? btn('📅 .ics', 'exp-ics', () => ics([e], e.title)) : null, e.source === 'own' ? btn('🗑', 'exp-delete', () => { deleteExpiration(e.id); render(); }) : null));
    const months = new Map<string, ExpiryView[]>();
    for (const e of items) months.set(e.expiryISO.slice(0, 7), [...(months.get(e.expiryISO.slice(0, 7)) ?? []), e]);
    wrap.replaceChildren(muted(t71('expIntro')), h('div', { class: 'v6-form-grid' }, title, k, d, doc, btn('➕ ' + t71('add'), 'exp-add', () => { if (!isIso(d.value)) { toast(t71('pickDate'), 2200); return; } addExpiration({ title: title.value.trim() || kind(k.value as ExpiryKind), kind: k.value as ExpiryKind, expiryISO: d.value, docId: doc.value || undefined }); render(); }, 'primary')),
      h('div', { class: 'row wrap', 'data-testid': 'exp-thresholds' }, h('span', { class: 'muted' }, t71('remindBefore')), ...ALL_THRESHOLDS.map(n => { const c = check(t71('nDays', { n }), 'exp-th-' + n, th.includes(n)); c.box.onchange = () => { setThresholds(c.box.checked ? [...th, n] : th.filter(x => x !== n)); render(); }; return c.el; })),
      h('div', { class: 'row wrap' }, btn(cal ? '☰ ' + t71('listView') : '🗓️ ' + t71('calView'), 'exp-view', () => { cal = !cal; render(); }), items.some(e => e.daysLeft >= 0) ? btn('📅 ' + t71('icsAll'), 'exp-ics-all', () => ics(items, 'DocsStudio-Expiry')) : ''),
      ...(items.length ? (cal ? [...months.entries()].map(([ym, a]) => h('section', {}, h('h3', {}, ym.slice(5) + '.' + ym.slice(0, 4)), ...a.map(row))) : items.map(row)) : [muted(t71('nothingHere'))]));
  };
  render();
}
