import { h, modal, toast, fmtSize } from './ui';
import { t } from './i18n';
import { bridge, bytesToBase64 } from './android';

export const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv',
  zip: 'application/zip',
  png: 'image/png',
  jpg: 'image/jpeg',
};

export function safeName(name: string, ext: string) {
  const base = (name || t('defFile')).replace(/[\\/:*?"<>|]+/g, '_').replace(/\.(pdf|docx|xlsx|pptx|csv|zip|png|jpg)$/i, '').trim() || t('defFile');
  return base + '.' + ext;
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename, style: { display: 'none' } });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 60_000);
}

export const canShareFiles = () => {
  try { return !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.txt', { type: 'text/plain' })] }); } catch { return false; }
};

/** Generate a file, then offer Share / Save buttons (share must run inside a fresh tap on iOS). */
export async function exportFile(name: string, ext: string, gen: () => Promise<Uint8Array | string | Blob>) {
  const status = h('p', { class: 'muted' }, t('preparing'));
  const actions = h('div', { class: 'row end wrap' });
  const m = modal(t('exportTitle', { ext }), h('div', { class: 'stack' }, status, actions));
  try {
    const out = await gen();
    const blob = out instanceof Blob ? out : new Blob([out as BlobPart], { type: MIME[ext] ?? 'application/octet-stream' });
    const filename = safeName(name, ext);
    const file = new File([blob], filename, { type: MIME[ext] ?? blob.type });
    status.textContent = filename + ' · ' + fmtSize(blob.size);
    status.className = '';
    if (bridge) {
      const b64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      const mime = MIME[ext] ?? 'application/octet-stream';
      actions.appendChild(h('button', { class: 'btn primary', 'data-testid': 'android-share', onclick: () => { bridge!.saveFile(filename, mime, b64, 'share'); m.close(); } }, t('share')));
      actions.appendChild(h('button', { class: 'btn', 'data-testid': 'download', onclick: () => { bridge!.saveFile(filename, mime, b64, 'downloads'); m.close(); } }, t('saveDownloads')));
      return;
    }
    if (canShareFiles() && navigator.canShare({ files: [file] })) {
      actions.appendChild(h('button', { class: 'btn primary', onclick: async () => {
        try { await navigator.share({ files: [file], title: filename }); m.close(); }
        catch (e) { if ((e as Error).name !== 'AbortError') { toast(t('shareFailed')); download(blob, filename); } }
      } }, t('share')));
    }
    actions.appendChild(h('button', { class: 'btn' + (actions.childElementCount ? '' : ' primary'), 'data-testid': 'download', onclick: () => { download(blob, filename); toast(t('savedAs', { name: filename })); m.close(); } }, '⬇️ ' + t('save')));
  } catch (e) {
    console.error(e);
    status.textContent = t('exportError', { msg: (e as Error).message });
    status.className = 'error';
  }
}
