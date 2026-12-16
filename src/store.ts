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
  await tx('data', 'readwrite', s => s.put(data, meta.id));
  await tx('meta', 'readwrite', s => s.put(meta));
}
export async function renameDoc(id: string, name: string) {
  const m = await getMeta(id);
  if (m) { m.name = name; await tx('meta', 'readwrite', s => s.put(m)); }
}
export async function deleteDoc(id: string) {
  await tx('meta', 'readwrite', s => s.delete(id));
  await tx('data', 'readwrite', s => s.delete(id));
}
export const kvGet = <T = any>(k: string) => tx<T | undefined>('kv', 'readonly', s => s.get(k));
export const kvSet = (k: string, v: unknown) => tx('kv', 'readwrite', s => s.put(v, k));

export function requestPersistence() { try { navigator.storage?.persist?.(); } catch { /* */ } }
