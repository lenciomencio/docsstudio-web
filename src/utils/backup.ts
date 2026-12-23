// AES-GCM 256-bit password-encrypted local backup (.dsbackup): export, non-destructive recovery test, and restore.
import { t7 } from '../i18n7';
import { t71, type K71 } from '../i18n71';
import { h, modal, pickFile, toast, confirmBox } from '../ui';
import { bytesToBase64 } from '../android';
import { encryptJson, decryptJson, isEncryptedBlob } from './crypto';
import { listRecent, getData, getMeta, putDocsAtomic, removeLocal, type Meta } from '../store';
import { loadDocTags, saveDocTags, VAULT_STORAGE_KEY, VAULT_NOTES_KEY, FAMILY_INDEX_KEY, FAMILY_PREFIX } from '../core/vault';
import { loadFormsProfile, saveFormsProfile, FORMS_ENC_STORAGE_KEY } from '../core/forms';
import { KV, ls, saveBytes } from './kit71';

interface BackupDocRecord { meta: Meta; data: unknown }
export interface BackupPayload {
  format: 'docsstudio-backup-v1';
  createdAt: number;
  tags: Record<string, string[]>;
  profile: ReturnType<typeof loadFormsProfile>;
  docs: BackupDocRecord[];
  /** v7.1: records of the other modules (localStorage values as they are; vault parts stay encrypted with their own PIN) */
  local?: Record<string, string>;
  /** v7.1: what the file must contain, so a missing record is noticed */
  manifest?: { docIds: string[]; localKeys: string[] };
}

export const LAST_BACKUP_KEY = 'ds_last_backup_v1';
export const LAST_BACKUP_TEST_KEY = 'ds_last_backup_test_v1';
/** Lists with ids: a restore adds what is missing and never overwrites an entry that exists on this device. */
export const LIST_KEYS = ['ds_cases_v1', 'ds_contracts_v1', 'ds_expirations_v1', 'ds_termine_v1', 'ds_bills_v1', 'ds_arbeitszeit_v1', 'ds_arbeitszeit_presets_v1', 'ds_doc_wallet_v1', 'ds_calendar_v1'] as const;
const MAP_KEYS = ['ds_inbox_meta_v1'] as const;
const PREF_KEYS = ['ds_emergency_folder_v1', 'ds_name_pattern_v1', 'ds_expiry_thresholds_v1', 'ds_dashboard_v1', 'ds_bundesland_v1', 'ds_theme_v1', 'ds_translate_progress_v1', 'ds_schema_version'] as const;
/** Restored only as one set, and only on a device that has no vault yet: they belong to one PIN. */
export const VAULT_KEYS = [VAULT_STORAGE_KEY, VAULT_NOTES_KEY, FORMS_ENC_STORAGE_KEY, 'ds_doc_wallet_enc_v2'] as const;
// AI keys (ds_ai_settings_v1) are never part of a backup.

function serializeData(val: unknown): unknown {
  if (val instanceof Uint8Array) return { __u8: bytesToBase64(val) };
  if (Array.isArray(val)) return val.map(serializeData);
  if (val && typeof val === 'object') return Object.fromEntries(Object.entries(val as Record<string, unknown>).map(([k, v]) => [k, serializeData(v)]));
  return val;
}
function deserializeData(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(deserializeData);
  if (val && typeof val === 'object') {
    const o = val as Record<string, unknown>;
    if (typeof o.__u8 === 'string' && Object.keys(o).length === 1) {
      const bin = atob(o.__u8);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    }
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, deserializeData(v)]));
  }
  return val;
}

export async function createEncryptedBackup(password: string): Promise<string> {
  if (!password || password.length < 4) throw new Error(t71('bkShort'));
  const docs: BackupDocRecord[] = [];
  for (const meta of await listRecent()) docs.push({ meta, data: serializeData(await getData(meta.id)) });
  const st = ls();
  const local: Record<string, string> = {};
  const family = (JSON.parse(st?.getItem(FAMILY_INDEX_KEY) || '[]') as { id: string }[]).map(m => FAMILY_PREFIX + m.id);
  for (const k of [...LIST_KEYS, ...MAP_KEYS, ...PREF_KEYS, ...VAULT_KEYS, FAMILY_INDEX_KEY, ...family]) { const v = st?.getItem(k); if (v != null) local[k] = v; }
  const payload: BackupPayload = {
    format: 'docsstudio-backup-v1', createdAt: Date.now(), tags: loadDocTags() as unknown as Record<string, string[]>, profile: loadFormsProfile(), docs, local,
    manifest: { docIds: docs.map(d => d.meta.id), localKeys: Object.keys(local) },
  };
  const encrypted = await encryptJson(payload, password);
  return JSON.stringify({ app: 'DocsStudio', backupVersion: 1, encrypted }, null, 2);
}

// ---------- recovery test ----------
export type BackupErrorCode = 'format' | 'password' | 'schema' | 'partial' | 'write';
export class BackupError extends Error { constructor(public code: BackupErrorCode, public report?: BackupReport) { super(t71(('bkErr_' + code) as K71)); } }
export interface BackupIssue { kind: 'missing' | 'corrupt'; what: string }
export interface BackupReport {
  createdAt: number;
  counts: { documents: number; cases: number; contracts: number; expirations: number; appointments: number; bills: number; shifts: number; inbox: number; familyMembers: number; vaultItems: number | null };
  encryptedVaultParts: number;
  issues: BackupIssue[];
}

/** Decrypts in memory. Wrong password and damaged ciphertext both fail the AES-GCM authentication check. */
async function openBackup(jsonText: string, password: string): Promise<BackupPayload> {
  let blob: unknown;
  try { blob = JSON.parse(jsonText)?.encrypted; } catch { throw new BackupError('format'); }
  if (!isEncryptedBlob(blob)) throw new BackupError('format');
  let p: BackupPayload;
  try { p = await decryptJson<BackupPayload>(blob, password); } catch { throw new BackupError('password'); }
  if (p?.format !== 'docsstudio-backup-v1' || !Array.isArray(p.docs) || typeof p.createdAt !== 'number') throw new BackupError('schema');
  return p;
}
async function docProblem(meta: Meta, d: any): Promise<boolean> {
  if (!meta || typeof meta.id !== 'string' || typeof meta.name !== 'string') return true;
  switch (meta.type) {
    case 'docx': return typeof d?.html !== 'string';
    case 'xlsx': return !Array.isArray(d?.sheets) || !d.sheets.length;
    case 'pptx': return !Array.isArray(d?.slides);
    case 'pdf': {
      if (!Array.isArray(d?.srcs) || !Array.isArray(d?.pages) || !d.srcs.length) return true;
      const { PDFDocument } = await import('pdf-lib');
      const counts: number[] = [];
      for (const s of d.srcs) {
        if (!(s instanceof Uint8Array)) return true;
        try { counts.push((await PDFDocument.load(s, { ignoreEncryption: true, updateMetadata: false })).getPageCount()); } catch { return true; }
      }
      return d.pages.some((p: any) => !(p?.src in counts) || p.index < 0 || p.index >= counts[p.src]);
    }
    default: return true;
  }
}
async function inspect(p: BackupPayload, vaultPin?: string): Promise<{ report: BackupReport; docs: BackupDocRecord[]; local: Record<string, string> }> {
  const issues: BackupIssue[] = [];
  const docs: BackupDocRecord[] = [];
  const ids = new Set<string>();
  for (const r of p.docs) {
    let data: unknown, bad = true;
    try { data = deserializeData(r?.data); bad = await docProblem(r?.meta, data); } catch { /* bad */ }
    if (typeof r?.meta?.id === 'string') ids.add(r.meta.id);
    if (bad) issues.push({ kind: 'corrupt', what: r?.meta?.name || '?' }); else docs.push({ meta: r.meta, data });
  }
  for (const id of p.manifest?.docIds ?? []) if (!ids.has(id)) issues.push({ kind: 'missing', what: id });
  const local: Record<string, string> = {};
  const len: Record<string, number> = {};
  const src = p.local ?? {};
  for (const [k, v] of Object.entries(src)) {
    const raw = k === 'ds_name_pattern_v1' || k === 'ds_bundesland_v1' || k === 'ds_schema_version';
    try {
      if (typeof v !== 'string') throw 0;
      const val = raw ? v : JSON.parse(v);
      if ((LIST_KEYS as readonly string[]).includes(k) || k === FAMILY_INDEX_KEY) { if (!Array.isArray(val) || val.some(x => typeof x?.id !== 'string')) throw 0; len[k] = val.length; }
      else if (k === 'ds_inbox_meta_v1') { if (!val || typeof val !== 'object') throw 0; len[k] = Object.keys(val).length; }
      else if (k !== VAULT_STORAGE_KEY && (VAULT_KEYS as readonly string[]).includes(k)) { if (!isEncryptedBlob(val)) throw 0; }
      else if (k.startsWith(FAMILY_PREFIX) && !(isEncryptedBlob(val?.data) && isEncryptedBlob(val?.pinWrap))) throw 0;
      local[k] = v;
    } catch { issues.push({ kind: 'corrupt', what: k }); }
  }
  for (const k of p.manifest?.localKeys ?? []) if (!(k in src)) issues.push({ kind: 'missing', what: k });
  for (const m of len[FAMILY_INDEX_KEY] ? (JSON.parse(local[FAMILY_INDEX_KEY]) as { id: string; name: string }[]) : []) if (!(FAMILY_PREFIX + m.id in src)) issues.push({ kind: 'missing', what: m.name });
  // vault items can only be counted with the vault PIN; without it the report says so instead of guessing
  let vaultItems: number | null = null;
  const enc = [VAULT_NOTES_KEY, 'ds_doc_wallet_enc_v2'].filter(k => local[k]);
  if (!enc.length) vaultItems = 0;
  else if (vaultPin) {
    try { vaultItems = 0; for (const k of enc) { const a = await decryptJson<unknown[]>(JSON.parse(local[k]), vaultPin); vaultItems += Array.isArray(a) ? a.length : 0; } }
    catch { vaultItems = null; issues.push({ kind: 'corrupt', what: t71('bkVaultPinBad') }); }
  }
  const n = (k: string) => len[k] ?? 0;
  return {
    docs, local,
    report: {
      createdAt: p.createdAt, issues, encryptedVaultParts: Object.keys(local).filter(k => (VAULT_KEYS as readonly string[]).includes(k) && k !== VAULT_STORAGE_KEY || k.startsWith(FAMILY_PREFIX)).length,
      counts: { documents: docs.length, cases: n('ds_cases_v1'), contracts: n('ds_contracts_v1'), expirations: n('ds_expirations_v1'), appointments: n('ds_termine_v1'), bills: n('ds_bills_v1'), shifts: n('ds_arbeitszeit_v1'), inbox: n('ds_inbox_meta_v1'), familyMembers: n(FAMILY_INDEX_KEY), vaultItems },
    },
  };
}
/** Backup Recovery Test: real decryption and validation in memory. It writes nothing to this app's data. */
export async function testBackup(jsonText: string, password: string, vaultPin?: string): Promise<BackupReport> {
  return (await inspect(await openBackup(jsonText, password), vaultPin)).report;
}

// ---------- restore ----------
const PLAIN_PROFILE_KEYS = ['ds_instant_forms_v1', 'ds_doc_tags_v1'];
/**
 * All or nothing. The file is decrypted and checked before the first write; documents go in as one database
 * transaction; if anything fails, the previous records are put back.
 */
export async function restoreEncryptedBackup(jsonText: string, password: string, o: { allowPartial?: boolean } = {}): Promise<number> {
  const payload = await openBackup(jsonText, password);
  const { docs, local, report } = await inspect(payload);
  if (report.issues.length && !o.allowPartial) throw new BackupError('partial', report);

  const st = ls() as KV | undefined;
  const next: Record<string, string> = {};
  const cur = (k: string) => st?.getItem(k) ?? null;
  for (const k of LIST_KEYS) if (local[k]) {
    if (k === 'ds_doc_wallet_v1' && cur('ds_doc_wallet_enc_v2')) continue;
    const have = JSON.parse(cur(k) || '[]') as { id: string }[];
    next[k] = JSON.stringify([...have, ...(JSON.parse(local[k]) as { id: string }[]).filter(x => !have.some(y => y.id === x.id))]);
  }
  for (const k of MAP_KEYS) if (local[k]) next[k] = JSON.stringify({ ...JSON.parse(local[k]), ...JSON.parse(cur(k) || '{}') });
  for (const k of PREF_KEYS) if (local[k] && cur(k) === null) next[k] = local[k];
  if (cur(VAULT_STORAGE_KEY) === null) for (const k of VAULT_KEYS) if (local[k]) next[k] = local[k];
  if (local[FAMILY_INDEX_KEY]) {
    const have = JSON.parse(cur(FAMILY_INDEX_KEY) || '[]') as { id: string }[];
    const add = (JSON.parse(local[FAMILY_INDEX_KEY]) as { id: string }[]).filter(m => !have.some(x => x.id === m.id) && local[FAMILY_PREFIX + m.id]);
    if (add.length) { next[FAMILY_INDEX_KEY] = JSON.stringify([...have, ...add]); for (const m of add) next[FAMILY_PREFIX + m.id] = local[FAMILY_PREFIX + m.id]; }
  }

  const before = [...Object.keys(next), ...PLAIN_PROFILE_KEYS].map(k => [k, cur(k)] as const);
  const prevDocs: { meta: Meta; data: unknown }[] = [];
  const added: string[] = [];
  for (const d of docs) { const m = await getMeta(d.meta.id); if (m) prevDocs.push({ meta: m, data: await getData(m.id) }); else added.push(d.meta.id); }
  let docsWritten = false;
  try {
    await putDocsAtomic(docs);
    docsWritten = true;
    for (const [k, v] of Object.entries(next)) st?.setItem(k, v);
    if (payload.tags && Object.keys(payload.tags).length) saveDocTags({ ...loadDocTags(), ...(payload.tags as any) });
    const profileInVault = !!next[FORMS_ENC_STORAGE_KEY];
    if (!profileInVault && payload.profile && Object.values(payload.profile).some(v => String(v ?? '').trim())) saveFormsProfile(payload.profile);
  } catch (e) {
    console.error(e);
    for (const [k, v] of before) { try { if (v === null) st?.removeItem(k); else st?.setItem(k, v); } catch { /* keep going */ } }
    if (docsWritten) { try { await putDocsAtomic(prevDocs); for (const id of added) await removeLocal(id); } catch (e2) { console.error(e2); } }
    throw new BackupError('write');
  }
  return docs.length;
}

export function reportView(r: BackupReport): HTMLElement {
  const row = (k: K71, v: string) => h('div', { class: 'v6-subrow' }, h('span', {}, t71(k)), h('strong', {}, v));
  const c = r.counts;
  return h('div', { class: 'v6-card', 'data-testid': 'backup-report' },
    h('div', { class: 'v6-alert ' + (r.issues.length ? 'warn' : 'ok'), 'data-testid': 'backup-report-status' }, r.issues.length ? t71('bkIssues', { n: r.issues.length }) : t71('bkOk')),
    row('bkCreated', new Date(r.createdAt).toLocaleString()),
    row('bkDocs', String(c.documents)), row('hubCases', String(c.cases)), row('hubContracts', String(c.contracts)), row('hubExpiry', String(c.expirations)), row('hubTermin', String(c.appointments)),
    row('bkBills', String(c.bills)), row('bkShifts', String(c.shifts)), row('bkFamily', String(c.familyMembers)),
    row('bkVaultItems', c.vaultItems === null ? t71('bkVaultLocked', { n: r.encryptedVaultParts }) : String(c.vaultItems)),
    ...r.issues.slice(0, 12).map(i => h('div', { class: 'v6-warn-line' }, t71(i.kind === 'missing' ? 'bkMissing' : 'bkCorrupt') + ': ' + i.what)));
}

export function openBackupModal(onRestored: () => void) {
  const passIn = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: t71('bkPassHint'), 'data-testid': 'backup-pass' }) as HTMLInputElement;
  const status = h('p', { class: 'muted', style: { margin: '0' }, 'data-testid': 'backup-status' }, t71('bkIntro'));
  const out = h('div', {});
  const say = (s: string, err = false) => { status.textContent = s; status.className = err ? 'error' : 'muted'; };
  const pick = async () => {
    if (!passIn.value) { say(t71('bkNeedPass'), true); return null; }
    const files = await pickFile('.dsbackup,application/json,application/octet-stream', false);
    return files[0] ? files[0].text() : null;
  };

  const m = modal(t7('backupTitle'), h('div', { class: 'stack' },
    h('label', { class: 'field' }, h('span', {}, t71('bkPass')), passIn),
    status, out,
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', 'data-testid': 'backup-export-btn', onclick: async () => {
        try {
          say(t71('working'));
          const content = await createEncryptedBackup(passIn.value);
          saveBytes('DocsStudio-backup-' + new Date().toISOString().slice(0, 10) + '.dsbackup', 'application/octet-stream', new TextEncoder().encode(content));
          ls()?.setItem(LAST_BACKUP_KEY, String(Date.now()));
          toast(t71('bkDone'), 2800);
          m.close();
        } catch (e) { say((e as Error).message, true); }
      } }, '⬇️ ' + t71('bkExport')),
      h('button', { class: 'btn', 'data-testid': 'backup-test-btn', onclick: async () => {
        const text = await pick();
        if (text === null) return;
        try {
          say(t71('working'));
          const r = await testBackup(text, passIn.value);
          ls()?.setItem(LAST_BACKUP_TEST_KEY, JSON.stringify({ at: Date.now(), ok: !r.issues.length }));
          out.replaceChildren(reportView(r)); say(t71('bkTestNote'));
        } catch (e) { out.replaceChildren(); say((e as Error).message, true); }
      } }, '🧪 ' + t71('bkTest')),
      h('button', { class: 'btn', 'data-testid': 'backup-import-btn', onclick: async () => {
        const text = await pick();
        if (text === null) return;
        const run = async (allowPartial: boolean) => {
          const n = await restoreEncryptedBackup(text, passIn.value, { allowPartial });
          toast(t71('bkRestored', { n }), 3000);
          m.close();
          onRestored();
        };
        try { say(t71('working')); await run(false); }
        catch (e) {
          if (e instanceof BackupError && e.code === 'partial' && e.report) {
            out.replaceChildren(reportView(e.report)); say(e.message, true);
            if (await confirmBox(t71('bkImport'), t71('bkPartialAsk'), t71('bkImport'))) { try { await run(true); } catch (e2) { say((e2 as Error).message, true); } }
          } else say((e as Error).message, true);
        }
      } }, '⬆️ ' + t71('bkImport')),
    ),
  ));
}
