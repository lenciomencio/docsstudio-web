export type DocType = 'pdf' | 'docx' | 'xlsx' | 'pptx';
export interface Meta { id: string; name: string; type: DocType; updated: number; size?: number }

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open('docsstudio', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('meta', { keyPath: 'id' });
      d.createObjectStore('data');
      d.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return db().then(d => new Promise<T>((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    let result: T;
    if (r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export async function listRecent(): Promise<Meta[]> {
  const all = await tx<Meta[]>('meta', 'readonly', s => s.getAll());
  return (all ?? []).sort((a, b) => b.updated - a.updated);
}
export const getMeta = (id: string) => tx<Meta | undefined>('meta', 'readonly', s => s.get(id));
export const getData = <T = any>(id: string) => tx<T | undefined>('data', 'readonly', s => s.get(id));
export async function saveDoc(meta: Meta, data: unknown): Promise<void> {
  meta.updated = Date.now();
  await putDocsAtomic([{ meta, data }]);
}
/** Writes a document without touching its timestamp (used by Google Drive sync). data undefined = metadata only. */
export async function putDoc(meta: Meta, data?: unknown): Promise<void> {
  if (data !== undefined) await putDocsAtomic([{ meta, data }]);
  else await tx('meta', 'readwrite', s => s.put(meta));
}
/** Writes several documents in ONE transaction: either all of them are stored or none. */
export async function putDocsAtomic(recs: { meta: Meta; data: unknown }[]): Promise<void> {
  const d = await db();
  await new Promise<void>((resolve, reject) => {
    const t = d.transaction(['data', 'meta'], 'readwrite');
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('aborted'));
    try {
      for (const r of recs) { t.objectStore('data').put(r.data, r.meta.id); t.objectStore('meta').put(r.meta); }
    } catch (e) { try { t.abort(); } catch { /* */ } reject(e); }
  });
}
export async function renameDoc(id: string, name: string) {
  const m = await getMeta(id);
  // a rename counts as a change, so Google Drive sync sends the new name to the other devices
  if (m) { m.name = name; m.updated = Date.now(); await tx('meta', 'readwrite', s => s.put(m)); }
}
/** Deletes a document. If it was synced to Google Drive, the Drive copy is moved to the Drive trash on the next sync. */
export async function deleteDoc(id: string) {
  const c = await cloudGet(id);
  if (c) {
    const tombs = (await kvGet<Tomb[]>('cloudTombs')) ?? [];
    tombs.push({ id, fileId: c.fileId, exportId: c.exportId, version: c.pendingVersion || c.version });
    await kvSet('cloudTombs', tombs);
  }
  await removeLocal(id);
}
/** Deletes only the local copy (also forgets its sync record). */
export async function removeLocal(id: string) {
  await tx('meta', 'readwrite', s => s.delete(id));
  await tx('data', 'readwrite', s => s.delete(id));
  await tx('kv', 'readwrite', s => s.delete('cloud:' + id));
}
export const kvGet = <T = any>(k: string) => tx<T | undefined>('kv', 'readonly', s => s.get(k));
export const kvSet = (k: string, v: unknown) => tx('kv', 'readwrite', s => s.put(v, k));

/** Google Drive sync record of one document. base = local "updated" at the last sync; pending = the local data is missing or older than Drive. */
export interface CloudRec { fileId: string; version: string; base: number; folder: string; pending?: boolean; pendingVersion?: string; hash?: string; exportId?: string; exportHash?: string; exportName?: string }
export interface Tomb { id: string; fileId: string; exportId?: string; version?: string }

/** Snapshot of one document used to detect edits that landed after sync planning. */
export interface DocSnap { meta?: Meta; data?: unknown; cloud?: CloudRec }

const isBinary = (v: unknown): v is ArrayBuffer | ArrayBufferView =>
  v instanceof ArrayBuffer || ArrayBuffer.isView(v);

const binaryBytes = (v: ArrayBuffer | ArrayBufferView): Uint8Array =>
  v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

/** Structural compare that never stringifies document state or binary payloads. */
export function sameStored(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a !== 'object') return a === b;
  if (isBinary(a) || isBinary(b)) {
    if (!isBinary(a) || !isBinary(b)) return false;
    const aa = binaryBytes(a), bb = binaryBytes(b);
    if (aa.byteLength !== bb.byteLength) return false;
    for (let i = 0; i < aa.byteLength; i++) if (aa[i] !== bb[i]) return false;
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameStored(a[i], b[i])) return false;
    return true;
  }
  const ak = Object.keys(a as object), bk = Object.keys(b as object);
  if (ak.length !== bk.length) return false;
  for (const k of ak) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!sameStored((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}

/** Reads metadata, content and the Drive sync record in one transaction. */
export async function readDocSnap(id: string): Promise<DocSnap> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(['meta', 'data', 'kv'], 'readonly');
    const metaR = t.objectStore('meta').get(id);
    const dataR = t.objectStore('data').get(id);
    const cloudR = t.objectStore('kv').get('cloud:' + id);
    t.oncomplete = () => resolve({ meta: metaR.result, data: dataR.result, cloud: cloudR.result });
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/**
 * Writes metadata, optional content and the Drive record only if the local document still matches
 * the snapshot taken before the download. Returns false when a local edit arrived in the meantime.
 */
export async function putDocIfUnchanged(
  id: string,
  expected: { updated?: number; data?: unknown; checkData?: boolean },
  meta: Meta,
  data: unknown | undefined,
  cloud: CloudRec,
): Promise<boolean> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(['meta', 'data', 'kv'], 'readwrite');
    const metaStore = t.objectStore('meta');
    const dataStore = t.objectStore('data');
    const kvStore = t.objectStore('kv');
    const metaR = metaStore.get(id);
    const dataR = dataStore.get(id);
    let applied = false;
    let pending = 2;
    const decide = () => {
      if (--pending) return;
      const cur = metaR.result as Meta | undefined;
      const curData = dataR.result;
      const updatedOk = expected.updated === undefined || cur?.updated === expected.updated;
      if (!updatedOk) return;
      const dataOk = !expected.checkData || sameStored(curData, expected.data);
      if (!dataOk) return;
      if (data !== undefined) dataStore.put(data, id);
      metaStore.put(meta);
      kvStore.put(cloud, 'cloud:' + id);
      applied = true;
    };
    metaR.onsuccess = decide;
    dataR.onsuccess = decide;
    t.oncomplete = () => resolve(applied);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('aborted'));
  });
}
export const cloudGet = (id: string) => kvGet<CloudRec>('cloud:' + id);
export const cloudSet = (id: string, c: CloudRec) => kvSet('cloud:' + id, c);
export async function cloudAll(): Promise<Record<string, CloudRec>> {
  const range = IDBKeyRange.bound('cloud:', 'cloud:\uffff');
  const [keys, vals] = await Promise.all([
    tx<IDBValidKey[]>('kv', 'readonly', s => s.getAllKeys(range)),
    tx<CloudRec[]>('kv', 'readonly', s => s.getAll(range)),
  ]);
  const out: Record<string, CloudRec> = {};
  (keys ?? []).forEach((k, i) => { out[String(k).slice(6)] = vals[i]; });
  return out;
}

export function requestPersistence() { try { navigator.storage?.persist?.(); } catch { /* */ } }
