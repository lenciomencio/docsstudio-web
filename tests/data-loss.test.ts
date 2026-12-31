import { describe, it, expect, beforeEach, vi } from 'vitest';
import { installMemoryIndexedDB, resetMemoryIndexedDB } from './idb-memory';
import * as XLSX from 'xlsx';
import { fromXlsx, toXlsxBytes, SheetModel } from '../src/core/xlsxio';
import { Engine, displayValue } from '../src/core/formula';
import { plan, LocalDoc } from '../src/sync/plan';
import type { DriveFile } from '../src/sync/drive';
import type { Meta } from '../src/store';

installMemoryIndexedDB();

const store = await import('../src/store');
const { encodeDoc } = await import('../src/sync/codec');

const meta = (id: string, updated: number, name = 'Doc ' + id): Meta => ({ id, name, type: 'docx', updated });
const file = (id: string, version: number, updated: number, fileId = 'f-' + id): DriveFile =>
  ({ id: fileId, name: 'Doc ' + id + '.docx.docsstudio.json', version: String(version), appProperties: { ds: '1', dsId: id, dsType: 'docx', dsUpdated: String(updated), dsDev: 'x' } });

beforeEach(() => {
  resetMemoryIndexedDB();
});

describe('atomic saveDoc / putDoc', () => {
  it('writes content and metadata together', async () => {
    const m = meta('atom1', 1, 'Ugovor');
    await store.saveDoc(m, { html: '<p>novo</p>' });
    expect(await store.getMeta('atom1')).toMatchObject({ id: 'atom1', name: 'Ugovor' });
    expect(await store.getData('atom1')).toEqual({ html: '<p>novo</p>' });
    await store.putDoc({ ...m, name: 'Ugovor 2', updated: m.updated }, { html: '<p>sync</p>' });
    expect((await store.getMeta('atom1'))?.name).toBe('Ugovor 2');
    expect(await store.getData('atom1')).toEqual({ html: '<p>sync</p>' });
  });
  it('does not leave new content with old metadata when the write fails', async () => {
    const m = meta('atom2', 5, 'Staro');
    await store.putDoc(m, { html: '<p>staro</p>' });
    const db = await new Promise<any>((resolve, reject) => {
      const r = indexedDB.open('docsstudio', 1);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const orig = db.transaction.bind(db);
    db.transaction = (names: string | string[], mode?: IDBTransactionMode) => {
      const t = orig(names, mode);
      const os = t.objectStore.bind(t);
      t.objectStore = (n: string) => {
        const s = os(n);
        if (n === 'meta' && mode === 'readwrite') {
          const put = s.put.bind(s);
          s.put = () => { throw new Error('disk'); };
          void put;
        }
        return s;
      };
      return t;
    };
    await expect(store.saveDoc({ ...m, name: 'Novo' }, { html: '<p>novo</p>' })).rejects.toThrow();
    db.transaction = orig;
    expect(await store.getData('atom2')).toEqual({ html: '<p>staro</p>' });
    expect((await store.getMeta('atom2'))?.name).toBe('Staro');
  });
});

describe('offline delete vs later Drive change', () => {
  it('remembers the Drive version on the deletion record', async () => {
    await store.putDoc(meta('del1', 10), { html: '<p>x</p>' });
    await store.cloudSet('del1', { fileId: 'f-del1', version: '7', base: 10, folder: 'F' });
    await store.deleteDoc('del1');
    expect(await store.kvGet('cloudTombs')).toEqual([{ id: 'del1', fileId: 'f-del1', exportId: undefined, version: '7' }]);
  });
  it('does not trash Drive when the file changed after the offline delete', () => {
    const tombs = [{ id: 'a', fileId: 'f-a', version: '3' }];
    expect(plan([], [file('a', 4, 40)], tombs, 'F')).toEqual([expect.objectContaining({ kind: 'revive', id: 'a' })]);
    expect(plan([], [file('a', 3, 10)], tombs, 'F')).toEqual([{ kind: 'trash', id: 'a', fileId: 'f-a' }]);
  });
});

describe('pending download vs unsynced local edit', () => {
  it('keeps a local edit made after a pending pull and stores Drive as a conflict copy', async () => {
    const id = 'edit1';
    await store.putDoc(meta(id, 10, 'Plan'), { html: '<p>lokalno staro</p>' });
    await store.cloudSet(id, { fileId: 'f-edit1', version: '3', base: 40, folder: 'F', pending: true, pendingVersion: '4' });
    await store.saveDoc(meta(id, 10, 'Plan'), { html: '<p>offline izmjena</p>' });
    const local = await store.getMeta(id);
    expect(local!.updated).toBeGreaterThan(40);

    const remoteBody = encodeDoc(meta(id, 40, 'Plan'), { html: '<p>sa Drive-a</p>' }, 'other');
    vi.stubGlobal('navigator', { onLine: true, userAgent: 'test' });
    vi.stubGlobal('fetch', async (url: string) => {
      const u = String(url);
      if (u.includes('alt=media')) return new Response(remoteBody, { status: 200 });
      return new Response(JSON.stringify({ id: 'f-edit1', name: 'Plan.docx.docsstudio.json', version: '4', appProperties: { ds: '1', dsId: id, dsType: 'docx', dsUpdated: '40' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    await store.kvSet('gtoken', { token: 'tok', exp: Date.now() + 3_600_000, email: 'darioperic@gmail.com', scopes: 'https://www.googleapis.com/auth/drive.file openid email' });
    vi.useFakeTimers();
    const sync = await import('../src/sync');
    await sync.setEnabled(true);
    const st = await sync.ensureLocal(id);
    vi.useRealTimers();
    expect(st).toBe('ok');
    expect(await store.getData(id)).toEqual({ html: '<p>offline izmjena</p>' });
    const recents = await store.listRecent();
    const copy = recents.find(x => x.id !== id && /konflikt|conflict|Konflikt|sukob|تعارض|conflit|conflicto|conflitto|конфликт/.test(x.name));
    expect(copy).toBeTruthy();
    expect(await store.getData(copy!.id)).toEqual({ html: '<p>sa Drive-a</p>' });
    vi.unstubAllGlobals();
  });
  it('putDocIfUnchanged compares a large PDF buffer without JSON.stringify', async () => {
    const id = 'pdfbig';
    const bytes = new Uint8Array(12 * 1024 * 1024);
    bytes[0] = 37; bytes[1] = 80; bytes[bytes.length - 1] = 9;
    const state = { srcs: [bytes], pages: [{ src: 0, index: 0 }], annots: {} };
    await store.putDoc({ id, name: 'TNC', type: 'pdf', updated: 10 }, state);
    const spy = vi.spyOn(JSON, 'stringify');
    const t0 = Date.now();
    const applied = await store.putDocIfUnchanged(
      id,
      { updated: 10, data: state, checkData: true },
      { id, name: 'TNC', type: 'pdf', updated: 20 },
      { srcs: [new Uint8Array([1])], pages: [], annots: {} },
      { fileId: 'f', version: '2', base: 20, folder: 'F' },
    );
    const ms = Date.now() - t0;
    const dumped = spy.mock.calls.some(args => {
      const v = args[0] as any;
      return v === state || v === bytes || (v && typeof v === 'object' && (v.srcs || v instanceof Uint8Array || (v.byteLength && v.byteLength >= 12 * 1024 * 1024)));
    });
    spy.mockRestore();
    expect(applied).toBe(true);
    expect(ms).toBeLessThan(1500);
    expect(dumped).toBe(false);
    expect(((await store.getData(id)) as any).srcs[0].byteLength).toBe(1);
  });
  it('putDocIfUnchanged refuses to overwrite a document that changed after the snapshot', async () => {
    const id = 'race1';
    await store.putDoc(meta(id, 10), { html: '<p>a</p>' });
    await store.saveDoc(meta(id, 10), { html: '<p>b</p>' });
    const applied = await store.putDocIfUnchanged(
      id,
      { updated: 10, data: { html: '<p>a</p>' }, checkData: true },
      meta(id, 99, 'Drive'),
      { html: '<p>drive</p>' },
      { fileId: 'f', version: '2', base: 99, folder: 'F' },
    );
    expect(applied).toBe(false);
    expect(await store.getData(id)).toEqual({ html: '<p>b</p>' });
  });
});

describe('Excel round trip keeps original cell types', () => {
  function book(cells: Record<string, XLSX.CellObject>): Uint8Array {
    const ws: XLSX.WorkSheet = { ...cells, '!ref': 'A1:E1' };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'List1');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
  }
  it('keeps leading zeros, long text IDs, dates, literal = text and real formulas', () => {
    const src = book({
      A1: { t: 's', v: '001234' },
      B1: { t: 's', v: '1234567890123456789' },
      C1: { t: 'n', v: 46022, z: 'yyyy-mm-dd', w: '2026-01-01' },
      D1: { t: 's', v: '=nije formula' },
      E1: { t: 'n', f: '1+2', v: 3 },
    });
    // date serial 46022 is 2026-01-01 in the 1900 system used by SheetJS
    const imported = fromXlsx(src);
    expect(imported[0].cells.A1).toBe('001234');
    expect(imported[0].cells.B1).toBe('1234567890123456789');
    expect(imported[0].cells.D1).toBe('=nije formula');
    expect(imported[0].cells.E1).toBe('=1+2');
    const engine = new Engine(imported);
    expect(displayValue(engine.get('List1', 'A1'))).toBe('001234');
    expect(displayValue(engine.get('List1', 'D1'))).toBe('=nije formula');
    expect(engine.get('List1', 'E1')).toBe(3);

    const out = toXlsxBytes(imported);
    const wb = XLSX.read(out, { type: 'array', cellFormula: true, cellNF: true, cellText: true });
    const ws = wb.Sheets.List1;
    expect(ws.A1.t).toBe('s'); expect(String(ws.A1.v)).toBe('001234');
    expect(ws.B1.t).toBe('s'); expect(String(ws.B1.v)).toBe('1234567890123456789');
    expect(ws.C1.t).toBe('n'); expect(XLSX.SSF.is_date(String(ws.C1.z || ''))).toBe(true);
    expect(ws.D1.t).toBe('s'); expect(String(ws.D1.v)).toBe('=nije formula'); expect(ws.D1.f).toBeUndefined();
    expect(ws.E1.f).toBe('1+2');

    const again = fromXlsx(out);
    expect(again[0].cells.A1).toBe('001234');
    expect(again[0].cells.B1).toBe('1234567890123456789');
    expect(again[0].cells.D1).toBe('=nije formula');
    expect(again[0].cells.E1).toBe('=1+2');
  });
  it('recomputes a preserved formula after a referenced cell is edited', () => {
    const src = book({
      A1: { t: 'n', v: 10 },
      B1: { t: 'n', f: 'A1*2', v: 20, z: '0.00', w: '20.00' },
    });
    const imported = fromXlsx(src);
    expect(imported[0].cells.B1).toBe('=A1*2');
    imported[0].cells.A1 = '50';
    const wb = XLSX.read(toXlsxBytes(imported), { type: 'array', cellFormula: true, cellNF: true, cellText: true });
    expect(wb.Sheets.List1.B1.f).toBe('A1*2');
    expect(wb.Sheets.List1.B1.v).toBe(100);
    expect(String(wb.Sheets.List1.B1.z || '')).toMatch(/0\.00/);
    expect(wb.Sheets.List1.B1.w).not.toBe('20.00');
  });
  it('still treats a user-edited formula as a formula', () => {
    const sheets: SheetModel[] = [{ name: 'List1', cells: { A1: '2', A2: '=A1*3' } }];
    const wb = XLSX.read(toXlsxBytes(sheets), { type: 'array', cellFormula: true });
    expect(wb.Sheets.List1.A2.f).toBe('A1*3');
    expect(wb.Sheets.List1.A2.v).toBe(6);
  });
});
