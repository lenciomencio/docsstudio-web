// Arbeitszeit-Modul: shift tracker (day, night, weekend/holiday, leave), overnight math,
// monthly summary, PDF/Excel export, and Lohnabrechnung hours comparison (100% offline).
import * as XLSX from 'xlsx';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { h, modal, toast } from '../ui';
import { download } from '../share';
import { toWinAnsi } from './behoerden';

export const ARBEITSZEIT_STORAGE_KEY = 'ds_arbeitszeit_v1';

export type ShiftType = 'dnevna' | 'nocna' | 'vikend_praznik' | 'godisnji_bolovanje';

export const SHIFT_TYPES: readonly { value: ShiftType; label: string }[] = [
  { value: 'dnevna', label: '☀️ Dnevna smjena' },
  { value: 'nocna', label: '🌙 Noćna smjena' },
  { value: 'vikend_praznik', label: '📅 Vikend / Praznik' },
  { value: 'godisnji_bolovanje', label: '🏖️ Godišnji / Bolovanje' },
];

export interface ShiftEntry {
  id: string;
  dateISO: string;
  startTime: string; // HH:MM
  endTime: string;   // HH:MM
  breakMin: number;
  type: ShiftType;
  note?: string;
}

export interface MonthlyWorkSummary {
  month: string; // YYYY-MM
  totalHours: number;
  regularHours: number;
  nightHours: number;
  weekendHours: number;
  leaveHours: number;
  overtimeHours: number;
  targetHours: number;
  shiftCount: number;
}

export interface LohnabrechnungReported {
  totalHours: number;
  nightHours: number;
  overtimeHours: number;
}

export interface LohnabrechnungDiff {
  totalDiff: number;
  nightDiff: number;
  overtimeDiff: number;
  hasDifference: boolean;
  notes: string[];
}

function parseHM(hm: string): number {
  const m = hm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Calculates net hours for a shift, cleanly handling overnight shifts like 22:00 -> 06:00. */
export function calcShiftNetHours(startTime: string, endTime: string, breakMin = 0): number {
  const start = parseHM(startTime);
  let end = parseHM(endTime);
  if (end <= start) end += 24 * 60; // overnight shift (e.g. 22:00 -> 06:00)
  const netMin = Math.max(0, end - start - Math.max(0, breakMin || 0));
  return Math.round((netMin / 60) * 100) / 100;
}

export function loadShifts(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): ShiftEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(ARBEITSZEIT_STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

export function saveShifts(
  shifts: ShiftEntry[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  if (!storage) return;
  try { storage.setItem(ARBEITSZEIT_STORAGE_KEY, JSON.stringify(shifts)); } catch { /* quota */ }
}

export function addShift(
  input: Omit<ShiftEntry, 'id'>,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): ShiftEntry {
  const shifts = loadShifts(storage);
  const entry: ShiftEntry = {
    id: 'sh_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    ...input,
  };
  shifts.unshift(entry);
  saveShifts(shifts, storage);
  return entry;
}

export function deleteShift(
  id: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  saveShifts(loadShifts(storage).filter(s => s.id !== id), storage);
}

export function summarizeMonth(shifts: ShiftEntry[], monthYYYYMM: string, targetHours = 160): MonthlyWorkSummary {
  const inMonth = shifts.filter(s => s.dateISO.startsWith(monthYYYYMM));
  let regularHours = 0;
  let nightHours = 0;
  let weekendHours = 0;
  let leaveHours = 0;

  for (const s of inMonth) {
    const hrs = calcShiftNetHours(s.startTime, s.endTime, s.breakMin);
    if (s.type === 'nocna') nightHours += hrs;
    else if (s.type === 'vikend_praznik') weekendHours += hrs;
    else if (s.type === 'godisnji_bolovanje') leaveHours += hrs;
    else regularHours += hrs;
  }

  const r = (n: number) => Math.round(n * 100) / 100;
  const totalHours = r(regularHours + nightHours + weekendHours + leaveHours);
  const overtimeHours = r(Math.max(0, totalHours - targetHours));

  return {
    month: monthYYYYMM,
    totalHours,
    regularHours: r(regularHours),
    nightHours: r(nightHours),
    weekendHours: r(weekendHours),
    leaveHours: r(leaveHours),
    overtimeHours,
    targetHours,
    shiftCount: inMonth.length,
  };
}

export function compareWithLohnabrechnung(
  summary: MonthlyWorkSummary,
  reported: LohnabrechnungReported,
): LohnabrechnungDiff {
  const r = (n: number) => Math.round(n * 100) / 100;
  const totalDiff = r(summary.totalHours - reported.totalHours);
  const nightDiff = r(summary.nightHours - reported.nightHours);
  const overtimeDiff = r(summary.overtimeHours - reported.overtimeHours);

  const notes: string[] = [];
  if (Math.abs(totalDiff) >= 0.1) {
    notes.push(`Ukupni sati: evidencija ${summary.totalHours}h vs Lohnabrechnung ${reported.totalHours}h (razlika ${totalDiff > 0 ? '+' : ''}${totalDiff}h).`);
  }
  if (Math.abs(nightDiff) >= 0.1) {
    notes.push(`Noćni sati: evidencija ${summary.nightHours}h vs Lohnabrechnung ${reported.nightHours}h (razlika ${nightDiff > 0 ? '+' : ''}${nightDiff}h).`);
  }
  if (Math.abs(overtimeDiff) >= 0.1) {
    notes.push(`Prekovremeni: evidencija ${summary.overtimeHours}h vs Lohnabrechnung ${reported.overtimeHours}h (razlika ${overtimeDiff > 0 ? '+' : ''}${overtimeDiff}h).`);
  }
  if (!notes.length) {
    notes.push('Evidencija i Lohnabrechnung se podudaraju (nema odstupanja).');
  } else {
    notes.push('Napomena: razlike mogu nastati zbog različitog obračuna pauza, praznika ili presjeka mjeseca — provjeri obračun sa poslodavcem.');
  }

  return {
    totalDiff,
    nightDiff,
    overtimeDiff,
    hasDifference: Math.abs(totalDiff) >= 0.1 || Math.abs(nightDiff) >= 0.1 || Math.abs(overtimeDiff) >= 0.1,
    notes,
  };
}

export function exportShiftsToXlsx(shifts: ShiftEntry[], summary: MonthlyWorkSummary): Uint8Array {
  const rows = shifts
    .filter(s => s.dateISO.startsWith(summary.month))
    .sort((a, b) => a.dateISO.localeCompare(b.dateISO))
    .map(s => ({
      Datum: s.dateISO,
      Početak: s.startTime,
      Kraj: s.endTime,
      'Pauza (min)': s.breakMin,
      'Neto sati': calcShiftNetHours(s.startTime, s.endTime, s.breakMin),
      Vrsta: SHIFT_TYPES.find(t => t.value === s.type)?.label.replace(/^[^ ]+ /, '') || s.type,
      Napomena: s.note || '',
    }));

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Datum: summary.month, Napomena: 'Nema unesenih smjena' }]);
  XLSX.utils.book_append_sheet(wb, ws, 'Smjene');

  const wsSum = XLSX.utils.json_to_sheet([
    { Stavka: 'Mjesec', Vrijednost: summary.month },
    { Stavka: 'Broj smjena', Vrijednost: summary.shiftCount },
    { Stavka: 'Ukupno sati', Vrijednost: summary.totalHours },
    { Stavka: 'Redovni (dnevni) sati', Vrijednost: summary.regularHours },
    { Stavka: 'Noćni sati', Vrijednost: summary.nightHours },
    { Stavka: 'Vikend / Praznik sati', Vrijednost: summary.weekendHours },
    { Stavka: 'Godišnji / Bolovanje', Vrijednost: summary.leaveHours },
    { Stavka: 'Mjesečna norma (h)', Vrijednost: summary.targetHours },
    { Stavka: 'Prekovremeni (h)', Vrijednost: summary.overtimeHours },
  ]);
  XLSX.utils.book_append_sheet(wb, wsSum, 'Sažetak');

  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new Uint8Array(buf);
}

export async function exportShiftsToPdf(shifts: ShiftEntry[], summary: MonthlyWorkSummary): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595.28, 841.89]);

  let y = 790;
  page.drawText(toWinAnsi('EVIDENCIJA RADNIH SATI / ARBEITSZEIT - ' + summary.month), { x: 44, y, size: 15, font: bold, color: rgb(0.08, 0.16, 0.36) });
  y -= 24;
  page.drawText(toWinAnsi(`Ukupno: ${summary.totalHours}h | Nocni: ${summary.nightHours}h | Vikend: ${summary.weekendHours}h | Prekovremeni: ${summary.overtimeHours}h (norma ${summary.targetHours}h)`), {
    x: 44, y, size: 10.5, font, color: rgb(0.2, 0.2, 0.2),
  });
  y -= 24;
  page.drawText('Datum         Vrijeme        Pauza   Neto(h)  Vrsta', { x: 44, y, size: 10, font: bold, color: rgb(0.1, 0.1, 0.1) });
  y -= 16;

  const list = shifts.filter(s => s.dateISO.startsWith(summary.month)).sort((a, b) => a.dateISO.localeCompare(b.dateISO));
  for (const s of list) {
    if (y < 54) break;
    const net = calcShiftNetHours(s.startTime, s.endTime, s.breakMin).toFixed(2);
    const line = toWinAnsi(`${s.dateISO}    ${s.startTime}-${s.endTime}    ${String(s.breakMin).padStart(3)}m     ${net.padStart(5)}    ${s.type}`);
    page.drawText(line, { x: 44, y, size: 9.8, font, color: rgb(0.15, 0.15, 0.15) });
    y -= 15;
  }

  return new Uint8Array(await doc.save());
}

export function openArbeitszeitModal() {
  const today = new Date();
  let activeMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  let targetHours = 160;

  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'arbeitszeit-modal' });
  const contentEl = h('div', { class: 'v6-list' });

  const monthIn = h('input', {
    class: 'v6-input',
    type: 'month',
    value: activeMonth,
    'data-testid': 'az-month-in',
    onchange: () => { activeMonth = monthIn.value || activeMonth; render(); },
  }) as HTMLInputElement;

  const targetIn = h('input', {
    class: 'v6-input',
    type: 'number',
    value: String(targetHours),
    title: 'Mjesečna norma sati',
    style: { width: '90px' },
    onchange: () => { targetHours = Math.max(0, Number(targetIn.value) || 160); render(); },
  }) as HTMLInputElement;

  const dateIn = h('input', { class: 'v6-input', type: 'date', value: today.toISOString().slice(0, 10), 'data-testid': 'az-date-in' }) as HTMLInputElement;
  const startIn = h('input', { class: 'v6-input', type: 'time', value: '22:00', 'data-testid': 'az-start-in' }) as HTMLInputElement;
  const endIn = h('input', { class: 'v6-input', type: 'time', value: '06:00', 'data-testid': 'az-end-in' }) as HTMLInputElement;
  const breakIn = h('input', { class: 'v6-input', type: 'number', value: '30', placeholder: 'Pauza (min)', 'data-testid': 'az-break-in' }) as HTMLInputElement;
  const typeSel = h('select', { class: 'tts-select', 'data-testid': 'az-type-sel' },
    ...SHIFT_TYPES.map(st => h('option', { value: st.value, selected: st.value === 'nocna' }, st.label)),
  ) as HTMLSelectElement;

  const repTotalIn = h('input', { class: 'v6-input', type: 'number', step: '0.5', placeholder: 'Gesamtstunden', 'data-testid': 'az-rep-total' }) as HTMLInputElement;
  const repNightIn = h('input', { class: 'v6-input', type: 'number', step: '0.5', placeholder: 'Nachtstunden', 'data-testid': 'az-rep-night' }) as HTMLInputElement;
  const repOtIn = h('input', { class: 'v6-input', type: 'number', step: '0.5', placeholder: 'Überstunden', 'data-testid': 'az-rep-ot' }) as HTMLInputElement;
  const diffResultEl = h('div', { 'data-testid': 'az-diff-result' });

  const render = () => {
    const all = loadShifts();
    const sum = summarizeMonth(all, activeMonth, targetHours);
    const monthShifts = all.filter(s => s.dateISO.startsWith(activeMonth)).sort((a, b) => b.dateISO.localeCompare(a.dateISO));

    const kpis = h('div', { class: 'v6-kpi-grid', 'data-testid': 'az-kpis' },
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, 'Ukupno sati'), h('strong', {}, sum.totalHours + ' h')),
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, 'Noćni sati'), h('strong', {}, sum.nightHours + ' h')),
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, 'Vikend / Praznik'), h('strong', {}, sum.weekendHours + ' h')),
      h('div', { class: 'v6-kpi' }, h('small', { class: 'muted' }, 'Prekovremeni'), h('strong', {}, sum.overtimeHours + ' h')),
    );

    const exportRow = h('div', { class: 'v6-card-actions' },
      h('button', {
        class: 'btn primary',
        'data-testid': 'az-export-pdf',
        onclick: async () => {
          const bytes = await exportShiftsToPdf(all, sum);
          download(new Blob([bytes as BlobPart], { type: 'application/pdf' }), `Radni_sati_${sum.month}.pdf`);
          toast('Izvezen PDF izvještaj radnih sati ✓');
        },
      }, '📄 Izvezi PDF'),
      h('button', {
        class: 'btn',
        'data-testid': 'az-export-xlsx',
        onclick: async () => {
          const bytes = exportShiftsToXlsx(all, sum);
          download(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `Radni_sati_${sum.month}.xlsx`);
          toast('Izvezen Excel (.xlsx) izvještaj ✓');
        },
      }, '📊 Izvezi Excel'),
    );

    const listNodes = monthShifts.length
      ? monthShifts.map(s => h('div', { class: 'v6-subrow', 'data-testid': 'az-shift-row' },
          h('span', {}, `${s.dateISO} · ${s.startTime}–${s.endTime} (-${s.breakMin}m) = ${calcShiftNetHours(s.startTime, s.endTime, s.breakMin)}h · ${SHIFT_TYPES.find(t => t.value === s.type)?.label || s.type}`),
          h('button', { class: 'btn', onclick: () => { deleteShift(s.id); render(); } }, '🗑'),
        ))
      : [h('p', { class: 'muted' }, 'Nema unesenih smjena za ' + activeMonth + '.')];

    const compareCard = h('div', { class: 'v6-card' },
      h('strong', {}, 'Poređenje sa Lohnabrechnung obračunom'),
      h('div', { class: 'v6-form-grid' }, repTotalIn, repNightIn, repOtIn),
      h('button', {
        class: 'btn primary',
        'data-testid': 'az-compare-btn',
        onclick: () => {
          const diff = compareWithLohnabrechnung(sum, {
            totalHours: Number(repTotalIn.value) || 0,
            nightHours: Number(repNightIn.value) || 0,
            overtimeHours: Number(repOtIn.value) || 0,
          });
          diffResultEl.replaceChildren(
            h('div', { class: 'v6-alert ' + (diff.hasDifference ? 'warn' : 'ok') },
              ...diff.notes.map(n => h('div', {}, n)),
            ),
          );
        },
      }, '🔍 Uporedi sa Lohnabrechnung'),
      diffResultEl,
    );

    contentEl.replaceChildren(
      kpis,
      exportRow,
      h('div', { class: 'v6-card' }, h('strong', {}, `Smjene za ${activeMonth} (${monthShifts.length})`), ...listNodes),
      compareCard,
    );
  };

  const addShiftBtn = h('button', {
    class: 'btn primary',
    'data-testid': 'az-add-btn',
    onclick: () => {
      if (!dateIn.value) { toast('Izaberi datum smjene.'); return; }
      addShift({
        dateISO: dateIn.value,
        startTime: startIn.value || '22:00',
        endTime: endIn.value || '06:00',
        breakMin: Math.max(0, Number(breakIn.value) || 0),
        type: typeSel.value as ShiftType,
      });
      activeMonth = dateIn.value.slice(0, 7);
      monthIn.value = activeMonth;
      toast('Smjena dodata ✓');
      render();
    },
  }, '➕ Dodaj smjenu');

  const formCard = h('div', { class: 'v6-card' },
    h('div', { class: 'v6-card-head' },
      h('strong', {}, 'Nova smjena (podržava noćne 22:00 → 06:00)'),
      h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, monthIn, targetIn),
    ),
    h('div', { class: 'v6-form-grid' }, dateIn, startIn, endIn, breakIn, typeSel),
    addShiftBtn,
  );

  wrap.append(formCard, contentEl);
  modal('⏱️ Radni sati (Arbeitszeit)', wrap, { wide: true });
  render();
}
