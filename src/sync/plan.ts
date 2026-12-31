// Pure sync decisions: compares the local library with the DocsStudio folder on Google Drive.
import type { Meta, CloudRec, Tomb, DocType } from '../store';
import type { DriveFile } from './drive';
import { nameFromDrive } from './codec';

export interface LocalDoc { meta: Meta; cloud?: CloudRec }
export interface RemoteDoc { fileId: string; version: string; id: string; type: DocType; name: string; updated: number; device?: string }

export type Action =
  | { kind: 'trash'; id: string; fileId: string }
  /** deleted here, but Drive changed afterwards: keep the Drive file and restore it locally */
  | { kind: 'revive'; id: string; remote: RemoteDoc }
  /** remote document not on this device yet: show it in recents, download when opened */
  | { kind: 'stub'; remote: RemoteDoc }
  /** send local changes; fileId undefined = new file */
  | { kind: 'upload'; id: string; fileId?: string }
  /** newer version on Drive: update recents, download when opened */
  | { kind: 'pull'; id: string; remote: RemoteDoc }
  /** both sides changed since the last sync: newest wins, the other is kept as "name (konflikt …)" */
  | { kind: 'conflict'; id: string; remote: RemoteDoc; winner: 'local' | 'remote' }
  /** same content already on Drive (e.g. upload answer lost): just remember the link */
  | { kind: 'link'; id: string; remote: RemoteDoc }
  /** deleted on another device and unchanged here */
  | { kind: 'dropLocal'; id: string };

const TYPES = new Set(['pdf', 'docx', 'xlsx', 'pptx']);
export function toRemote(f: DriveFile): RemoteDoc | null {
  const p = f.appProperties || {};
  if (p.ds !== '1' || !p.dsId || !TYPES.has(p.dsType)) return null;
  return { fileId: f.id, version: String(f.version ?? ''), id: p.dsId, type: p.dsType as DocType, name: nameFromDrive(f.name), updated: Number(p.dsUpdated) || Date.parse(f.modifiedTime || '') || 0, device: p.dsDev };
}

export const isDirty = (l: LocalDoc) => !l.cloud || l.meta.updated > l.cloud.base;

export function plan(local: LocalDoc[], files: DriveFile[], tombs: Tomb[], folder: string): Action[] {
  const actions: Action[] = [];
  const remote = new Map<string, RemoteDoc>();
  for (const f of files) {
    const r = toRemote(f);
    if (!r) continue;
    const prev = remote.get(r.id);
    if (!prev || r.updated > prev.updated) remote.set(r.id, r); // duplicates (lost upload answer): newest wins
  }
  const tombIds = new Set(tombs.map(t => t.id));
  for (const t of tombs) {
    const r = remote.get(t.id);
    if (!r) continue;
    if (t.version && r.version !== t.version) actions.push({ kind: 'revive', id: t.id, remote: r });
    else actions.push({ kind: 'trash', id: t.id, fileId: r.fileId });
  }
  const byId = new Map(local.map(l => [l.meta.id, l]));
  for (const r of remote.values()) {
    if (tombIds.has(r.id)) continue;
    const l = byId.get(r.id);
    if (!l) { actions.push({ kind: 'stub', remote: r }); continue; }
    if (!l.cloud || l.cloud.fileId !== r.fileId) {
      if (l.meta.updated === r.updated) actions.push({ kind: 'link', id: r.id, remote: r });
      else actions.push({ kind: 'conflict', id: r.id, remote: r, winner: l.meta.updated >= r.updated ? 'local' : 'remote' });
      continue;
    }
    const remoteChanged = l.cloud.version !== r.version;
    const dirty = isDirty(l);
    if (!remoteChanged && dirty) actions.push({ kind: 'upload', id: r.id, fileId: r.fileId });
    else if (remoteChanged && !dirty) { if (!l.cloud.pending || l.cloud.pendingVersion !== r.version) actions.push({ kind: 'pull', id: r.id, remote: r }); }
    else if (remoteChanged && dirty) actions.push({ kind: 'conflict', id: r.id, remote: r, winner: l.meta.updated >= r.updated ? 'local' : 'remote' });
  }
  for (const l of local) {
    if (remote.has(l.meta.id) || tombIds.has(l.meta.id)) continue;
    if (!l.cloud || l.cloud.folder !== folder) actions.push({ kind: 'upload', id: l.meta.id });
    else if (isDirty(l) && !l.cloud.pending) actions.push({ kind: 'upload', id: l.meta.id }); // deleted elsewhere but edited here: keep it
    else actions.push({ kind: 'dropLocal', id: l.meta.id });
  }
  return actions;
}
