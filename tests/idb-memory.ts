/** Minimal in-memory IndexedDB for unit tests (Node has no indexedDB). */
type Row = unknown;

class Req<T = unknown> {
  result: T | undefined;
  error: unknown;
  onsuccess: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
}

function clone<T>(v: T): T {
  if (v instanceof Uint8Array) return v.slice() as T;
  if (v && typeof v === 'object') return JSON.parse(JSON.stringify(v, (_k, x) => x instanceof Uint8Array ? { __u8: Array.from(x) } : x), (_k, x) => x && x.__u8 ? new Uint8Array(x.__u8) : x);
  return v;
}

function inRange(key: string, range?: IDBKeyRange) {
  if (!range) return true;
  const lo = range.lower as string, hi = range.upper as string;
  if (lo != null && (range.lowerOpen ? key <= lo : key < lo)) return false;
  if (hi != null && (range.upperOpen ? key >= hi : key > hi)) return false;
  return true;
}

class MemStore {
  data = new Map<string, Row>();
  constructor(public name: string, public keyPath?: string) {}
  keyOf(value: unknown, key?: IDBValidKey) {
    if (this.keyPath) return String((value as any)[this.keyPath]);
    return String(key);
  }
}

class MemTx {
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  error: unknown = null;
  aborted = false;
  private left = 0;
  private scheduled = false;
  private snap = new Map<string, Map<string, Row>>();
  constructor(private db: MemDb, names: string[]) {
    for (const n of names) this.snap.set(n, new Map(this.db.stores.get(n)!.data));
    queueMicrotask(() => this.maybeDone());
  }
  objectStore(name: string) {
    const s = this.db.stores.get(name)!;
    const run = (fn: () => unknown) => {
      const r = new Req();
      this.left++;
      queueMicrotask(() => {
        if (this.aborted) { this.left--; this.maybeDone(); return; }
        try { r.result = fn(); r.onsuccess?.(); }
        catch (e) { this.error = e; this.aborted = true; this.restore(); this.onerror?.(); this.onabort?.(); }
        this.left--; this.maybeDone();
      });
      return r as unknown as IDBRequest;
    };
    return {
      get: (key: IDBValidKey) => run(() => clone(s.data.get(String(key)))),
      put: (value: unknown, key?: IDBValidKey) => run(() => { const k = s.keyOf(value, key); s.data.set(k, clone(value)); return k; }),
      delete: (key: IDBValidKey) => run(() => { s.data.delete(String(key)); }),
      getAll: (range?: IDBKeyRange) => run(() => [...s.data.entries()].filter(([k]) => inRange(k, range)).map(([, v]) => clone(v))),
      getAllKeys: (range?: IDBKeyRange) => run(() => [...s.data.keys()].filter(k => inRange(k, range))),
    };
  }
  abort() { this.aborted = true; this.restore(); this.onabort?.(); }
  private restore() { for (const [n, m] of this.snap) this.db.stores.get(n)!.data = new Map(m); }
  private maybeDone() {
    if (this.scheduled || this.aborted || this.left > 0) return;
    this.scheduled = true;
    queueMicrotask(() => { if (!this.aborted) this.oncomplete?.(); });
  }
}

class MemDb {
  stores = new Map<string, MemStore>();
  objectStoreNames = { contains: (n: string) => this.stores.has(n) };
  createObjectStore(name: string, opts?: { keyPath?: string }) {
    const s = new MemStore(name, opts?.keyPath);
    this.stores.set(name, s);
    return s;
  }
  transaction(names: string | string[], _mode?: IDBTransactionMode) {
    return new MemTx(this, Array.isArray(names) ? names : [names]) as unknown as IDBTransaction;
  }
}

const dbs = new Map<string, MemDb>();

export function installMemoryIndexedDB() {
  (globalThis as any).IDBKeyRange = {
    bound(lower: IDBValidKey, upper: IDBValidKey, lowerOpen = false, upperOpen = false) {
      return { lower, upper, lowerOpen, upperOpen };
    },
  };
  (globalThis as any).indexedDB = {
    open(name: string) {
      const req: any = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        let db = dbs.get(name);
        const created = !db;
        if (!db) { db = new MemDb(); dbs.set(name, db); }
        req.result = db;
        if (created) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

export function resetMemoryIndexedDB() {
  for (const db of dbs.values()) for (const s of db.stores.values()) s.data.clear();
}
