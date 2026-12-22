// Local Version History (last 5 snapshots per doc, ds_versions_v1) & 30-Day Trash Bin (ds_trash_v1).
import { h, modal, toast, confirmBox } from '../ui';
import type { Meta } from '../store';

export interface DocVersion {
  versionId: string;
  docId: string;
  savedAt: number;
  name: string;
  data: unknown;
}

export interface TrashItem {
  id: string;
  meta: Meta;
  data: unknown;
  deletedAt: number;
}

const VERSIONS_DB = 'ds_versions_v1';
const TRASH_DB = 'ds_trash_v1';
const MAX_VERSIONS = 5;
const TRASH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const memVersions = new Map<string, DocVersion[]>();
const memTrash = new Map<string, TrashItem>();

function openSimpleDb(name: string, store: string, keyPath: string): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

let vDbP: Promise<IDBDatabase | null> | null = null;
let tDbP: Promise<IDBDatabase | null> | null = null;
const getVDb = () => (vDbP ??= openSimpleDb(VERSIONS_DB, 'versions', 'docId'));
const getTDb = () => (tDbP ??= openSimpleDb(TRASH_DB, 'trash', 'id'));

/** Saves a timestamped snapshot of a document (keeps last 5 versions per doc). */
export async function recordVersion(meta: Meta, data: unknown): Promise<void> {
  if (!meta.id || meta.id.startsWith('stream-')) return;
  const list = await listVersions(meta.id);
  const now = Date.now();
  const snap = typeof structuredClone === 'function' ? structuredClone(data) : data;
  // Avoid spamming duplicate snapshots within 10 seconds
  if (list.length && now - list[0].savedAt < 10_000) {
    list[0] = { versionId: list[0].versionId, docId: meta.id, savedAt: now, name: meta.name, data: snap };
  } else {
    list.unshift({ versionId: 'v-' + now + '-' + Math.random().toString(36).slice(2, 6), docId: meta.id, savedAt: now, name: meta.name, data: snap });
  }
  const trimmed = list.slice(0, MAX_VERSIONS);
  memVersions.set(meta.id, trimmed);
  const db = await getVDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction('versions', 'readwrite');
      tx.objectStore('versions').put({ docId: meta.id, items: trimmed });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

export async function listVersions(docId: string): Promise<DocVersion[]> {
  const db = await getVDb();
  if (!db) return [...(memVersions.get(docId) || [])];
  return new Promise(resolve => {
    try {
      const tx = db.transaction('versions', 'readonly');
      const req = tx.objectStore('versions').get(docId);
      req.onsuccess = () => resolve(((req.result as { items?: DocVersion[] } | undefined)?.items) || []);
      req.onerror = () => resolve([...(memVersions.get(docId) || [])]);
    } catch { resolve([...(memVersions.get(docId) || [])]); }
  });
}

/** Moves a deleted document into the 30-day Trash Bin. */
export async function moveToTrash(meta: Meta, data: unknown): Promise<void> {
  const item: TrashItem = { id: meta.id, meta: { ...meta }, data, deletedAt: Date.now() };
  memTrash.set(item.id, item);
  const db = await getTDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction('trash', 'readwrite');
      tx.objectStore('trash').put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

export async function listTrash(now = Date.now()): Promise<TrashItem[]> {
  const db = await getTDb();
  let all: TrashItem[];
  if (!db) {
    all = Array.from(memTrash.values());
  } else {
    all = await new Promise(resolve => {
      try {
        const tx = db.transaction('trash', 'readonly');
        const req = tx.objectStore('trash').getAll();
        req.onsuccess = () => resolve((req.result as TrashItem[]) || []);
        req.onerror = () => resolve(Array.from(memTrash.values()));
      } catch { resolve(Array.from(memTrash.values())); }
    });
  }
  const active: TrashItem[] = [];
  for (const it of all) {
    if (now - it.deletedAt > TRASH_TTL_MS) {
      await deleteFromTrashPermanently(it.id);
    } else {
      active.push(it);
    }
  }
  return active.sort((a, b) => b.deletedAt - a.deletedAt);
}

export async function deleteFromTrashPermanently(id: string): Promise<void> {
  memTrash.delete(id);
  const db = await getTDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction('trash', 'readwrite');
      tx.objectStore('trash').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

export async function emptyTrash(): Promise<void> {
  memTrash.clear();
  const db = await getTDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction('trash', 'readwrite');
      tx.objectStore('trash').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

/** Opens the Version History modal for the current document. */
export async function openVersionHistoryModal(docId: string, onRestore: (version: DocVersion) => Promise<void>) {
  const list = await listVersions(docId);
  const body = h('div', { class: 'stack' });
  const m = modal('🕒 Historija verzija (posljednjih 5)', body);
  if (!list.length) {
    body.appendChild(h('p', { class: 'muted' }, 'Još nema sačuvanih prethodnih verzija ovog dokumenta. Svakim čuvanjem automatski se bilježi snimak.'));
    return;
  }
  for (const v of list) {
    const dt = new Date(v.savedAt).toLocaleString('sr-Latn');
    body.appendChild(h('div', { class: 'einvoice-row' },
      h('div', {}, h('strong', {}, dt), h('div', { class: 'muted', style: { fontSize: '12px' } }, v.name)),
      h('button', { class: 'btn primary', onclick: async () => {
        if (!(await confirmBox('Vrati verziju?', 'Trenutno stanje biće zamijenjeno verzijom od ' + dt + '.'))) return;
        await onRestore(v);
        toast('Verzija vraćena ✓', 2400);
        m.close();
      } }, 'Vrati verziju'),
    ));
  }
}

/** Opens the 30-Day Trash Bin modal. */
export async function openTrashModal(onRestore: (item: TrashItem) => Promise<void>, onChanged: () => void) {
  const body = h('div', { class: 'stack' });
  const m = modal('🗑️ Kanta za smeće (30 dana)', body, { wide: true });

  async function render() {
    const items = await listTrash();
    if (!items.length) {
      body.replaceChildren(h('p', { class: 'muted' }, 'Kanta za smeće je prazna. Obrisani dokumenti se čuvaju 30 dana prije trajnog brisanja.'));
      return;
    }
    const rows = items.map(it => {
      const daysLeft = Math.max(1, Math.ceil((TRASH_TTL_MS - (Date.now() - it.deletedAt)) / 86400_000));
      return h('div', { class: 'einvoice-row', 'data-testid': 'trash-item' },
        h('div', {},
          h('strong', {}, it.meta.name),
          h('div', { class: 'muted', style: { fontSize: '12px' } }, it.meta.type.toUpperCase() + ' · još ' + daysLeft + ' d.'),
        ),
        h('div', { class: 'row', style: { gap: '6px' } },
          h('button', { class: 'btn primary', onclick: async () => {
            await onRestore(it);
            await deleteFromTrashPermanently(it.id);
            toast('Dokument vraćen ✓', 2200);
            onChanged();
            await render();
          } }, '↩️ Vrati'),
          h('button', { class: 'btn danger', onclick: async () => {
            if (!(await confirmBox('Trajno obriši?', 'Dokument "' + it.meta.name + '" biće trajno obrisan.'))) return;
            await deleteFromTrashPermanently(it.id);
            await render();
          } }, '✕'),
        ),
      );
    });
    body.replaceChildren(
      h('p', { class: 'muted', style: { margin: '0', fontSize: '12px' } }, 'Stavke u kanti brišu se automatski nakon 30 dana.'),
      ...rows,
      h('div', { class: 'row end' },
        h('button', { class: 'btn danger', onclick: async () => {
          if (!(await confirmBox('Isprazni kantu?', 'Svi dokumenti u kanti biće trajno obrisani.'))) return;
          await emptyTrash();
          toast('Kanta ispražnjena.');
          await render();
        } }, 'Isprazni kantu'),
      ),
    );
  }
  await render();
}
