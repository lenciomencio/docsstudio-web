// Global Command Palette (Ctrl+K / Cmd+K + Home quick trigger) for instant navigation across all DocsStudio 7.0 modules & recent files.
import { h, modal } from '../ui';
import { listRecent } from '../store';
import { t7 } from '../i18n7';
import { printDocument } from '../android';
import { lockVaultSession, isVaultSessionUnlocked } from '../core/vault';

export interface CommandPaletteCallbacks {
  onNewDoc: (type: 'docx' | 'xlsx' | 'pptx') => void;
  onOpenDoc: (id: string) => void;
  onSmartInbox: () => void;
  onBehoerden: () => void;
  onWallet: () => void;
  onBills: () => void;
  onArbeitszeit: () => void;
  onConvert: () => void;
  onVault: () => void;
  onBackup: () => void;
  onTrash: () => void;
  onRefreshHome?: () => void;
  extra?: { id: string; label: string; keywords: string; run: () => void }[];
}

interface CmdItem {
  id: string;
  label: string;
  group: 'modules' | 'recent';
  keywords: string;
  run: () => void;
}

export async function openCommandPalette(cbs: CommandPaletteCallbacks) {
  const recent = await listRecent().catch(() => []);
  const items: CmdItem[] = [
    { id: 'cmd-inbox', label: t7('inboxTitle'), group: 'modules', keywords: 'inbox fristen deadlines rokovi', run: cbs.onSmartInbox },
    { id: 'cmd-behoerden', label: t7('behTitle'), group: 'modules', keywords: 'behoerden authority widerspruch einspruch', run: cbs.onBehoerden },
    { id: 'cmd-wallet', label: t7('walletTitle'), group: 'modules', keywords: 'wallet novcanik passport id', run: cbs.onWallet },
    { id: 'cmd-bills', label: t7('billsTitle'), group: 'modules', keywords: 'bills racuni subscriptions tax steuer', run: cbs.onBills },
    { id: 'cmd-az', label: t7('azTitle'), group: 'modules', keywords: 'arbeitszeit work hours shifts smjene', run: cbs.onArbeitszeit },
    { id: 'cmd-conv', label: t7('convTitle'), group: 'modules', keywords: 'convert pdf docx xlsx csv xml', run: cbs.onConvert },
    { id: 'cmd-vault', label: t7('vaultUnlockTitle'), group: 'modules', keywords: 'vault sef pin recovery', run: cbs.onVault },
    { id: 'cmd-new-docx', label: t7('cmdNewWord'), group: 'modules', keywords: 'new word docx document', run: () => cbs.onNewDoc('docx') },
    { id: 'cmd-new-xlsx', label: t7('cmdNewExcel'), group: 'modules', keywords: 'new excel xlsx sheet', run: () => cbs.onNewDoc('xlsx') },
    { id: 'cmd-new-pptx', label: t7('cmdNewPptx'), group: 'modules', keywords: 'new pptx presentation slides', run: () => cbs.onNewDoc('pptx') },
    { id: 'cmd-print', label: t7('cmdPrint'), group: 'modules', keywords: 'print stampaj drucken', run: () => {
      const editorPrintBtn = document.querySelector<HTMLButtonElement>('[data-testid="pdf-print-btn"], [data-testid="pptx-print-btn"], [data-testid="docx-print-btn"], [data-testid="xlsx-print-btn"]');
      if (editorPrintBtn) editorPrintBtn.click();
      else printDocument('DocsStudio');
    } },
    { id: 'cmd-backup', label: t7('backupTitle'), group: 'modules', keywords: 'backup export dsbackup', run: cbs.onBackup },
    { id: 'cmd-trash', label: t7('trashTitle'), group: 'modules', keywords: 'trash kanta papierkorb', run: cbs.onTrash },
  ];

  items.push(...(cbs.extra ?? []).map(x => ({ ...x, group: 'modules' as const })));

  if (isVaultSessionUnlocked()) {
    items.push({
      id: 'cmd-lock-vault',
      label: t7('cmdLockVault'),
      group: 'modules',
      keywords: 'lock vault sef pin',
      run: () => { lockVaultSession(); cbs.onRefreshHome?.(); },
    });
  }

  for (const d of recent.slice(0, 12)) {
    items.push({
      id: 'doc-' + d.id,
      label: '📄 ' + d.name,
      group: 'recent',
      keywords: d.name.toLowerCase(),
      run: () => cbs.onOpenDoc(d.id),
    });
  }

  const input = h('input', {
    class: 'input',
    type: 'search',
    placeholder: t7('cmdPlaceholder'),
    'data-testid': 'cmd-palette-input',
  }) as HTMLInputElement;
  const listEl = h('div', { class: 'v6-list', style: { maxHeight: '320px', overflowY: 'auto' }, 'data-testid': 'cmd-palette-list' });

  let m: ReturnType<typeof modal>;

  const render = () => {
    const q = input.value.trim().toLowerCase();
    const matched = q
      ? items.filter(it => it.label.toLowerCase().includes(q) || it.keywords.includes(q))
      : items;

    if (!matched.length) {
      listEl.replaceChildren(h('p', { class: 'muted', style: { margin: '8px 0' } }, t7('cmdEmpty')));
      return;
    }

    const nodes: HTMLElement[] = [];
    const mods = matched.filter(i => i.group === 'modules');
    const recs = matched.filter(i => i.group === 'recent');
    if (mods.length) {
      nodes.push(h('small', { class: 'muted' }, t7('cmdModulesHeader')));
      for (const it of mods) {
        nodes.push(h('button', {
          class: 'btn',
          style: { width: '100%', textAlign: 'left', justifyContent: 'flex-start' },
          'data-testid': it.id,
          onclick: () => { m.close(); it.run(); },
        }, it.label));
      }
    }
    if (recs.length) {
      nodes.push(h('small', { class: 'muted', style: { marginTop: '6px' } }, t7('cmdRecentHeader')));
      for (const it of recs) {
        nodes.push(h('button', {
          class: 'btn',
          style: { width: '100%', textAlign: 'left', justifyContent: 'flex-start' },
          onclick: () => { m.close(); it.run(); },
        }, it.label));
      }
    }
    listEl.replaceChildren(...nodes);
  };

  input.oninput = render;
  input.onkeydown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      const first = listEl.querySelector<HTMLButtonElement>('button');
      if (first) { e.preventDefault(); first.click(); }
    }
  };

  m = modal(t7('cmdTitle'), h('div', { class: 'stack', 'data-testid': 'command-palette-modal' }, input, listEl), { wide: true });
  render();
  setTimeout(() => input.focus(), 40);
}
