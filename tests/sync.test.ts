import { describe, it, expect } from 'vitest';
import { encodeState, decodeState, encodeDoc, decodeDoc, driveName, nameFromDrive, conflictName } from '../src/sync/codec';
import { plan, toRemote, LocalDoc } from '../src/sync/plan';
import { isAllowedEmail, webClientId, GOOGLE_SYNC, SCOPES } from '../src/sync/config';
import type { DriveFile } from '../src/sync/drive';
import type { Meta } from '../src/store';

const meta = (id: string, updated: number, name = 'Doc ' + id): Meta => ({ id, name, type: 'docx', updated });
const file = (id: string, version: number, updated: number, fileId = 'f-' + id, name = 'Doc ' + id): DriveFile =>
  ({ id: fileId, name: name + '.docx.docsstudio.json', version: String(version), appProperties: { ds: '1', dsId: id, dsType: 'docx', dsUpdated: String(updated), dsDev: 'x' } });
const rec = (id: string, version: number, base: number, extra = {}) => ({ fileId: 'f-' + id, version: String(version), base, folder: 'F', ...extra });

describe('sync config: only one Google account', () => {
  it('allows only darioperic@gmail.com (case-insensitive), nobody else', () => {
    expect(GOOGLE_SYNC.ALLOWED_EMAIL).toBe('darioperic@gmail.com');
    expect(isAllowedEmail('darioperic@gmail.com')).toBe(true);
    expect(isAllowedEmail(' DarioPeric@Gmail.com ')).toBe(true);
    for (const e of ['someone@gmail.com', 'darioperic@gmail.com.evil.com', 'xdarioperic@gmail.com', '', null, undefined]) expect(isAllowedEmail(e as any)).toBe(false);
  });
  it('asks only for drive.file + openid + email', () => {
    expect(SCOPES.split(' ').sort()).toEqual(['email', 'https://www.googleapis.com/auth/drive.file', 'openid']);
  });
  it('uses the real web client ID (v1.7); a placeholder would hide sync', () => {
    expect(GOOGLE_SYNC.WEB_CLIENT_ID).toBe('924183146730-fhurmb16v229mtkeink0f2nuqvc1b8q8.apps.googleusercontent.com');
    expect(webClientId()).toBe(GOOGLE_SYNC.WEB_CLIENT_ID);
    (globalThis as any).window = { __DS_GOOGLE_CONFIG__: { WEB_CLIENT_ID: 'PASTE_WEB_CLIENT_ID_HERE.apps.googleusercontent.com' } };
    expect(webClientId()).toBe('');
    delete (globalThis as any).window;
  });
});

describe('sync codec', () => {
  it('round-trips editor state with PDF bytes', () => {
    const st = { srcs: [new Uint8Array([37, 80, 68, 70, 0, 255])], pages: [{ src: 0, index: 0 }], annots: { a: [1, 2] }, buf: new Uint8Array([9, 8]).buffer, s: 'Čćžšđ ✓' };
    const back = decodeState<any>(encodeState(st));
    expect(back.srcs[0]).toBeInstanceOf(Uint8Array);
    expect(Array.from(back.srcs[0])).toEqual([37, 80, 68, 70, 0, 255]);
    expect(Array.from(new Uint8Array(back.buf))).toEqual([9, 8]);
    expect(back.annots).toEqual({ a: [1, 2] });
    expect(back.s).toBe('Čćžšđ ✓');
  });
  it('wraps a document with its metadata', () => {
    const d = decodeDoc(encodeDoc(meta('a', 5, 'Ugovor "1"'), { html: '<p>x</p>' }, 'dev1'));
    expect(d).toMatchObject({ format: 'docsstudio', id: 'a', name: 'Ugovor "1"', type: 'docx', updated: 5, device: 'dev1', state: { html: '<p>x</p>' } });
    expect(() => decodeDoc('{"x":1}')).toThrow();
  });
  it('names Drive files and conflict copies', () => {
    expect(driveName({ name: 'a/b', type: 'pdf' })).toBe('a-b.pdf.docsstudio.json');
    expect(nameFromDrive('Plan.xlsx.docsstudio.json')).toBe('Plan');
    expect(conflictName('{name} (konflikt {date})', 'Ugovor', new Date(2026, 11, 17, 9, 5))).toBe('Ugovor (konflikt 2026-12-17 09:05)');
  });
});

describe('sync plan', () => {
  const L = (m: Meta, c?: any): LocalDoc => ({ meta: m, cloud: c });
  it('uploads new local documents and adds remote-only ones to recents', () => {
    const a = plan([L(meta('a', 10))], [file('b', 1, 20)], [], 'F');
    expect(a).toContainEqual({ kind: 'upload', id: 'a' });
    expect(a).toContainEqual(expect.objectContaining({ kind: 'stub', remote: expect.objectContaining({ id: 'b', name: 'Doc b', updated: 20 }) }));
  });
  it('does nothing when both sides are unchanged', () => {
    expect(plan([L(meta('a', 10), rec('a', 3, 10))], [file('a', 3, 10)], [], 'F')).toEqual([]);
  });
  it('sends local changes (offline edits too)', () => {
    expect(plan([L(meta('a', 50), rec('a', 3, 10))], [file('a', 3, 10)], [], 'F')).toEqual([{ kind: 'upload', id: 'a', fileId: 'f-a' }]);
  });
  it('marks documents changed on another device for download', () => {
    const a = plan([L(meta('a', 10), rec('a', 3, 10))], [file('a', 4, 30)], [], 'F');
    expect(a).toEqual([expect.objectContaining({ kind: 'pull', id: 'a' })]);
    // already marked for that version: no repeat
    expect(plan([L(meta('a', 30), rec('a', 3, 30, { pending: true, pendingVersion: '4' }))], [file('a', 4, 30)], [], 'F')).toEqual([]);
  });
  it('both changed: newest wins, the other becomes a conflict copy', () => {
    expect(plan([L(meta('a', 50), rec('a', 3, 10))], [file('a', 4, 40)], [], 'F')).toEqual([expect.objectContaining({ kind: 'conflict', id: 'a', winner: 'local' })]);
    expect(plan([L(meta('a', 50), rec('a', 3, 10))], [file('a', 4, 60)], [], 'F')).toEqual([expect.objectContaining({ kind: 'conflict', id: 'a', winner: 'remote' })]);
  });
  it('deleted here: moves the Drive copy to the Drive trash; deleted elsewhere: removes it here unless edited', () => {
    expect(plan([], [file('a', 3, 10)], [{ id: 'a', fileId: 'f-a' }], 'F')).toEqual([{ kind: 'trash', id: 'a', fileId: 'f-a' }]);
    expect(plan([L(meta('a', 10), rec('a', 3, 10))], [], [], 'F')).toEqual([{ kind: 'dropLocal', id: 'a' }]);
    expect(plan([L(meta('a', 99), rec('a', 3, 10))], [], [], 'F')).toEqual([{ kind: 'upload', id: 'a' }]);
  });
  it('never deletes local documents that belonged to another (recreated) folder', () => {
    expect(plan([L(meta('a', 10), { ...rec('a', 3, 10), folder: 'OLD' })], [], [], 'F')).toEqual([{ kind: 'upload', id: 'a' }]);
  });
  it('ignores files that are not DocsStudio documents and keeps the newest duplicate', () => {
    expect(toRemote({ id: 'x', name: 'x', version: '1', appProperties: {} })).toBeNull();
    const a = plan([], [file('a', 1, 10, 'f1'), file('a', 1, 20, 'f2')], [], 'F');
    expect(a).toEqual([expect.objectContaining({ kind: 'stub', remote: expect.objectContaining({ fileId: 'f2' }) })]);
  });
});

import { hasDriveScope } from '../src/sync/auth';
import { exportName, EXPORT_MIME } from '../src/sync/exportcopy';

describe('granted Drive scope check', () => {
  it('detects a token without drive.file', () => {
    expect(hasDriveScope('openid https://www.googleapis.com/auth/userinfo.email')).toBe(false);
    expect(hasDriveScope(['openid', 'email'])).toBe(false);
    expect(hasDriveScope('https://www.googleapis.com/auth/drive.file openid email')).toBe(true);
    expect(hasDriveScope(['openid', 'https://www.googleapis.com/auth/drive.file'])).toBe(true);
    expect(hasDriveScope(undefined)).toBeNull();
    expect(hasDriveScope('')).toBeNull();
  });
});

describe('openable Drive copies', () => {
  it('keeps the document name and adds the extension once', () => {
    expect(exportName({ name: 'AMK Zeugnis_compressed', type: 'pdf' })).toBe('AMK Zeugnis_compressed.pdf');
    expect(exportName({ name: 'AMK Zeugnis_compressed.pdf', type: 'pdf' })).toBe('AMK Zeugnis_compressed.pdf');
    expect(exportName({ name: 'Ugovor', type: 'docx' })).toBe('Ugovor.docx');
    expect(exportName({ name: 'a/b', type: 'xlsx' })).toBe('a-b.xlsx');
    expect(EXPORT_MIME.pdf).toBe('application/pdf');
  });
});
