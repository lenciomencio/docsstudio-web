import { describe, it, expect, beforeEach } from 'vitest';
import {
  BUNDESLAENDER,
  easterSunday,
  getGermanHolidays,
  applyBgb193Rollover,
  addMonthsISO,
  getSelectedBundesland,
  setSelectedBundesland,
} from '../src/utils/holidays';
import {
  generateRecoveryKey,
  normalizeRecoveryKey,
  setupVaultPin,
  verifyVaultPin,
  lockVaultSession,
  isVaultSessionUnlocked,
  recoverVaultWithKey,
  saveVaultNotes,
  loadVaultNotes,
  setVaultAutoLockMinutes,
  getVaultAutoLockMinutes,
  touchVaultActivity,
  checkVaultAutoLock,
} from '../src/core/vault';
import { redactPiiText } from '../src/utils/piiCheck';
import {
  upsertInboxFromDoc,
  setDocRecurrence,
  advanceRecurringDeadline,
  snoozeInboxItem,
  unsnoozeInboxItem,
  isSnoozed,
  exportDeadlinesToCsv,
  loadInboxMap,
} from '../src/utils/smartInbox';
import {
  detectRechtsbehelf,
  analyzeBehoerdenLetter,
  BEHOERDEN_TEMPLATES,
  renderBehoerdenTemplate,
} from '../src/utils/behoerden';
import {
  BUILT_IN_SHIFT_PRESETS,
  saveShiftPreset,
  loadShiftPresets,
  addShift,
  summarizeMonth,
  exportShiftsToCsv,
  loadShifts,
} from '../src/utils/arbeitszeit';
import {
  addBill,
  loadBills,
  detectSubscriptions,
  groupBillsByTaxCategory,
  exportBillsToCsv,
  exportTaxSummaryCsv,
} from '../src/utils/billsTracker';
import { t7 } from '../src/i18n7';
import { LANGS } from '../src/i18n';

function makeMemStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
}

describe('DocsStudio 7.0 — German Holidays & § 193 BGB Rollover', () => {
  it('supports all 16 German Bundesländer and defaults to BW', () => {
    expect(BUNDESLAENDER).toHaveLength(16);
    const st = makeMemStorage();
    expect(getSelectedBundesland(st)).toBe('BW');
    setSelectedBundesland('BY', st);
    expect(getSelectedBundesland(st)).toBe('BY');
  });

  it('computes accurate Easter & state-specific holidays for 2026', () => {
    expect(easterSunday(2026).toISOString().slice(0, 10)).toBe('2026-04-05');
    const bw = getGermanHolidays(2026, 'BW');
    expect(bw.get('2026-01-06')).toBe('Heilige Drei Könige');
    expect(bw.get('2026-04-03')).toBe('Karfreitag');
    expect(bw.get('2026-04-06')).toBe('Ostermontag');
    expect(bw.get('2026-06-04')).toBe('Fronleichnam');
    expect(bw.get('2026-11-01')).toBe('Allerheiligen');
    expect(bw.has('2026-03-08')).toBe(false);

    const be = getGermanHolidays(2026, 'BE');
    expect(be.get('2026-03-08')).toBe('Internationaler Frauentag');
    expect(be.has('2026-01-06')).toBe(false);

    const sn = getGermanHolidays(2026, 'SN');
    expect(sn.get('2026-11-18')).toBe('Buß- und Bettag');
  });

  it('rolls over Christmas 2026 (25.12.2026 Fri -> 28.12.2026 Mon) under § 193 BGB', () => {
    const res = applyBgb193Rollover('2026-12-25', 'BW');
    expect(res.rolledOver).toBe(true);
    expect(res.effectiveISO).toBe('2026-12-28');
    expect(res.reasons).toContain('1. Weihnachtstag');
    expect(res.reasons).toContain('2. Weihnachtstag');
    expect(res.reasons).toContain('Sonntag');

    const weekday = applyBgb193Rollover('2026-12-22', 'BW');
    expect(weekday.rolledOver).toBe(false);
    expect(weekday.effectiveISO).toBe('2026-12-22');
  });

  it('clamps month end cleanly in addMonthsISO', () => {
    expect(addMonthsISO('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsISO('2026-11-25', 1)).toBe('2026-12-25');
  });
});

describe('DocsStudio 7.0 — Vault 2.0 (Recovery Key & Auto-Lock)', () => {
  beforeEach(() => {
    lockVaultSession();
  });

  it('generates formatted 24-char recovery key and recovers PIN + preserves encrypted notes', async () => {
    const key = generateRecoveryKey();
    expect(key).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){5}$/);
    expect(normalizeRecoveryKey(key)).toHaveLength(24);

    const st = makeMemStorage();
    const setup = await setupVaultPin('2580', st);
    expect(setup.recoveryKey).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){5}$/);
    expect(setup.recoveryWrappedPin).toBeTruthy();

    await saveVaultNotes([{ id: 'n1', title: 'Steuer', body: '28 078 436 594', updated: 1 }], '2580', st);
    lockVaultSession();
    expect(isVaultSessionUnlocked()).toBe(false);

    // Wrong recovery key must fail
    await expect(recoverVaultWithKey('AAAA-BBBB-CCCC-DDDD-EEEE-FFFF', '9999', st)).rejects.toThrow();

    // Valid recovery key unlocks, sets new PIN, re-encrypts notes, and issues new key
    const recovered = await recoverVaultWithKey(setup.recoveryKey, '7391', st);
    expect(recovered.newRecoveryKey).not.toBe(setup.recoveryKey);
    expect(await verifyVaultPin('2580', st)).toBe(false);
    expect(await verifyVaultPin('7391', st)).toBe(true);
    const notes = await loadVaultNotes('7391', st);
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toBe('28 078 436 594');
  });

  it('auto-locks vault after configured inactivity minutes', async () => {
    const st = makeMemStorage();
    await setupVaultPin('1234', st);
    setVaultAutoLockMinutes(5, st);
    expect(getVaultAutoLockMinutes(st)).toBe(5);

    const t0 = 1_700_000_000_000;
    touchVaultActivity(t0);
    expect(checkVaultAutoLock(t0 + 4 * 60_000, st)).toBe(false);
    expect(isVaultSessionUnlocked()).toBe(true);

    expect(checkVaultAutoLock(t0 + 5 * 60_000 + 1, st)).toBe(true);
    expect(isVaultSessionUnlocked()).toBe(false);
  });
});

describe('DocsStudio 7.0 — AI PII Auto-Redaction', () => {
  it('redacts IBAN, German Steuer-ID, email and phone numbers into safe tokens', () => {
    const src = 'IBAN DE89 3704 0044 0532 0130 00, Steuer-ID: 28 078 436 594, Mail dario@example.de, Tel +49 176 12345678.';
    const res = redactPiiText(src);
    expect(res.count).toBe(4);
    expect(res.counts.iban).toBe(1);
    expect(res.counts.steuerId).toBe(1);
    expect(res.counts.email).toBe(1);
    expect(res.counts.phone).toBe(1);
    expect(res.redacted).toContain('[IBAN]');
    expect(res.redacted).toContain('[STEUER-ID]');
    expect(res.redacted).toContain('[EMAIL]');
    expect(res.redacted).toContain('[PHONE]');
    expect(res.redacted).not.toContain('3704');
    expect(res.redacted).not.toContain('28 078 436 594');
    expect(res.redacted).not.toContain('dario@example.de');
  });
});

describe('DocsStudio 7.0 — Smart Inbox Recurrence, Snooze & CSV', () => {
  it('advances recurring quarterly deadline with § 193 BGB rollover and supports snooze + CSV', () => {
    const st = makeMemStorage();
    upsertInboxFromDoc('d1', 'Rundfunkbeitrag', 'Bitte zahlen Sie bis 25.09.2026 den Betrag 55,08 €.', st);
    setDocRecurrence('d1', 'quarterly', st);
    const next = advanceRecurringDeadline('d1', 'BW', st);
    expect(next?.deadlineISO).toBe('2026-12-28'); // 25.12.2026 -> 28.12.2026 (§ 193 BGB)

    const sn = snoozeInboxItem('d1', 7, new Date('2026-12-20T10:00:00Z'), st);
    expect(sn?.snoozedUntil).toBe('2026-12-27');
    expect(isSnoozed(sn!, '2026-12-22')).toBe(true);
    unsnoozeInboxItem('d1', st);
    expect(isSnoozed(loadInboxMap(st)['d1'], '2026-12-22')).toBe(false);

    const csv = exportDeadlinesToCsv(loadInboxMap(st), 'BW');
    expect(csv).toContain('EffectiveDeadline_BGB193');
    expect(csv).toContain('2026-12-28');
  });
});

describe('DocsStudio 7.0 — Behörden-Assistent 3.0 (Rechtsbehelf & Templates)', () => {
  it('detects Einspruch / Rechtsbehelfsbelehrung and computes 1-month § 193 BGB deadline', () => {
    const txt = 'Finanzamt Stuttgart I. Einkommensteuerbescheid vom 25.11.2026. Rechtsbehelfsbelehrung: Sie können innerhalb eines Monats Einspruch einlegen. Aktenzeichen: 93081/12345.';
    const rb = detectRechtsbehelf(txt, 'BW');
    expect(rb).not.toBeNull();
    expect(rb!.kind).toBe('Einspruch');
    expect(rb!.baseDateISO).toBe('2026-11-25');
    expect(rb!.rawDeadlineISO).toBe('2026-12-25');
    expect(rb!.effectiveDeadlineISO).toBe('2026-12-28');
    expect(rb!.rolledOver).toBe(true);

    const analysis = analyzeBehoerdenLetter('Steuerbescheid', txt);
    expect(analysis.rechtsbehelf?.detected).toBe(true);
    expect(BEHOERDEN_TEMPLATES).toHaveLength(7);

    const rendered = renderBehoerdenTemplate('einspruch_finanzamt', analysis, {
      fullName: 'Dario Peric',
      dob: '',
      street: 'Musterstr. 1',
      city: '70188 Stuttgart',
      phone: '',
      email: '',
      taxId: '',
      iban: '',
    });
    expect(rendered).toContain('Einspruch gegen den Steuerbescheid');
    expect(rendered).toContain('Dario Peric');
    expect(rendered).toContain('93081/12345');
  });
});

describe('DocsStudio 7.0 — Arbeitszeit Presets & CSV + Bills Subscriptions & Tax', () => {
  it('has built-in shift presets, custom presets, and CSV export', () => {
    expect(BUILT_IN_SHIFT_PRESETS.length).toBeGreaterThanOrEqual(3);
    const st = makeMemStorage();
    saveShiftPreset({ label: 'Spät 14:00 → 22:00', startTime: '14:00', endTime: '22:00', breakMin: 30, type: 'dnevna' }, st);
    expect(loadShiftPresets(st)).toHaveLength(1);

    addShift({ dateISO: '2026-12-21', startTime: '22:00', endTime: '06:00', breakMin: 30, type: 'nocna' }, st);
    const shifts = loadShifts(st);
    const sum = summarizeMonth(shifts, '2026-12', 160);
    const csv = exportShiftsToCsv(shifts, sum);
    expect(csv).toContain('2026-12-21,22:00,06:00,30,7.5,nocna');
  });

  it('detects recurring subscriptions, groups German tax categories, and exports CSVs', () => {
    const st = makeMemStorage();
    addBill({ vendor: 'Barkibu', category: 'Osiguranje', taxCategory: 'Sonderausgaben', dateISO: '2026-10-01', amountEur: 99.37, paid: true }, st);
    addBill({ vendor: 'Barkibu', category: 'Osiguranje', taxCategory: 'Sonderausgaben', dateISO: '2026-11-01', amountEur: 99.37, paid: true }, st);
    addBill({ vendor: 'VHS Stuttgart', category: 'Ostalo', taxCategory: 'Werbungskosten', dateISO: '2026-11-15', amountEur: 458.0, paid: true }, st);
    addBill({ vendor: 'Amazon', category: 'Ostalo', taxCategory: 'Sonstiges', dateISO: '2026-11-20', amountEur: 12.0, paid: true }, st);
    addBill({ vendor: 'Amazon', category: 'Ostalo', taxCategory: 'Sonstiges', dateISO: '2026-12-01', amountEur: 95.0, paid: false }, st);

    const bills = loadBills(st);
    const subs = detectSubscriptions(bills);
    expect(subs).toHaveLength(1);
    expect(subs[0].vendor).toBe('Barkibu');
    expect(subs[0].estMonthlyEur).toBe(99.37);

    const tax = groupBillsByTaxCategory(bills);
    expect(tax.Werbungskosten.totalEur).toBe(458);
    expect(tax.Sonderausgaben.totalEur).toBe(198.74);

    expect(exportBillsToCsv(bills)).toContain('TaxCategory');
    expect(exportTaxSummaryCsv(bills)).toContain('Werbungskosten,1,458.00');
  });

  it('provides non-empty translations across all 10 UI languages', () => {
    expect(LANGS).toHaveLength(10);
    for (const l of LANGS) {
      expect(t7('inboxTitle', l.id).length).toBeGreaterThan(3);
      expect(t7('behTitle', l.id).length).toBeGreaterThan(3);
      expect(t7('walletTitle', l.id).length).toBeGreaterThan(3);
      expect(t7('billsTitle', l.id).length).toBeGreaterThan(3);
      expect(t7('azTitle', l.id).length).toBeGreaterThan(3);
      expect(t7('cmdTitle', l.id).length).toBeGreaterThan(3);
    }
  });
});
