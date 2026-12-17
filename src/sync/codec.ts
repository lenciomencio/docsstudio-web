// Serialises a DocsStudio document (any editor state, including PDF bytes) to JSON text for Google Drive.
import type { DocType, Meta } from '../store';
import { bytesToBase64, base64ToBytes } from '../android';

const U8 = '__ds_u8', AB = '__ds_ab';

export function encodeState(state: unknown): string {
  return JSON.stringify(state, function (this: any, key, value) {
    const raw = this && key !== '' ? this[key] : value;
    if (raw instanceof Uint8Array) return { [U8]: bytesToBase64(raw) };
    if (raw instanceof ArrayBuffer) return { [AB]: bytesToBase64(new Uint8Array(raw)) };
    if (ArrayBuffer.isView(raw)) return { [U8]: bytesToBase64(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)) };
    return value;
  });
}
export function decodeState<T = any>(text: string): T {
  return JSON.parse(text, (_k, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const keys = Object.keys(v);
      if (keys.length === 1 && keys[0] === U8 && typeof v[U8] === 'string') return base64ToBytes(v[U8]);
      if (keys.length === 1 && keys[0] === AB && typeof v[AB] === 'string') return base64ToBytes(v[AB]).buffer;
    }
    return v;
  });
}

export interface DocFile { format: 'docsstudio'; v: 1; id: string; name: string; type: DocType; updated: number; device: string; state: unknown }
/** FNV-1a: detects saves that did not change anything. */
export function contentHash(s: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822507); }
  return (h1 >>> 0).toString(36) + '.' + (h2 >>> 0).toString(36) + '.' + s.length.toString(36);
}
export function encodeDoc(meta: Meta, state: unknown, device: string, stateText = encodeState(state)): string {
  return '{"format":"docsstudio","v":1,"id":' + JSON.stringify(meta.id) + ',"name":' + JSON.stringify(meta.name) + ',"type":' + JSON.stringify(meta.type)
    + ',"updated":' + meta.updated + ',"device":' + JSON.stringify(device) + ',"state":' + stateText + '}';
}
export function decodeDoc(text: string): DocFile {
  const d = decodeState<DocFile>(text);
  if (!d || d.format !== 'docsstudio' || !d.id || !d.type) throw new Error('Not a DocsStudio document');
  return d;
}
/** Drive file name, e.g. "Ugovor.docx.docsstudio.json" */
export const driveName = (meta: Pick<Meta, 'name' | 'type'>) => (meta.name.replace(/[\\/]/g, '-').trim() || 'DocsStudio') + '.' + meta.type + '.docsstudio.json';
export const nameFromDrive = (fileName: string) => fileName.replace(/\.(pdf|docx|xlsx|pptx)\.docsstudio\.json$/, '');

/** "Ugovor (konflikt 2026-12-17 14:05)" using the language's pattern */
export function conflictName(pattern: string, name: string, when: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const date = when.getFullYear() + '-' + p(when.getMonth() + 1) + '-' + p(when.getDate()) + ' ' + p(when.getHours()) + ':' + p(when.getMinutes());
  return pattern.replace('{name}', name).replace('{date}', date);
}
