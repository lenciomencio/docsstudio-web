// German public holidays across all 16 Bundesländer + § 193 BGB next-working-day rollover.
export type BundeslandCode =
  | 'BW' | 'BY' | 'BE' | 'BB' | 'HB' | 'HH' | 'HE' | 'MV'
  | 'NI' | 'NW' | 'RP' | 'SL' | 'SN' | 'ST' | 'SH' | 'TH';

export const BUNDESLAENDER: readonly { code: BundeslandCode; name: string }[] = [
  { code: 'BW', name: 'Baden-Württemberg' },
  { code: 'BY', name: 'Bayern' },
  { code: 'BE', name: 'Berlin' },
  { code: 'BB', name: 'Brandenburg' },
  { code: 'HB', name: 'Bremen' },
  { code: 'HH', name: 'Hamburg' },
  { code: 'HE', name: 'Hessen' },
  { code: 'MV', name: 'Mecklenburg-Vorpommern' },
  { code: 'NI', name: 'Niedersachsen' },
  { code: 'NW', name: 'Nordrhein-Westfalen' },
  { code: 'RP', name: 'Rheinland-Pfalz' },
  { code: 'SL', name: 'Saarland' },
  { code: 'SN', name: 'Sachsen' },
  { code: 'ST', name: 'Sachsen-Anhalt' },
  { code: 'SH', name: 'Schleswig-Holstein' },
  { code: 'TH', name: 'Thüringen' },
];

export const BUNDESLAND_STORAGE_KEY = 'ds_bundesland_v1';

export function getSelectedBundesland(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): BundeslandCode {
  const raw = storage?.getItem(BUNDESLAND_STORAGE_KEY) as BundeslandCode | null;
  if (raw && BUNDESLAENDER.some(b => b.code === raw)) return raw;
  return 'BW';
}

export function setSelectedBundesland(
  code: BundeslandCode,
  storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): void {
  storage?.setItem(BUNDESLAND_STORAGE_KEY, code);
}

/** Anonymous Gregorian (Meeus/Jones/Butcher) algorithm for Easter Sunday in UTC. */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3=March, 4=April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function toISO(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDaysUTC(d: Date, days: number): Date {
  const n = new Date(d.getTime());
  n.setUTCDate(n.getUTCDate() + days);
  return n;
}

/** Buß- und Bettag (Saxony): Wednesday before November 23. */
function bussUndBettag(year: number): Date {
  const nov23 = new Date(Date.UTC(year, 10, 23));
  const dow = nov23.getUTCDay(); // 0=Sun..6=Sat
  const diff = dow >= 4 ? dow - 3 : dow + 4;
  return addDaysUTC(nov23, -diff);
}

/** Returns ISO date -> holiday name for a given year and German Bundesland. */
export function getGermanHolidays(year: number, land: BundeslandCode = 'BW'): Map<string, string> {
  const map = new Map<string, string>();
  const easter = easterSunday(year);

  // Nationwide fixed holidays
  map.set(`${year}-01-01`, 'Neujahr');
  map.set(`${year}-05-01`, 'Tag der Arbeit');
  map.set(`${year}-10-03`, 'Tag der Deutschen Einheit');
  map.set(`${year}-12-25`, '1. Weihnachtstag');
  map.set(`${year}-12-26`, '2. Weihnachtstag');

  // Nationwide movable holidays
  map.set(toISO(addDaysUTC(easter, -2)), 'Karfreitag');
  map.set(toISO(addDaysUTC(easter, 1)), 'Ostermontag');
  map.set(toISO(addDaysUTC(easter, 39)), 'Christi Himmelfahrt');
  map.set(toISO(addDaysUTC(easter, 50)), 'Pfingstmontag');

  // State-specific fixed holidays
  if (land === 'BW' || land === 'BY' || land === 'ST') {
    map.set(`${year}-01-06`, 'Heilige Drei Könige');
  }
  if (land === 'BE' || land === 'MV') {
    map.set(`${year}-03-08`, 'Internationaler Frauentag');
  }
  if (land === 'BY' || land === 'SL') {
    map.set(`${year}-08-15`, 'Mariä Himmelfahrt');
  }
  if (land === 'TH') {
    map.set(`${year}-09-20`, 'Weltkindertag');
  }
  if (land === 'BB' || land === 'HB' || land === 'HH' || land === 'MV' || land === 'NI' || land === 'SH' || land === 'SN' || land === 'ST' || land === 'TH') {
    map.set(`${year}-10-31`, 'Reformationstag');
  }
  if (land === 'BW' || land === 'BY' || land === 'NW' || land === 'RP' || land === 'SL') {
    map.set(`${year}-11-01`, 'Allerheiligen');
  }

  // State-specific movable holidays
  if (land === 'BW' || land === 'BY' || land === 'HE' || land === 'NW' || land === 'RP' || land === 'SL') {
    map.set(toISO(addDaysUTC(easter, 60)), 'Fronleichnam');
  }
  if (land === 'SN') {
    map.set(toISO(bussUndBettag(year)), 'Buß- und Bettag');
  }

  return map;
}

export interface Bgb193Result {
  originalISO: string;
  effectiveISO: string;
  rolledOver: boolean;
  reasons: string[];
  land: BundeslandCode;
}

/**
 * § 193 BGB: If a deadline falls on a Saturday, Sunday, or public holiday in the chosen Bundesland,
 * it automatically rolls over to the next working day.
 */
export function applyBgb193Rollover(dateISO: string, land: BundeslandCode = getSelectedBundesland()): Bgb193Result {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateISO);
  if (!m) return { originalISO: dateISO, effectiveISO: dateISO, rolledOver: false, reasons: [], land };

  let cur = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const cache = new Map<number, Map<string, string>>();
  const getMap = (y: number) => {
    let hm = cache.get(y);
    if (!hm) { hm = getGermanHolidays(y, land); cache.set(y, hm); }
    return hm;
  };

  const reasons: string[] = [];
  for (let guard = 0; guard < 14; guard++) {
    const iso = toISO(cur);
    const dow = cur.getUTCDay();
    const holiday = getMap(cur.getUTCFullYear()).get(iso);
    if (holiday) {
      reasons.push(holiday);
      cur = addDaysUTC(cur, 1);
      continue;
    }
    if (dow === 6) {
      reasons.push('Samstag');
      cur = addDaysUTC(cur, 1);
      continue;
    }
    if (dow === 0) {
      reasons.push('Sonntag');
      cur = addDaysUTC(cur, 1);
      continue;
    }
    break;
  }

  const effectiveISO = toISO(cur);
  return {
    originalISO: dateISO,
    effectiveISO,
    rolledOver: effectiveISO !== dateISO,
    reasons,
    land,
  };
}

export function formatIsoDE(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

/** Adds calendar months to an ISO date (clamping to month end, e.g. Jan 31 + 1m -> Feb 28/29). */
export function addMonthsISO(dateISO: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateISO);
  if (!m) return dateISO;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const targetMonth = mo + months;
  const targetYear = y + Math.floor(targetMonth / 12);
  const normMonth = ((targetMonth % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, normMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, maxDay);
  return toISO(new Date(Date.UTC(targetYear, normMonth, clampedDay)));
}
