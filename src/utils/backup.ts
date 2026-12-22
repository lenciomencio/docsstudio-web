import { t7 } from '../i18n7';
// AES-GCM 256-bit Password-Encrypted Local Backup (.dsbackup) Export & Import.
import { h, modal, pickFile, toast } from '../ui';
import { download } from '../share';
import { bridge, bytesToBase64 } from '../android';
import { encryptJson, decryptJson, EncryptedBlob, isEncryptedBlob } from './crypto';
import { listRecent, getData, putDoc, Meta } from '../store';
import { loadDocTags, saveDocTags } from '../core/vault';
import { loadFormsProfile, saveFormsProfile } from '../core/forms';

interface BackupDocRecord {
  meta: Meta;
  data: unknown;
}

interface BackupPayload {
  format: 'docsstudio-backup-v1';
  createdAt: number;
  tags: Record<string, string[]>;
  profile: ReturnType<typeof loadFormsProfile>;
  docs: BackupDocRecord[];
}

function serializeData(val: unknown): unknown {
  if (val instanceof Uint8Array) {
    return { __u8: bytesToBase64(val) };
  }
  if (Array.isArray(val)) return val.map(serializeData);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = serializeData(v);
    }
    return out;
  }
  return val;
}

function deserializeData(val: unknown): unknown {
  if (Array.isArray(val)) return val.map(deserializeData);
  if (val && typeof val === 'object') {
    const o = val as Record<string, unknown>;
    if (typeof o.__u8 === 'string' && Object.keys(o).length === 1) {
      const bin = atob(o.__u8);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) out[k] = deserializeData(v);
    return out;
  }
  return val;
}

export async function createEncryptedBackup(password: string): Promise<string> {
  if (!password || password.length < 4) throw new Error('Šifra mora imati najmanje 4 znaka.');
  const metas = await listRecent();
  const docs: BackupDocRecord[] = [];
  for (const meta of metas) {
    const data = await getData(meta.id);
    docs.push({ meta, data: serializeData(data) });
  }
  const payload: BackupPayload = {
    format: 'docsstudio-backup-v1',
    createdAt: Date.now(),
    tags: loadDocTags() as unknown as Record<string, string[]>,
    profile: loadFormsProfile(),
    docs,
  };
  const encrypted = await encryptJson(payload, password);
  return JSON.stringify({ app: 'DocsStudio', backupVersion: 1, encrypted }, null, 2);
}

export async function restoreEncryptedBackup(jsonText: string, password: string): Promise<number> {
  const parsed = JSON.parse(jsonText);
  const blob: EncryptedBlob = parsed?.encrypted;
  if (!isEncryptedBlob(blob)) throw new Error('Fajl nije važeća DocsStudio .dsbackup kopija.');
  const payload = await decryptJson<BackupPayload>(blob, password);
  if (payload?.format !== 'docsstudio-backup-v1') throw new Error('Nepoznat format rezervne kopije.');
  if (payload.tags) saveDocTags(payload.tags as any);
  if (payload.profile) saveFormsProfile(payload.profile);
  let count = 0;
  for (const rec of payload.docs || []) {
    await putDoc(rec.meta, deserializeData(rec.data));
    count++;
  }
  return count;
}

export function openBackupModal(onRestored: () => void) {
  const passIn = h('input', { class: 'input', type: 'password', placeholder: 'Šifra za zaštitu (min. 4 znaka)', 'data-testid': 'backup-pass' }) as HTMLInputElement;
  const status = h('p', { class: 'muted', style: { margin: '0' } }, 'AES-256-GCM šifrovanje na uređaju. Bez šifre niko ne može otvoriti fajl.');

  const m = modal(t7('backupTitle'), h('div', { class: 'stack' },
    h('label', { class: 'field' }, h('span', {}, 'Lozinka za šifrovanje / dešifrovanje'), passIn),
    status,
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', 'data-testid': 'backup-export-btn', onclick: async () => {
        try {
          status.textContent = 'Šifrujem dokumente…';
          const content = await createEncryptedBackup(passIn.value);
          const filename = 'DocsStudio-backup-' + new Date().toISOString().slice(0, 10) + '.dsbackup';
          const bytes = new TextEncoder().encode(content);
          if (bridge) {
            bridge.saveFile(filename, 'application/octet-stream', bytesToBase64(bytes), 'share');
          } else {
            download(new Blob([bytes], { type: 'application/octet-stream' }), filename);
          }
          toast('💾 Šifrovana rezervna kopija kreirana ✓', 2800);
          m.close();
        } catch (e) {
          status.textContent = (e as Error).message;
          status.className = 'error';
        }
      } }, '⬇️ Izvezi .dsbackup'),
      h('button', { class: 'btn', 'data-testid': 'backup-import-btn', onclick: async () => {
        if (!passIn.value) { status.textContent = 'Unesi lozinku za dešifrovanje.'; status.className = 'error'; return; }
        const files = await pickFile('.dsbackup,application/json,application/octet-stream', false);
        if (!files[0]) return;
        try {
          status.textContent = 'Dešifrujem i vraćam podatke…';
          const text = await files[0].text();
          const n = await restoreEncryptedBackup(text, passIn.value);
          toast('Vraćeno ' + n + ' dokumenata ✓', 3000);
          m.close();
          onRestored();
        } catch (e) {
          status.textContent = (e as Error).message;
          status.className = 'error';
        }
      } }, '⬆️ Uvezi .dsbackup'),
    ),
  ));
}
