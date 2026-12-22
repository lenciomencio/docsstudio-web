// Offline deadline extractor for German, Serbian & English letters + RFC 5545 .ics calendar generator.
import { h, modal, toast } from '../ui';
import { download, safeName } from '../share';
import { bridge, bytesToBase64 } from '../android';

export interface DetectedDeadline {
  dateISO: string;      // YYYY-MM-DD
  displayDate: string;  // DD.MM.YYYY
  label: string;        // e.g. "Rok plaćanja (zahlbar bis)"
  context: string;      // short surrounding snippet
  priority: 'high' | 'normal';
}

const KEYWORD_RULES: { re: RegExp; label: string; priority: 'high' | 'normal' }[] = [
  { re: /(?:zahlbar\s+bis(?:\s+zum)?|fällig(?:keit(?:sdatum)?)?(?:\s+am|\s+bis)?|bitte\s+überweisen\s+sie\s+bis(?:\s+zum)?)/i, label: 'Rok plaćanja', priority: 'high' },
  { re: /(?:kündigungsfrist|kündigung\s+bis(?:\s+zum)?|widerrufsfrist|widerspruchsfrist)/i, label: 'Rok za otkaz / prigovor', priority: 'high' },
  { re: /(?:frist\s+bis(?:\s+zum)?|spätestens\s+(?:am|bis(?:\s+zum)?)|bis\s+zum|einsendeschluss)/i, label: 'Zvanični rok (Frist)', priority: 'high' },
  { re: /(?:termin\s+am|vorladung\s+am|einladung\s+am|besichtigung\s+am)/i, label: 'Zakazani termin', priority: 'high' },
  { re: /(?:rok\s+(?:do|za)|platiti\s+do|najkasnije\s+do|dospijeće|dospeće)/i, label: 'Rok', priority: 'high' },
  { re: /(?:due\s+(?:by|date|on)|pay(?:ment)?\s+by|deadline|no\s+later\s+than)/i, label: 'Deadline / Due date', priority: 'high' },
];

const MONTHS_DE_EN: Record<string, number> = {
  januar: 1, jan: 1, january: 1, januaru: 1,
  februar: 2, feb: 2, february: 2,
  märz: 3, maerz: 3, mrz: 3, march: 3, mar: 3, mart: 3,
  april: 4, apr: 4,
  mai: 5, may: 5, maj: 5,
  juni: 6, jun: 6, june: 6,
  juli: 7, jul: 7, july: 7,
  august: 8, aug: 8, avgust: 8,
  september: 9, sep: 9, sept: 9, septembar: 9,
  oktober: 10, okt: 10, october: 10, oct: 10, oktobar: 10,
  november: 11, nov: 11, novembar: 11,
  dezember: 12, dez: 12, december: 12, dec: 12, decembar: 12,
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function validYMD(y: number, m: number, d: number): boolean {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function makeItem(y: number, m: number, d: number, fullText: string, matchIndex: number, matchLen: number): DetectedDeadline | null {
  if (!validYMD(y, m, d)) return null;
  const before = fullText.slice(Math.max(0, matchIndex - 85), matchIndex);
  const after = fullText.slice(matchIndex + matchLen, Math.min(fullText.length, matchIndex + matchLen + 65));
  const snippet = (before + fullText.slice(matchIndex, matchIndex + matchLen) + after).replace(/\s+/g, ' ').trim();

  let label = 'Pronađeni datum';
  let priority: 'high' | 'normal' = 'normal';
  for (const rule of KEYWORD_RULES) {
    if (rule.re.test(before) || rule.re.test(snippet)) {
      label = rule.label;
      priority = rule.priority;
      break;
    }
  }
  return {
    dateISO: y + '-' + pad2(m) + '-' + pad2(d),
    displayDate: pad2(d) + '.' + pad2(m) + '.' + y,
    label,
    context: snippet.length > 140 ? snippet.slice(0, 137) + '…' : snippet,
    priority,
  };
}

/** Extracts dates and letter deadlines offline from German, Serbian & English text. */
export function extractDeadlines(text: string): DetectedDeadline[] {
  if (!text) return [];
  const clean = text.replace(/\r\n/g, '\n');
  const seen = new Map<string, DetectedDeadline>();

  const add = (item: DetectedDeadline | null) => {
    if (!item) return;
    const prev = seen.get(item.dateISO);
    if (!prev || (prev.priority === 'normal' && item.priority === 'high')) {
      seen.set(item.dateISO, item);
    }
  };

  // 1) DD.MM.YYYY or DD/MM/YYYY
  const euRe = /\b(\d{1,2})[./](\d{1,2})[./](20\d{2})\b/g;
  let m: RegExpExecArray | null;
  while ((m = euRe.exec(clean)) !== null) {
    add(makeItem(Number(m[3]), Number(m[2]), Number(m[1]), clean, m.index, m[0].length));
  }

  // 2) YYYY-MM-DD
  const isoRe = /\b(20\d{2})-(\d{2})-(\d{2})\b/g;
  while ((m = isoRe.exec(clean)) !== null) {
    add(makeItem(Number(m[1]), Number(m[2]), Number(m[3]), clean, m.index, m[0].length));
  }

  // 3) "15. Januar 2027" / "15 March 2027"
  const namedRe = /\b(\d{1,2})\.?\s+([A-Za-zÄÖÜäöüß]{3,12})\s+(20\d{2})\b/g;
  while ((m = namedRe.exec(clean)) !== null) {
    const mon = MONTHS_DE_EN[m[2].toLowerCase()];
    if (mon) add(makeItem(Number(m[3]), mon, Number(m[1]), clean, m.index, m[0].length));
  }

  return Array.from(seen.values()).sort((a, b) => {
    if (a.priority !== b.priority) return a.priority === 'high' ? -1 : 1;
    return a.dateISO.localeCompare(b.dateISO);
  });
}

function escapeIcs(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function nextDayCompact(dateISO: string): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  return '' + dt.getUTCFullYear() + pad2(dt.getUTCMonth() + 1) + pad2(dt.getUTCDate());
}

/** Generates a standards-compliant RFC 5545 .ics calendar event with 3-day & 1-day VALARM reminders. */
export function generateIcs(opts: { title: string; dateISO: string; description?: string; docName?: string }): string {
  const dtStart = opts.dateISO.replace(/-/g, '');
  const dtEnd = nextDayCompact(opts.dateISO);
  const now = new Date();
  const dtStamp = '' + now.getUTCFullYear() + pad2(now.getUTCMonth() + 1) + pad2(now.getUTCDate()) + 'T' + pad2(now.getUTCHours()) + pad2(now.getUTCMinutes()) + pad2(now.getUTCSeconds()) + 'Z';
  const uid = 'ds-' + dtStart + '-' + Math.random().toString(36).slice(2, 10) + '@docsstudio.local';
  const summary = opts.title.trim() || 'Podsjetnik iz dokumenta';
  const descParts = [];
  if (opts.docName) descParts.push('Dokument: ' + opts.docName);
  if (opts.description) descParts.push(opts.description);
  descParts.push('Kreirano u DocsStudio (offline)');

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//DocsStudio//Rokovi i Podsjetnici//SR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + dtStamp,
    'DTSTART;VALUE=DATE:' + dtStart,
    'DTEND;VALUE=DATE:' + dtEnd,
    'SUMMARY:' + escapeIcs(summary),
    'DESCRIPTION:' + escapeIcs(descParts.join('\n')),
    'BEGIN:VALARM',
    'TRIGGER:-P3D',
    'ACTION:DISPLAY',
    'DESCRIPTION:' + escapeIcs('Za 3 dana: ' + summary),
    'END:VALARM',
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    'DESCRIPTION:' + escapeIcs('Sutra: ' + summary),
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

/** Downloads or natively shares the .ics calendar event on Web and Android. */
export function exportIcsEvent(opts: { title: string; dateISO: string; description?: string; docName?: string }) {
  const ics = generateIcs(opts);
  const filename = safeName((opts.docName || 'rok') + '-' + opts.dateISO, 'ics');
  const bytes = new TextEncoder().encode(ics);
  if (bridge) {
    bridge.saveFile(filename, 'text/calendar', bytesToBase64(bytes), 'share');
    toast('Otvaram kalendar (.ics)…', 2000);
    return;
  }
  download(new Blob([bytes], { type: 'text/calendar;charset=utf-8' }), filename);
  toast('📅 Sačuvano za kalendar: ' + filename, 2800);
}

/** Opens the Deadlines -> Calendar (.ics) modal for any document text. */
export function openDeadlinesModal(docName: string, text: string) {
  const found = extractDeadlines(text);
  const list = h('div', { class: 'stack' });

  if (found.length) {
    for (const d of found.slice(0, 12)) {
      list.appendChild(h('div', { class: 'deadline-card', 'data-testid': 'deadline-item' },
        h('div', { class: 'deadline-head' },
          h('strong', {}, (d.priority === 'high' ? '⏰ ' : '📅 ') + d.displayDate + ' — ' + d.label),
          h('button', {
            class: 'btn primary',
            'data-testid': 'deadline-add-ics',
            onclick: () => exportIcsEvent({
              title: d.label + ': ' + docName,
              dateISO: d.dateISO,
              description: d.context,
              docName,
            }),
          }, '📅 Dodaj u kalendar (.ics)'),
        ),
        h('p', { class: 'muted', style: { margin: '4px 0 0', fontSize: '12px' } }, d.context),
      ));
    }
  } else {
    list.appendChild(h('p', { class: 'muted' }, 'Nisu automatski pronađeni datumi u tekstu. Možeš ručno unijeti rok ispod.'));
  }

  const manualTitle = h('input', { class: 'input', type: 'text', value: 'Rok: ' + docName, placeholder: 'Naziv podsjetnika' }) as HTMLInputElement;
  const manualDate = h('input', { class: 'input', type: 'date', value: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10) }) as HTMLInputElement;

  modal('📅 Rokovi iz dokumenta → Kalendar (.ics)', h('div', { class: 'stack' },
    h('p', { class: 'ai-privacy' }, '🔒 Radi 100% offline na uređaju. Svaki podsjetnik automatski uključuje obavještenje 3 dana i 1 dan ranije.'),
    list,
    h('hr', { class: 'sep-line' }),
    h('strong', {}, 'Ručni podsjetnik'),
    h('div', { class: 'row wrap' }, manualTitle, manualDate,
      h('button', { class: 'btn', onclick: () => {
        if (!manualDate.value) { toast('Izaberi datum.', 2000); return; }
        exportIcsEvent({ title: manualTitle.value.trim() || ('Rok: ' + docName), dateISO: manualDate.value, docName });
      } }, '📅 Napravi .ics'),
    ),
  ), { wide: true });
}
