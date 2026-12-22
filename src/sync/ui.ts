// Sync status chip (☁️ / ⏳ / ⚠️) and the Google Drive settings dialog.
import { h, modal, toast } from '../ui';
import { t, locale } from '../i18n';
import { kvGet } from '../store';
import { syncConfigured, GOOGLE_SYNC } from './config';
import { getStatus, onStatus, setEnabled, syncNow, syncEnabled, Status, clearScopeLost } from './index';
import { signIn, signOut, preloadGis, NotAllowedError, NoDriveScopeError, consumeRedirect, getToken } from './auth';
import { Drive, DriveFile, importDriveFile, workspaceExportInfo } from './drive';

const ICON: Record<Status, string> = { hidden: '', off: '☁︎', ok: '☁️', busy: '⏳', offline: '⏳', error: '⚠️', auth: '⚠️', scope: '⚠️' };
function statusText(): string {
  const s = getStatus();
  switch (s.status) {
    case 'ok': return t('syncStatusOk');
    case 'busy': return t('syncStatusBusy');
    case 'offline': return t('syncStatusOffline', { n: s.pending });
    case 'error': return t('syncStatusError', { msg: s.detail });
    case 'auth': return t('syncStatusAuth');
    case 'scope': return t('syncNoDriveScope');
    default: return t('syncOff');
  }
}

/** Small status button for the home header and editor top bars; null when sync is not configured. */
export function syncChip(): HTMLElement | null {
  if (!syncConfigured()) return null;
  const b = h('button', { class: 'icon-btn sync-chip', 'data-testid': 'sync-chip' }) as HTMLButtonElement;
  const paint = () => {
    const s = getStatus().status;
    b.textContent = ICON[s] || '☁︎';
    b.dataset.status = s;
    b.title = statusText();
    b.setAttribute('aria-label', t('syncTitle') + ': ' + statusText());
    b.classList.toggle('sync-off', s === 'off' || s === 'hidden');
  };
  paint();
  let seen = false;
  const off = onStatus(() => { if (b.isConnected) seen = true; else if (seen) { off(); return; } paint(); });
  b.onclick = () => { if (getStatus().status === 'auth' || getStatus().status === 'scope') signInFlow(); else openSyncSettings(); };
  return b;
}

/** Sign in, check the account, switch sync on. */
export async function signInFlow(): Promise<boolean> {
  try {
    const email = await signIn();
    clearScopeLost();
    await setEnabled(true);
    toast(t('syncSignedInAs', { email }), 3000);
    return true;
  } catch (e) {
    if (e instanceof NotAllowedError) showNotAllowed(e.email);
    else if (e instanceof NoDriveScopeError) showNoDriveScope();
    else if ((e as Error).message !== 'cancelled') toast(t('syncFailedSignIn', { msg: (e as Error).message }), 4000);
    return false;
  }
}
function showNoDriveScope() {
  modal(t('syncTitle'), h('div', { class: 'stack' },
    h('p', { class: 'sync-denied', 'data-testid': 'sync-no-drive', role: 'alert' }, t('syncNoDriveScope')),
    h('button', { class: 'btn primary', 'data-testid': 'sync-retry', onclick: (ev: Event) => { (ev.target as HTMLElement).closest('.backdrop')?.querySelector<HTMLButtonElement>('.modal-head .icon-btn')?.click(); signInFlow(); } }, t('syncSignIn'))));
}
function showNotAllowed(email: string) {
  modal(t('syncTitle'), h('p', { class: 'sync-denied', 'data-testid': 'sync-not-allowed', role: 'alert' }, t('syncNotAllowed', { email, allowed: GOOGLE_SYNC.ALLOWED_EMAIL })));
}

/** At start-up (web): finishes the iPhone redirect sign-in, if one is coming back. */
export async function finishRedirectSignIn() {
  try {
    const email = await consumeRedirect();
    if (email) { clearScopeLost(); await setEnabled(true); toast(t('syncSignedInAs', { email }), 3000); }
  } catch (e) {
    if (e instanceof NotAllowedError) showNotAllowed(e.email);
    else if (e instanceof NoDriveScopeError) showNoDriveScope();
    else toast(t('syncFailedSignIn', { msg: (e as Error).message }), 4000);
  }
}


/** Opens a modal to import Google Sheets/Docs/Slides or Office/PDF files accessible under drive.file. */
export async function openDriveImportModal() {
  const box = h('div', { class: 'stack' }, h('p', { class: 'muted' }, t('loading')));
  const m = modal('Google Drive', box);
  try {
    const drive = new Drive(() => getToken(true));
    const files = await drive.listImportable();
    if (!files.length) {
      box.replaceChildren(h('p', { class: 'muted' }, t('noFiles')));
      return;
    }
    const list = h('div', { class: 'recent-list' });
    for (const f of files) {
      const exp = workspaceExportInfo(f.mimeType);
      const badgeTxt = exp ? exp.ext.toUpperCase() : (f.name.split('.').pop() || 'FILE').toUpperCase().slice(0, 4);
      const badgeCol = badgeTxt === 'XLSX' || badgeTxt === 'XLS' ? '#1f9d55' : badgeTxt === 'DOCX' ? '#2f5bea' : badgeTxt === 'PPTX' ? '#e2733b' : '#e5484d';
      const row = h('button', {
        class: 'recent recent-open drive-import-row',
        'data-testid': 'drive-import-item',
        onclick: async () => {
          row.setAttribute('disabled', 'true');
          try {
            toast(t('opening'), 2000);
            const { bytes, filename } = await importDriveFile(drive, f);
            const { importFile } = await import('../main');
            m.close();
            await importFile(new File([bytes as BlobPart], filename));
          } catch (e) {
            row.removeAttribute('disabled');
            toast(t('cannotOpen', { msg: (e as Error).message }), 4000);
          }
        },
      },
        h('span', { class: 'badge', style: { background: badgeCol } }, badgeTxt),
        h('span', { class: 'recent-text' },
          h('strong', {}, f.name),
          h('small', { class: 'muted' }, exp ? exp.label : (f.mimeType || 'Google Drive')),
        ),
      );
      list.append(row);
    }
    box.replaceChildren(list);
  } catch (e) {
    box.replaceChildren(h('p', { class: 'error' }, (e as Error).message));
  }
}

export async function openSyncSettings() {
  preloadGis().catch(() => { /* offline: the button reports it */ });
  const body = h('div', { class: 'sync-settings stack' });
  const render = async () => {
    const tok = await kvGet<{ email: string; exp: number } | null>('gtoken');
    const signedIn = syncEnabled() || !!tok;
    const last = await kvGet<number>('syncLast');
    body.replaceChildren(h('div', { class: 'stack' },
      h('p', { class: 'muted' }, t('syncInfo')),
      signedIn ? h('p', { 'data-testid': 'sync-status' }, statusText()) : null,
      signedIn && last ? h('p', { class: 'muted' }, t('syncLast', { time: new Date(last).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) })) : null,
      ...(signedIn
        ? [
          tok?.email ? h('p', { 'data-testid': 'sync-account' }, t('syncSignedInAs', { email: tok.email })) : null,
          h('label', { class: 'sync-toggle' }, h('input', { type: 'checkbox', 'data-testid': 'sync-toggle', checked: syncEnabled(), onchange: async (e: Event) => { await setEnabled((e.target as HTMLInputElement).checked); render(); } }), ' ' + t('syncEnabled')),
          h('button', { class: 'btn', 'data-testid': 'sync-now', onclick: async () => { if (['auth', 'scope'].includes(getStatus().status)) await signInFlow(); else await syncNow(); render(); } }, '🔄 ' + t('syncNow')),
          h('button', { class: 'btn', 'data-testid': 'drive-import-btn', onclick: async () => { m.close(); await openDriveImportModal(); } }, '📥 Google Drive (Sheets / Docs / Slides)'),
          h('button', { class: 'btn', 'data-testid': 'sync-signout', onclick: async () => { await setEnabled(false); await signOut(); m.close(); toast(t('syncSignedOut')); } }, t('syncSignOut')),
        ]
        : [
          h('p', { class: 'muted' }, t('syncOnly', { email: GOOGLE_SYNC.ALLOWED_EMAIL })),
          h('button', { class: 'btn primary', 'data-testid': 'sync-signin', onclick: async () => { if (await signInFlow()) m.close(); } }, t('syncSignIn')),
        ]),
    ));
  };
  const off = onStatus(() => { render(); });
  const m = modal(t('syncTitle'), body, { onClose: () => off() });
  await render();
}
