// Minimal Google Drive v3 REST client (fetch + CORS, no Google library). Scope: drive.file, so the app
// only ever sees the folder and files it created itself, never the rest of the user's Drive.
import { FOLDER_NAME } from './config';

export const DRIVE_API = 'https://www.googleapis.com/drive/v3';
export const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FIELDS = 'id,name,version,modifiedTime,appProperties';
const MULTIPART_MAX = 4_000_000; // Drive accepts multipart up to 5 MB; bigger documents use a resumable upload

export class HttpError extends Error { constructor(public status: number, public body: string) { super('HTTP ' + status + (body ? ': ' + body.slice(0, 200) : '')); } }
export class AuthNeeded extends Error { constructor() { super('auth'); } }

export interface DriveFile { id: string; name: string; version: string; modifiedTime?: string; appProperties?: Record<string, string> }

export class Drive {
  constructor(private token: () => Promise<string | null>) {}

  private async req(url: string, init: RequestInit = {}): Promise<Response> {
    const tok = await this.token();
    if (!tok) throw new AuthNeeded();
    const r = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> || {}), Authorization: 'Bearer ' + tok } });
    if (r.status === 401) throw new AuthNeeded();
    if (!r.ok) throw new HttpError(r.status, await r.text().catch(() => ''));
    return r;
  }
  private async json<T>(url: string, init?: RequestInit): Promise<T> { return (await this.req(url, init)).json(); }

  /** The "DocsStudio" folder in My Drive (oldest one wins if two devices created it at the same time). */
  async ensureFolder(known?: string): Promise<string> {
    if (known) {
      try {
        const f = await this.json<{ id: string; trashed?: boolean }>(DRIVE_API + '/files/' + encodeURIComponent(known) + '?fields=id,trashed');
        if (!f.trashed) return f.id;
      } catch (e) { if (e instanceof AuthNeeded || !(e instanceof HttpError) || e.status !== 404) throw e; }
    }
    const q = "mimeType='application/vnd.google-apps.folder' and name='" + FOLDER_NAME + "' and trashed=false";
    const found = await this.json<{ files: { id: string }[] }>(DRIVE_API + '/files?' + new URLSearchParams({ q, fields: 'files(id)', orderBy: 'createdTime', pageSize: '10', spaces: 'drive' }));
    if (found.files?.length) return found.files[0].id;
    const made = await this.json<{ id: string }>(DRIVE_API + '/files?fields=id', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder', appProperties: { ds: 'folder' } }),
    });
    return made.id;
  }

  /** All DocsStudio documents in the folder (the sync index lives in each file's appProperties). */
  list(folder: string): Promise<DriveFile[]> {
    return this.listWhere("'" + folder + "' in parents and trashed=false and appProperties has { key='ds' and value='1' }");
  }
  /** Openable copies (ds='export') in the folder. */
  listExports(folder: string): Promise<DriveFile[]> {
    return this.listWhere("'" + folder + "' in parents and trashed=false and appProperties has { key='ds' and value='export' }");
  }
  private async listWhere(q: string): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let pageToken = '';
    do {
      const p = new URLSearchParams({ q, fields: 'nextPageToken,files(' + FIELDS + ')', pageSize: '1000', spaces: 'drive' });
      if (pageToken) p.set('pageToken', pageToken);
      const r = await this.json<{ files: DriveFile[]; nextPageToken?: string }>(DRIVE_API + '/files?' + p);
      out.push(...(r.files || []));
      pageToken = r.nextPageToken || '';
    } while (pageToken);
    return out;
  }

  async getMeta(id: string): Promise<DriveFile> { return this.json(DRIVE_API + '/files/' + encodeURIComponent(id) + '?fields=' + FIELDS); }
  async download(id: string): Promise<string> { return (await this.req(DRIVE_API + '/files/' + encodeURIComponent(id) + '?alt=media')).text(); }
  async trash(id: string): Promise<void> {
    await this.req(DRIVE_API + '/files/' + encodeURIComponent(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
  }

  /** Binary upload of an openable copy (PDF, Word, Excel, PowerPoint). */
  async uploadBinary(fileId: string | undefined, metadata: Record<string, unknown>, bytes: Uint8Array, mime: string): Promise<DriveFile> {
    const path = DRIVE_UPLOAD + '/files' + (fileId ? '/' + encodeURIComponent(fileId) : '');
    const method = fileId ? 'PATCH' : 'POST';
    const enc = new TextEncoder();
    if (bytes.length < MULTIPART_MAX) {
      const b = 'ds' + Math.random().toString(36).slice(2);
      const head = enc.encode('--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(metadata) + '\r\n--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n');
      const tail = enc.encode('\r\n--' + b + '--');
      const payload = new Uint8Array(head.length + bytes.length + tail.length);
      payload.set(head, 0); payload.set(bytes, head.length); payload.set(tail, head.length + bytes.length);
      return this.json(path + '?uploadType=multipart&fields=' + FIELDS, { method, headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: payload });
    }
    const start = await this.req(path + '?uploadType=resumable&fields=' + FIELDS, {
      method, headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mime }, body: JSON.stringify(metadata),
    });
    const loc = start.headers.get('Location') || start.headers.get('location');
    if (!loc) throw new HttpError(0, 'no upload location');
    return this.json(loc, { method: 'PUT', headers: { 'Content-Type': mime }, body: bytes as BodyInit });
  }
  /** Renames a file without touching its content. */
  async rename(id: string, name: string): Promise<DriveFile> {
    return this.json(DRIVE_API + '/files/' + encodeURIComponent(id) + '?fields=' + FIELDS, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
  }

  /** Creates (fileId undefined) or replaces a file's content and metadata. */
  async upload(fileId: string | undefined, metadata: Record<string, unknown>, body: string): Promise<DriveFile> {
    const path = DRIVE_UPLOAD + '/files' + (fileId ? '/' + encodeURIComponent(fileId) : '');
    const method = fileId ? 'PATCH' : 'POST';
    if (body.length < MULTIPART_MAX) {
      const b = 'ds' + Math.random().toString(36).slice(2);
      const payload = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(metadata)
        + '\r\n--' + b + '\r\nContent-Type: application/json\r\n\r\n' + body + '\r\n--' + b + '--';
      return this.json(path + '?uploadType=multipart&fields=' + FIELDS, { method, headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: payload });
    }
    const start = await this.req(path + '?uploadType=resumable&fields=' + FIELDS, {
      method, headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/json' }, body: JSON.stringify(metadata),
    });
    const loc = start.headers.get('Location') || start.headers.get('location');
    if (!loc) throw new HttpError(0, 'no upload location');
    return this.json(loc, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
  }
}
