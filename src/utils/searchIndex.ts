// Offline Full-Text Search Index across all DocsStudio documents (including OCR text).
// Backed by IndexedDB ('ds_search_index_v1') with clean in-memory fallback for Node/test environments.
import { foldText } from '../core/fold';

export interface SearchIndexEntry {
  id: string;
  title: string;
  type: string;
  tags: string[];
  text: string;
  pages?: Record<number, string>;
  updated: number;
}

export interface SearchHit {
  id: string;
  title: string;
  type: string;
  tags: string[];
  snippet: string;
  page?: number;
  score: number;
}

const DB_NAME = 'ds_search_index_v1';
const STORE_NAME = 'docs';
const memStore = new Map<string, SearchIndexEntry>();

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openIndexDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise(resolve => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

export async function indexDocument(input: {
  id: string;
  title: string;
  type: string;
  tags?: string[];
  text: string;
  pages?: Record<number, string>;
}): Promise<void> {
  if (!input.id || input.id.startsWith('stream-')) return;
  const entry: SearchIndexEntry = {
    id: input.id,
    title: input.title || '',
    type: input.type || 'pdf',
    tags: input.tags || [],
    text: (input.text || '').slice(0, 120_000),
    pages: input.pages,
    updated: Date.now(),
  };
  memStore.set(entry.id, entry);
  const db = await openIndexDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

export async function removeFromSearchIndex(id: string): Promise<void> {
  memStore.delete(id);
  const db = await openIndexDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

export async function clearSearchIndex(): Promise<void> {
  memStore.clear();
  const db = await openIndexDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch { resolve(); }
  });
}

async function listAllEntries(): Promise<SearchIndexEntry[]> {
  const db = await openIndexDb();
  if (!db) return Array.from(memStore.values());
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as SearchIndexEntry[]) || []);
      req.onerror = () => resolve(Array.from(memStore.values()));
    } catch {
      resolve(Array.from(memStore.values()));
    }
  });
}

function buildSnippet(source: string, foldedQuery: string): string {
  const folded = foldText(source);
  const idx = folded.indexOf(foldedQuery);
  if (idx < 0) return source.slice(0, 120).replace(/\s+/g, ' ').trim();
  const start = Math.max(0, idx - 45);
  const end = Math.min(source.length, idx + foldedQuery.length + 75);
  return (start > 0 ? '…' : '') + source.slice(start, end).replace(/\s+/g, ' ').trim() + (end < source.length ? '…' : '');
}

/** Searches all indexed documents (titles, tags, body text & OCR text) offline with diacritic folding. */
export async function searchDocuments(query: string, limit = 25): Promise<SearchHit[]> {
  const q = foldText((query || '').trim());
  if (!q) return [];
  const entries = await listAllEntries();
  const hits: SearchHit[] = [];

  for (const e of entries) {
    const fTitle = foldText(e.title);
    const fTags = foldText((e.tags || []).join(' '));
    const fText = foldText(e.text);
    let score = 0;
    if (fTitle.includes(q)) score += 10;
    if (fTags.includes(q)) score += 6;
    if (fText.includes(q)) score += 4;

    let matchedPage: number | undefined;
    let snippet = '';
    if (e.pages) {
      for (const [pStr, pText] of Object.entries(e.pages)) {
        if (foldText(pText).includes(q)) {
          matchedPage = Number(pStr);
          snippet = buildSnippet(pText, q);
          score += 3;
          break;
        }
      }
    }
    if (!snippet && score > 0) {
      snippet = fText.includes(q) ? buildSnippet(e.text, q) : (e.text.slice(0, 100).replace(/\s+/g, ' ').trim() || e.title);
    }

    if (score > 0) {
      hits.push({ id: e.id, title: e.title, type: e.type, tags: e.tags, snippet, page: matchedPage, score });
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Page texts kept in the index (includes recognised text of scans). */
export async function indexedPages(id: string): Promise<Record<number, string> | undefined> {
  const e = memStore.get(id) ?? (await listAllEntries()).find(x => x.id === id);
  return e?.pages && Object.keys(e.pages).length ? e.pages : undefined;
}
