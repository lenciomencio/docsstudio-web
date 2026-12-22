import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { encryptJson, decryptJson } from '../src/utils/crypto';

const db = vi.hoisted(() => ({ meta: new Map<string, any>(), data: new Map<string, any>(), fail: false }));
vi.mock('../src/store', () => ({
  listRecent: async () => [...db.meta.values()], getMeta: async (id: string) => db.meta.get(id), getData: async (id: string) => db.data.get(id),
  putDocsAtomic: async (r: any[]) => { if (db.fail) throw new Error('disk'); for (const x of r) { db.meta.set(x.meta.id, x.meta); db.data.set(x.meta.id, x.data); } },
  removeLocal: async (id: string) => { db.meta.delete(id); db.data.delete(id); }, saveDoc: vi.fn(), newId: () => 'n',
}));
import { createEncryptedBackup, testBackup, restoreEncryptedBackup, BackupError } from '../src/utils/backup';
import * as V from '../src/core/vault';

const m = new Map<string, string>();
let failOn = '';
const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { if (k === failOn) throw new Error('quota'); m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
const PASS = 'Tajna-lozinka-2027';
const state = () => JSON.stringify([[...m], [...db.meta], [...db.data].map(([k, v]) => [k, JSON.stringify(v)])]);
const wipe = () => { m.clear(); db.meta.clear(); db.data.clear(); };
/** Re-encrypts a changed payload with the right password, to simulate a file that decrypts but is incomplete. */
const tamper = async (file: string, fn: (p: any) => void) => { const j = JSON.parse(file); const p = await decryptJson<any>(j.encrypted, PASS); fn(p); return JSON.stringify({ ...j, encrypted: await encryptJson(p, PASS) }); };

beforeEach(async () => {
  vi.stubGlobal('localStorage', st); wipe(); failOn = ''; db.fail = false; V.lockVaultSession();
  const pdf = await PDFDocument.create(); pdf.addPage();
  db.meta.set('p', { id: 'p', name: 'Bescheid', type: 'pdf', updated: 1 }); db.data.set('p', { srcs: [await pdf.save()], pages: [{ src: 0, index: 0, rot: 0, key: 'k' }], annots: {} });
  db.meta.set('w', { id: 'w', name: 'Brief', type: 'docx', updated: 1 }); db.data.set('w', { html: '<p>Hallo</p>' });
  m.set('ds_cases_v1', JSON.stringify([{ id: 'c1', title: 'Fall' }])); m.set('ds_contracts_v1', JSON.stringify([{ id: 'k1' }, { id: 'k2' }]));
  m.set('ds_ai_settings_v1', JSON.stringify({ provider: 'groq', apiKeys: { groq: 'GEHEIMER-KEY' } }));
});

describe('Backup Recovery Test', () => {
  it('right password: really decrypts, counts and writes nothing', async () => {
    await V.setupVaultPin('1234'); await V.saveVaultNotes([{ id: '1', title: 'N', body: 'b', updated: 1 }]);
    await V.addFamilyMember({ name: 'Ana', role: 'child', pin: '1111' });
    const file = await createEncryptedBackup(PASS), before = state();
    expect(file).not.toContain('Hallo'); expect(file).not.toContain('GEHEIMER-KEY');
    const r = await testBackup(file, PASS);
    expect(r.issues).toEqual([]); expect(r.counts).toMatchObject({ documents: 2, cases: 1, contracts: 2, familyMembers: 1, vaultItems: null });
    expect((await testBackup(file, PASS, '1234')).counts.vaultItems).toBe(1);
    expect(state()).toBe(before);
    expect(JSON.stringify(await decryptJson<any>(JSON.parse(file).encrypted, PASS))).not.toContain('GEHEIMER-KEY');
  });
  it('wrong password, damaged ciphertext and foreign files are refused, data untouched', async () => {
    const file = await createEncryptedBackup(PASS), before = state();
    await expect(testBackup(file, 'falsch')).rejects.toMatchObject({ code: 'password' });
    await expect(restoreEncryptedBackup(file, 'falsch')).rejects.toBeInstanceOf(BackupError);
    const j = JSON.parse(file); const key = Object.keys(j.encrypted).find(k => typeof j.encrypted[k] === 'string' && j.encrypted[k].length > 200)!;
    const s = j.encrypted[key]; j.encrypted[key] = s.slice(0, 100) + (s[100] === 'A' ? 'B' : 'A') + s.slice(101);
    await expect(testBackup(JSON.stringify(j), PASS)).rejects.toMatchObject({ code: 'password' });
    await expect(testBackup('{"a":1}', PASS)).rejects.toMatchObject({ code: 'format' }); await expect(testBackup('no json', PASS)).rejects.toMatchObject({ code: 'format' });
    await expect(testBackup(JSON.stringify({ encrypted: await encryptJson({ hello: 1 }, PASS) }), PASS)).rejects.toMatchObject({ code: 'schema' });
    expect(state()).toBe(before);
  });
  it('notices missing and corrupt records and restores nothing without consent', async () => {
    const file = await tamper(await createEncryptedBackup(PASS), p => { p.docs = p.docs.filter((d: any) => d.meta.id !== 'w'); p.docs[0].data.srcs[0].__u8 = btoa('not a pdf'); delete p.local.ds_cases_v1; });
    const r = await testBackup(file, PASS);
    expect(r.issues.map(i => i.kind + ':' + i.what).sort()).toEqual(['corrupt:Bescheid', 'missing:ds_cases_v1', 'missing:w']);
    wipe(); const before = state();
    await expect(restoreEncryptedBackup(file, PASS)).rejects.toMatchObject({ code: 'partial' }); expect(state()).toBe(before);
    expect(await restoreEncryptedBackup(file, PASS, { allowPartial: true })).toBe(0); expect(JSON.parse(m.get('ds_contracts_v1')!)).toHaveLength(2);
  });
});
describe('Restore', () => {
  it('brings everything back on an empty device, including the vault with its own PIN', async () => {
    await V.setupVaultPin('1234'); await V.saveVaultNotes([{ id: '1', title: 'N', body: 'b', updated: 1 }]);
    const a = await V.addFamilyMember({ name: 'Ana', role: 'child', pin: '1111' });
    const file = await createEncryptedBackup(PASS); V.lockVaultSession(); wipe();
    expect(await restoreEncryptedBackup(file, PASS)).toBe(2);
    expect(db.data.get('p').srcs[0]).toBeInstanceOf(Uint8Array);
    expect(await V.verifyVaultPin('1234')).toBe(true); expect((await V.loadVaultNotes())[0].title).toBe('N');
    expect(await V.unlockFamilyMember(a.member.id, '1111')).toBe(true);
  });
  it('adds to existing records and never replaces an existing vault', async () => {
    await V.setupVaultPin('1234'); const file = await createEncryptedBackup(PASS);
    V.lockVaultSession(); m.clear(); await V.setupVaultPin('9999'); const vault = m.get(V.VAULT_STORAGE_KEY);
    m.set('ds_cases_v1', JSON.stringify([{ id: 'c1', title: 'Neuer' }, { id: 'c9', title: 'Eigener' }]));
    await restoreEncryptedBackup(file, PASS);
    expect(m.get(V.VAULT_STORAGE_KEY)).toBe(vault);
    expect(JSON.parse(m.get('ds_cases_v1')!).map((c: any) => c.title)).toEqual(['Neuer', 'Eigener']);
  });
  it('puts everything back when a write fails half way', async () => {
    const file = await createEncryptedBackup(PASS);
    m.set('ds_cases_v1', '[]'); m.delete('ds_contracts_v1'); db.data.set('w', { html: 'neu' }); db.meta.delete('p'); db.data.delete('p');
    const before = state();
    failOn = 'ds_contracts_v1'; await expect(restoreEncryptedBackup(file, PASS)).rejects.toMatchObject({ code: 'write' }); expect(state()).toBe(before);
    failOn = ''; db.fail = true; await expect(restoreEncryptedBackup(file, PASS)).rejects.toMatchObject({ code: 'write' }); expect(state()).toBe(before);
  });
  it('still reads 7.0 backups without a manifest', async () => {
    const file = await tamper(await createEncryptedBackup(PASS), p => { delete p.local; delete p.manifest; });
    expect((await testBackup(file, PASS)).issues).toEqual([]); wipe(); expect(await restoreEncryptedBackup(file, PASS)).toBe(2);
  });
});
