// Behörden Assistent panel: four short answers about a German letter, the calendar button and the optional AI pass.
import { h, toast, ask } from '../ui';
import { t725 } from '../i18n725';
import { icon } from './icons';
import { analyzeLetter, daysLeft, displayDE, inDays, letterAiPrompt, parseAiLetter, type AiLetter } from './letterAssist';
import { addCalendarEntry, loadCalendar } from './inboxModel';
import { exportIcsEvent } from './deadlines';
import { loadInboxMap, markCalendarAdded, patchInbox } from './smartInbox';
import { isIso, isoLocal } from './kit71';

export interface LetterDoc { id?: string; name: string; text: string }
export interface LetterPanelOpts {
  onOpen?: () => void;
  onReply?: () => void;
  onChanged?: () => void;
  /** Shown while nothing is selected or the text is still being read */
  hideHead?: boolean;
}
/** AI answers of this session, so going back and forth does not ask (and send) twice. */
const aiCache = new Map<string, AiLetter>();

/** Asks for a day; null when cancelled. */
export async function askDate(title: string, value = isoLocal()): Promise<string | null> {
  const v = (await ask(title, { value: displayDE(value), placeholder: 'DD.MM.YYYY' }))?.trim();
  if (!v) return null;
  const m = /^(\d{1,2})[./-]\s?(\d{1,2})[./-]\s?(\d{4})\.?$/.exec(v);
  const iso = m ? m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0') : v;
  if (!isIso(iso)) { toast('DD.MM.YYYY'); return null; }
  return iso;
}

/** Saves the deadline in the DocsStudio calendar and hands out the .ics file for the phone or desktop calendar. */
export function saveDeadline(doc: Pick<LetterDoc, 'id' | 'name'>, iso: string, note: string): void {
  addCalendarEntry({ title: doc.name, dateISO: iso, docId: doc.id, note });
  if (doc.id) {
    patchInbox(doc.id, r => { if (r.deadlineISO !== iso) { r.deadlineISO = iso; r.deadlineUser = true; } });
    markCalendarAdded(doc.id);
  }
  exportIcsEvent({ title: 'Rok: ' + doc.name, dateISO: iso, description: note, docName: doc.name });
  toast(t725('savedCal', { d: displayDE(iso) }), 3000);
}

export function letterPanel(doc: LetterDoc, o: LetterPanelOpts = {}): HTMLElement {
  const box = h('div', { class: 'la-body', 'data-testid': 'letter-panel' });
  const key = (doc.id ?? '') + '|' + doc.name + '|' + doc.text.length;
  let ai: AiLetter | null = null, busy = false, note = '';

  const section = (ic: string, title: string, id: string, ...body: (Node | string)[]) =>
    h('section', { class: 'la-sec', 'data-testid': id }, h('h4', {}, icon(ic, 18), title), ...body);
  const list = (items: string[]) => h('ul', { class: 'la-list' }, items.map(x => h('li', {}, x)));

  const runAi = async () => {
    if (busy) return;
    const hit = aiCache.get(key);
    if (hit) { ai = hit; render(); return; }
    busy = true; note = ''; render();
    try {
      const { askConfiguredAi } = await import('../ai/panel');
      const reply = await askConfiguredAi(doc.name, letterAiPrompt(isoLocal()), doc.text);
      if (reply !== null) {
        ai = parseAiLetter(reply);
        if (ai) aiCache.set(key, ai); else note = t725('aiBad');
      }
    } catch (e) { note = (e as Error).message; }
    busy = false; render();
  };

  const render = () => {
    const r = analyzeLetter(doc.name, doc.text);
    const rec = doc.id ? loadInboxMap()[doc.id] : undefined;
    const manual = rec?.deadlineUser ? rec.deadlineISO : undefined;
    const iso = manual ?? r.deadline?.iso ?? ai?.deadlineISO;
    const days = iso ? daysLeft(iso) : null;
    const until = manual && manual !== r.deadline?.iso ? displayDE(manual) + ' (' + inDays(daysLeft(manual)) + ').' : r.until;
    const saved = !!iso && loadCalendar().some(c => c.dateISO === iso && (doc.id ? c.docId === doc.id : c.title === doc.name));
    const docs = ai?.docs.length ? ai.docs : r.docs.map(d => d.label + (d.label.includes(d.germanTerm) ? '' : ' · ' + d.germanTerm));
    box.replaceChildren(
      h('div', { class: 'la-doc' }, h('span', { class: 'la-doc-ic' }, icon('doc', 22)), h('div', {}, h('strong', {}, doc.name),
        h('small', { class: 'muted' }, [r.sender.kind === 'unbekannt' ? '' : r.sender.name, r.letterDate ? displayDE(r.letterDate) : '', r.ref ? 'Az. ' + r.ref : ''].filter(Boolean).join(' · ')))),
      ai ? h('div', { class: 'la-note', 'data-testid': 'letter-ai-note' }, icon('spark', 16), h('span', {}, t725('aiBy')), h('button', { class: 'la-link', type: 'button', onclick: () => { ai = null; render(); } }, t725('backLocal'))) : '',
      note ? h('div', { class: 'la-note warn', 'data-testid': 'letter-ai-error' }, icon('alert', 16), h('span', {}, note)) : '',
      section('info', t725('q1'), 'letter-what', h('p', {}, ai?.what || r.what)),
      section('check', t725('q2'), 'letter-todo', list(ai?.todo.length ? ai.todo : r.todo)),
      section('clock', t725('q3'), 'letter-until', h('p', { class: days === null ? '' : days <= 7 ? 'la-due hot' : 'la-due' }, until), ai?.until ? h('p', {}, ai.until) : ''),
      section('clip', t725('q4'), 'letter-docs', docs.length ? list(docs) : h('p', { class: 'muted' }, t725('noDocs'))),
      h('button', { class: 'btn primary la-main', type: 'button', 'data-testid': 'letter-add-cal', onclick: async () => {
        const day = iso ?? await askDate(t725('dueEdit'));
        if (!day) return;
        saveDeadline(doc, day, [r.sender.kind === 'unbekannt' ? '' : r.sender.name, r.todo[0]].filter(Boolean).join('. '));
        o.onChanged?.(); render();
      } }, icon(saved ? 'check' : 'calendar', 18), saved ? t725('inCal') : t725('toCal')),
      h('div', { class: 'la-actions' },
        h('button', { class: 'btn', type: 'button', disabled: busy || !r.readable, 'data-testid': 'letter-ai', onclick: runAi }, icon('spark', 17), busy ? '…' : t725('aiLetter')),
        o.onReply ? h('button', { class: 'btn', type: 'button', 'data-testid': 'letter-reply', onclick: o.onReply }, t725('reply')) : null,
        o.onOpen ? h('button', { class: 'btn', type: 'button', 'data-testid': 'letter-open', onclick: o.onOpen }, t725('openDoc')) : null),
      h('p', { class: 'la-legal muted' }, t725('notLegal')),
    );
  };
  render();
  return box;
}
