// Google Drive sync engine: documents saved on one device appear on the others (Android app, iPhone, laptop).
// The "queue" is the library itself: every document changed since its last sync is sent on the next run, so
// changes made offline (or with the app closed) go out as soon as the device is online again.
import { listRecent, getMeta, getData, putDoc, removeLocal, kvGet, kvSet, cloudAll, cloudGet, cloudSet, newId, Meta, Tomb, CloudRec, readDocSnap, putDocIfUnchanged } from '../store';
import { t } from '../i18n';
import { syncConfigured } from './config';
import { Drive, AuthNeeded, HttpError } from './drive';
import { getToken, forgetToken, rejectTokenWithoutDrive, NoDriveScopeError } from './auth';
import { plan, isDirty, LocalDoc, RemoteDoc } from './plan';
import { encodeDoc, decodeDoc, encodeState, driveName, conflictName, contentHash } from './codec';
import { buildExport, exportName, EXPORT_MIME } from './exportcopy';

/** 'scope' = signed in, but Google did not give the Drive permission (tap to sign in again). */
export type Status = 'hidden' | 'off' | 'ok' | 'busy' | 'offline' | 'error' | 'auth' | 'scope';

/** Short, friendly description of a sync error: never the raw JSON Google returns. */
export function friendlyError(e: unknown): string {
  if (e instanceof HttpError) {
    if (e.status === 403 && /insufficient|ACCESS_TOKEN_SCOPE/i.test(e.body)) return t('syncNoDriveScope');
    if (e.status === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used/i.test(e.body)) return t('syncErrApiOff');
    if (e.status === 403 && /storageQuotaExceeded/i.test(e.body)) return t('syncErrQuota');
    if (e.status === 403) return t('syncErrDenied');
    if (e.status === 429 || e.status >= 500) return t('syncErrBusy', { code: e.status });
    return t('syncErrHttp', { code: e.status });
  }
  return t('syncErrOther');
}
let status: Status = 'hidden';
let detail = '';
let pendingCount = 0;
const listeners = new Set<() => void>();
export const getStatus = () => ({ status, detail, pending: pendingCount });
export function onStatus(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); }
function setStatus(s: Status, d = '') { status = s; detail = d; listeners.forEach(f => { try { f(); } catch { /* */ } }); }

let enabled = false;
let onChanged: () => void = () => { /* */ };
export const syncEnabled = () => enabled;

async function deviceId(): Promise<string> {
  let d = await kvGet<string>('deviceId');
  if (!d) { d = newId(); await kvSet('deviceId', d); }
  return d;
}

export async function initSync(changed: () => void) {
  onChanged = changed;
  if (!syncConfigured()) { setStatus('hidden'); return; }
  enabled = !!(await kvGet<boolean>('syncOn'));
  setStatus(enabled ? 'ok' : 'off');
  window.addEventListener('online', () => scheduleSync(0));
  window.addEventListener('offline', () => { if (enabled) setStatus('offline'); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(500); });
  setInterval(() => { if (document.visibilityState === 'visible') scheduleSync(0); }, 120_000);
  if (enabled) scheduleSync(300);
}

export async function setEnabled(on: boolean) {
  enabled = on;
  await kvSet('syncOn', on);
  setStatus(on ? 'ok' : (syncConfigured() ? 'off' : 'hidden'));
  if (on) scheduleSync(0);
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Called after every save, rename, delete and import. */
export function scheduleSync(ms = 2500) {
  if (!enabled) return;
  clearTimeout(timer);
  timer = setTimeout(() => { syncNow().catch(() => { /* status shows it */ }); }, ms);
}

let running: Promise<void> | null = null;
let scopeLost = false;
/** After a successful interactive sign-in the Drive permission was checked again. */
export function clearScopeLost() { scopeLost = false; }
let again = false;
export function syncNow(): Promise<void> {
  if (running) { again = true; return running; }
  running = (async () => {
    try { do { again = false; await runOnce(); } while (again); } finally { running = null; }
  })();
  return running;
}

async function token(): Promise<string | null> { return getToken(false); }

async function countPending(): Promise<number> {
  const [metas, clouds] = await Promise.all([listRecent(), cloudAll()]);
  return metas.filter(m => isDirty({ meta: m, cloud: clouds[m.id] }) && !clouds[m.id]?.pending).length + ((await kvGet<Tomb[]>('cloudTombs')) ?? []).length;
}

async function runOnce() {
  if (!enabled) return;
  pendingCount = await countPending();
  if (!navigator.onLine) { setStatus('offline'); return; }
  setStatus('busy');
  try {
    if (!(await token())) { setStatus(scopeLost ? 'scope' : 'auth'); return; }
    const changed = await syncPass();
    pendingCount = await countPending();
    await kvSet('syncLast', Date.now());
    setStatus('ok');
    if (changed) onChanged();
  } catch (e) {
    if (e instanceof NoDriveScopeError || (e instanceof HttpError && e.status === 403 && /insufficient|ACCESS_TOKEN_SCOPE/i.test(e.body))) {
      // token without the Drive permission: throw it away (also on Google) so the next sign-in asks for Drive again
      await rejectTokenWithoutDrive();
      scopeLost = true;
      setStatus('scope');
    } else if (e instanceof AuthNeeded) {
      await forgetToken();
      // Android renews the token silently; browsers need a tap on ⚠️ / "Sign in"
      if (await token().catch(() => null)) { again = true; setStatus('busy'); return; }
      setStatus('auth');
    } else if (!navigator.onLine || e instanceof TypeError) setStatus('offline', String((e as Error).message || e));
    else { console.error(e); setStatus('error', friendlyError(e)); }
  }
}

/** One full comparison with Drive. Returns true when the local library changed. */
async function syncPass(): Promise<boolean> {
  const drive = new Drive(token);
  const folder = await drive.ensureFolder(await kvGet<string>('syncFolder'));
  await kvSet('syncFolder', folder);
  const files = await drive.list(folder);
  const exports = await drive.listExports(folder).catch(e => { if (e instanceof AuthNeeded) throw e; return []; });
  const exportByDoc = new Map<string, typeof exports>();
  for (const x of exports) { const k = x.appProperties?.dsId; if (k) exportByDoc.set(k, [...(exportByDoc.get(k) || []), x]); }
  const [metas, clouds] = await Promise.all([listRecent(), cloudAll()]);
  const tombs = (await kvGet<Tomb[]>('cloudTombs')) ?? [];
  const local: LocalDoc[] = metas.map(m => ({ meta: m, cloud: clouds[m.id] }));
  const actions = plan(local, files, tombs, folder);
  const dev = await deviceId();
  let changed = false;

  const upload = async (id: string, fileId?: string) => {
    const meta = await getMeta(id);
    const data = await getData(id);
    if (!meta || data === undefined) return;
    const stateText = encodeState(data);
    const hash = contentHash(meta.name + '\n' + stateText);
    const prev = clouds[id] ?? (await cloudGet(id));
    // saved without a real change (e.g. a document was only opened): nothing to send
    if (fileId && prev && prev.fileId === fileId && prev.hash === hash && !prev.pending) { await cloudSet(id, { ...prev, base: meta.updated }); return; }
    const body = encodeDoc(meta, data, dev, stateText);
    const md: Record<string, unknown> = { name: driveName(meta), appProperties: { ds: '1', dsId: meta.id, dsType: meta.type, dsUpdated: String(meta.updated), dsDev: dev } };
    if (!fileId) Object.assign(md, { parents: [folder], mimeType: 'application/json' });
    let f;
    try { f = await drive.upload(fileId, md, body); }
    catch (e: any) {
      if (fileId && e?.status === 404) f = await drive.upload(undefined, { ...md, parents: [folder], mimeType: 'application/json' }, body);
      else throw e;
    }
    const old = clouds[id] ?? (await cloudGet(id));
    await cloudSet(id, { fileId: f.id, version: String(f.version), base: meta.updated, folder, hash, exportId: old?.exportId, exportHash: old?.exportHash, exportName: old?.exportName });
    await syncExport(id, hash);
  };
  /**
   * Openable copy next to the .docsstudio.json (export only). Updates the existing Drive file instead of
   * creating a new one; a failure here never blocks the sync of the document itself.
   */
  const syncExport = async (id: string, hash: string) => {
    const rec = await cloudGet(id);
    const meta = await getMeta(id);
    if (!rec || !meta || rec.pending) return;
    const name = exportName(meta);
    const found = exportByDoc.get(id) || [];
    let exportId = rec.exportId && found.some(x => x.id === rec.exportId) ? rec.exportId : found[0]?.id;
    // duplicates (two devices created the copy at the same moment): keep the oldest, trash the rest
    for (const x of found) if (x.id !== exportId) { try { await drive.trash(x.id); } catch { /* */ } }
    if (exportId && rec.exportHash === hash && rec.exportName === name) { if (rec.exportId !== exportId) await cloudSet(id, { ...rec, exportId }); return; }
    try {
      const data = await getData(id);
      if (data === undefined) return;
      const bytes = await buildExport(meta, data);
      const md: Record<string, unknown> = { name, appProperties: { ds: 'export', dsId: id, dsType: meta.type } };
      if (!exportId) Object.assign(md, { parents: [folder], mimeType: EXPORT_MIME[meta.type] });
      let f;
      try { f = await drive.uploadBinary(exportId, md, bytes, EXPORT_MIME[meta.type]); }
      catch (e: any) {
        if (exportId && e?.status === 404) f = await drive.uploadBinary(undefined, { ...md, parents: [folder], mimeType: EXPORT_MIME[meta.type] }, bytes, EXPORT_MIME[meta.type]);
        else throw e;
      }
      exportId = f.id;
      const cur = (await cloudGet(id)) ?? rec;
      await cloudSet(id, { ...cur, exportId, exportHash: hash, exportName: name });
      exportByDoc.set(id, [{ id: f.id, name, version: String(f.version), appProperties: { ds: 'export', dsId: id } }]);
    } catch (e) {
      if (e instanceof AuthNeeded) throw e;
      console.warn('Drive copy not written', e);
    }
  };
  const syncedRec = (fileId: string, version: string, updated: number, name: string, state: unknown, prev?: CloudRec): CloudRec => ({
    fileId, version, base: updated, folder, hash: contentHash(name + '\n' + encodeState(state)),
    exportId: prev?.exportId, exportHash: prev?.exportHash, exportName: prev?.exportName,
  });
  const copyAsNew = async (name: string, type: Meta['type'], updated: number, state: unknown) => {
    const meta: Meta = { id: newId(), name: conflictName(t('conflictCopy'), name, new Date()), type, updated };
    await putDoc(meta, state);
    await upload(meta.id);
  };
  const download = async (id: string, fileId: string) => {
    const before = await readDocSnap(id);
    const [fm, text] = await Promise.all([drive.getMeta(fileId), drive.download(fileId)]);
    const d = decodeDoc(text);
    const rec = syncedRec(fileId, String(fm.version), d.updated, d.name, d.state, before.cloud);
    const applied = await putDocIfUnchanged(
      id,
      { updated: before.meta?.updated, data: before.data, checkData: true },
      { id, name: d.name, type: d.type, updated: d.updated },
      d.state,
      rec,
    );
    if (!applied) {
      // a local edit landed while the download was in flight: keep it and preserve Drive's version
      const local = await readDocSnap(id);
      if (local.meta && local.data !== undefined) await copyAsNew(d.name, d.type, d.updated, d.state);
      const prev = local.cloud ?? before.cloud;
      if (prev) await cloudSet(id, { ...prev, fileId, version: String(fm.version), pending: false, pendingVersion: undefined });
      if (local.meta) await upload(id, fileId);
    }
    return d;
  };
  const stubRec = (r: RemoteDoc, prev?: CloudRec): CloudRec => ({ fileId: r.fileId, version: prev?.version ?? '', base: r.updated, folder, pending: true, pendingVersion: r.version });

  for (const a of actions) {
    switch (a.kind) {
      case 'trash':
        try { await drive.trash(a.fileId); } catch (e: any) { if (e?.status !== 404) throw e; }
        for (const x of exportByDoc.get(a.id) || []) { try { await drive.trash(x.id); } catch { /* already gone */ } }
        break;
      case 'revive': {
        const d = decodeDoc(await drive.download(a.remote.fileId));
        const fm = await drive.getMeta(a.remote.fileId);
        await putDoc({ id: a.remote.id, name: d.name, type: d.type, updated: d.updated }, d.state);
        await cloudSet(a.remote.id, syncedRec(a.remote.fileId, String(fm.version), d.updated, d.name, d.state));
        changed = true;
        break;
      }
      case 'stub':
        await putDoc({ id: a.remote.id, name: a.remote.name, type: a.remote.type, updated: a.remote.updated });
        await cloudSet(a.remote.id, stubRec(a.remote));
        changed = true;
        break;
      case 'pull': {
        const planned = local.find(l => l.meta.id === a.id);
        const snap = await readDocSnap(a.id);
        if (!snap.meta) break;
        const edited = !!(planned && (snap.meta.updated !== planned.meta.updated || isDirty({ meta: snap.meta, cloud: snap.cloud ?? planned.cloud })));
        if (edited) {
          const d = decodeDoc(await drive.download(a.remote.fileId));
          await copyAsNew(d.name, d.type, d.updated, d.state);
          const prev = snap.cloud ?? clouds[a.id];
          if (prev) await cloudSet(a.id, { ...prev, pending: false, pendingVersion: undefined, version: a.remote.version });
          await upload(a.id, a.remote.fileId);
        } else {
          const stub = stubRec(a.remote, snap.cloud ?? clouds[a.id]);
          const applied = await putDocIfUnchanged(
            a.id,
            { updated: planned?.meta.updated, data: snap.data, checkData: true },
            { ...snap.meta, name: a.remote.name, updated: a.remote.updated },
            undefined,
            stub,
          );
          if (!applied) {
            const d = decodeDoc(await drive.download(a.remote.fileId));
            await copyAsNew(d.name, d.type, d.updated, d.state);
            const now = await readDocSnap(a.id);
            const prev = now.cloud ?? snap.cloud ?? clouds[a.id];
            if (prev) await cloudSet(a.id, { ...prev, pending: false, pendingVersion: undefined, version: a.remote.version });
            await upload(a.id, a.remote.fileId);
          }
        }
        changed = true;
        break;
      }
      case 'upload': await upload(a.id, a.fileId); break;
      case 'link': await cloudSet(a.id, { fileId: a.remote.fileId, version: a.remote.version, base: a.remote.updated, folder }); break;
      case 'dropLocal': await removeLocal(a.id); changed = true; break;
      case 'conflict': {
        const meta = await getMeta(a.id);
        const data = await getData(a.id);
        if (!meta) break;
        const rec = clouds[a.id];
        if (data === undefined || (rec?.hash && rec.hash === contentHash(meta.name + '\n' + encodeState(data)))) {
          // only the other device really changed it (ours was saved without changes): just take theirs
          await download(a.id, a.remote.fileId);
        } else if (a.winner === 'local') {
          // Drive's version is older: keep it as a separate "(konflikt …)" document, then send ours
          const d = decodeDoc(await drive.download(a.remote.fileId));
          await copyAsNew(d.name, d.type, d.updated, d.state);
          await upload(a.id, a.remote.fileId);
        } else {
          // the other device saved later: keep our version as "(konflikt …)", then take theirs
          if (data !== undefined) await copyAsNew(meta.name, meta.type, meta.updated, data);
          await download(a.id, a.remote.fileId);
        }
        changed = true;
        break;
      }
    }
  }
  // openable copies for documents that are in sync but have no (or an outdated) copy yet, e.g. synced before v1.7.1
  for (const [id, rec] of Object.entries(await cloudAll())) {
    if (rec.folder !== folder || rec.pending || tombs.some(x => x.id === id)) continue;
    const m = await getMeta(id);
    const data = m && (await getData(id));
    if (!m || data === undefined) continue;
    await syncExport(id, contentHash(m.name + '\n' + encodeState(data)));
  }
  if (tombs.length) {
    const now = (await kvGet<Tomb[]>('cloudTombs')) ?? [];
    await kvSet('cloudTombs', now.filter(x => !tombs.some(y => y.id === x.id)));
  }
  return changed;
}

/**
 * Before a document opens: fetch the latest version from Drive if another device changed it.
 * 'ok' = up to date, 'old' = offline, opening the older copy on this device, 'missing' = only on Drive and offline.
 */
export async function ensureLocal(id: string): Promise<'ok' | 'old' | 'missing'> {
  const c = await cloudGet(id);
  if (!c?.pending) return 'ok';
  if (enabled && navigator.onLine) {
    try {
      const before = await readDocSnap(id);
      const edited = !!(before.meta && before.data !== undefined && before.meta.updated > c.base);
      const drive = new Drive(token);
      const [fm, text] = await Promise.all([drive.getMeta(c.fileId), drive.download(c.fileId)]);
      const d = decodeDoc(text);
      if (edited) {
        const meta: Meta = { id: newId(), name: conflictName(t('conflictCopy'), d.name, new Date()), type: d.type, updated: d.updated };
        await putDoc(meta, d.state);
        await cloudSet(id, { ...c, version: String(fm.version), pending: false, pendingVersion: undefined });
        return 'ok';
      }
      const rec: CloudRec = { fileId: c.fileId, version: String(fm.version), base: d.updated, folder: c.folder, hash: contentHash(d.name + '\n' + encodeState(d.state)), exportId: c.exportId, exportHash: c.exportHash, exportName: c.exportName };
      const applied = await putDocIfUnchanged(
        id,
        { updated: before.meta?.updated, data: before.data, checkData: true },
        { id, name: d.name, type: d.type, updated: d.updated },
        d.state,
        rec,
      );
      if (!applied) {
        const meta: Meta = { id: newId(), name: conflictName(t('conflictCopy'), d.name, new Date()), type: d.type, updated: d.updated };
        await putDoc(meta, d.state);
        await cloudSet(id, { ...c, version: String(fm.version), pending: false, pendingVersion: undefined });
      }
      return 'ok';
    } catch (e) { if (e instanceof AuthNeeded) setStatus('auth'); console.error(e); }
  }
  return (await getData(id)) === undefined ? 'missing' : 'old';
}

export async function isCloudOnly(id: string): Promise<boolean> { const c = await cloudGet(id); return !!c?.pending; }
