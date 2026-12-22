// Digitalni novčanik dokumenata: encrypted personal & family ID/contract cards + 90/60/30-day expiry alerts.
import { h, modal, toast, confirmBox } from '../ui';
import { listRecent } from '../store';
import { bytesToBase64, getAndroidBridge, setSecureScreen } from '../android';
import { download } from '../share';
import { t7 } from '../i18n7';
import { getLang } from '../i18n';

const WALLET_TYPE_EN: Record<string, string> = {
  'Pasoš': 'Passport', 'Lična karta': 'ID Card', 'Aufenthaltstitel': 'Residence Permit',
  'Vozačka dozvola': 'Driver License', 'Gesundheitskarte': 'Health Card',
  'Sozialversicherungsausweis': 'Social Security Card', 'Steuer-ID': 'Tax ID (Steuer-ID)',
  'Potvrda o prebivalištu': 'Address Registration', 'Diplome i certifikati': 'Diplomas & Certificates',
  'Ugovori o radu': 'Employment Contracts', 'Ostalo': 'Other',
};
const WALLET_TYPE_DE: Record<string, string> = {
  'Pasoš': 'Reisepass', 'Lična karta': 'Personalausweis', 'Aufenthaltstitel': 'Aufenthaltstitel',
  'Vozačka dozvola': 'Führerschein', 'Gesundheitskarte': 'Gesundheitskarte',
  'Sozialversicherungsausweis': 'Sozialversicherungsausweis', 'Steuer-ID': 'Steuer-ID',
  'Potvrda o prebivalištu': 'Meldebescheinigung', 'Diplome i certifikati': 'Zeugnisse & Zertifikate',
  'Ugovori o radu': 'Arbeitsverträge', 'Ostalo': 'Sonstiges',
};
const FAMILY_EN: Record<string, string> = {
  'Moji dokumenti': 'My Documents', 'Partner': 'Partner', 'Djeca': 'Children', 'Roditelji': 'Parents', 'Zajednički': 'Shared',
};
const FAMILY_DE: Record<string, string> = {
  'Moji dokumenti': 'Meine Dokumente', 'Partner': 'Partner', 'Djeca': 'Kinder', 'Roditelji': 'Eltern', 'Zajednički': 'Gemeinsam',
};
function trWalletType(tp: string): string {
  const l = getLang();
  if (l === 'de') return WALLET_TYPE_DE[tp] || tp;
  if (l === 'sr' || l === 'sr-Cyrl' || l === 'bs' || l === 'hr') return tp;
  return WALLET_TYPE_EN[tp] || tp;
}
function trFamily(g: string): string {
  const l = getLang();
  if (l === 'de') return FAMILY_DE[g] || g;
  if (l === 'sr' || l === 'sr-Cyrl' || l === 'bs' || l === 'hr') return g;
  return FAMILY_EN[g] || g;
}
import { encryptJson, decryptJson, isEncryptedBlob } from './crypto';
import { loadVault, getActiveVaultPin } from '../core/vault';
import { generateIcs } from './deadlines';

export const WALLET_PLAIN_KEY = 'ds_doc_wallet_v1';
export const WALLET_ENC_KEY = 'ds_doc_wallet_enc_v2';

export const WALLET_DOC_TYPES = [
  'Pasoš',
  'Lična karta',
  'Aufenthaltstitel',
  'Vozačka dozvola',
  'Gesundheitskarte',
  'Sozialversicherungsausweis',
  'Steuer-ID',
  'Potvrda o prebivalištu',
  'Diplome i certifikati',
  'Ugovori o radu',
  'Ostalo',
] as const;

export type WalletDocType = typeof WALLET_DOC_TYPES[number];

export const FAMILY_GROUPS = [
  'Moji dokumenti',
  'Partner',
  'Djeca',
  'Roditelji',
  'Zajednički',
] as const;

export type FamilyGroup = typeof FAMILY_GROUPS[number];

export interface WalletCard {
  id: string;
  title: string;
  docType: WalletDocType;
  docNumber: string;
  issueDate?: string;
  expiryDate?: string;
  ownerGroup: FamilyGroup;
  linkedDocId?: string;
  notes?: string;
  updatedAt: number;
}

export type ExpiryLevel = 'expired' | 'urgent30' | 'soon60' | 'notice90' | 'ok' | 'none';

export interface ExpiryInfo {
  level: ExpiryLevel;
  daysLeft: number | null;
  badge: string;
  color: string;
}

export function getExpiryStatus(expiryDate?: string, now = new Date()): ExpiryInfo {
  if (!expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
    return { level: 'none', daysLeft: null, badge: 'Bez isteka', color: '#64748b' };
  }
  const [y, m, d] = expiryDate.split('-').map(Number);
  const exp = new Date(y, m - 1, d).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const daysLeft = Math.round((exp - today) / (24 * 60 * 60 * 1000));

  if (daysLeft < 0) return { level: 'expired', daysLeft, badge: `🔴 Isteklo prije ${Math.abs(daysLeft)} d.`, color: '#dc2626' };
  if (daysLeft <= 30) return { level: 'urgent30', daysLeft, badge: `🔴 Ističe za ${daysLeft} d.`, color: '#ef4444' };
  if (daysLeft <= 60) return { level: 'soon60', daysLeft, badge: `🟠 Ističe za ${daysLeft} d.`, color: '#f97316' };
  if (daysLeft <= 90) return { level: 'notice90', daysLeft, badge: `🟡 Ističe za ${daysLeft} d.`, color: '#eab308' };
  return { level: 'ok', daysLeft, badge: `🟢 Važi (${daysLeft} d.)`, color: '#16a34a' };
}

export function getWalletExpiryAlerts(cards: WalletCard[], now = new Date()): { card: WalletCard; info: ExpiryInfo }[] {
  return cards
    .map(card => ({ card, info: getExpiryStatus(card.expiryDate, now) }))
    .filter(x => x.info.level === 'expired' || x.info.level === 'urgent30' || x.info.level === 'soon60' || x.info.level === 'notice90')
    .sort((a, b) => (a.info.daysLeft ?? 9999) - (b.info.daysLeft ?? 9999));
}

function addDaysISO(dateISO: string, deltaDays: number): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

/** Generates an .ics calendar file containing 90-day, 60-day, and 30-day renewal reminders plus the expiry day. */
export function generateExpiryRemindersIcs(card: WalletCard): string {
  if (!card.expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(card.expiryDate)) return '';
  const offsets = [
    { days: -90, label: '90 dana do isteka' },
    { days: -60, label: '60 dana do isteka' },
    { days: -30, label: '30 dana do isteka (HITNO)' },
    { days: 0, label: 'DAN ISTEKA' },
  ];
  const vevents = offsets.map(o => {
    const dt = addDaysISO(card.expiryDate!, o.days);
    const single = generateIcs({
      title: `${card.docType}: ${card.title} (${o.label})`,
      dateISO: dt,
      description: `Broj: ${card.docNumber || '-'} · Grupa: ${card.ownerGroup} · Datum isteka: ${card.expiryDate}`,
      docName: card.title,
    });
    const m = single.match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/);
    return m ? m[0] : '';
  }).filter(Boolean);

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//DocsStudio//Digitalni Novcanik//SR',
    'CALSCALE:GREGORIAN',
    ...vevents,
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

export async function loadWalletCards(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
  pinOverride?: string,
): Promise<WalletCard[]> {
  if (!storage) return [];
  const encRaw = storage.getItem(WALLET_ENC_KEY);
  if (encRaw) {
    const pin = pinOverride ?? getActiveVaultPin();
    if (!pin) return [];
    try {
      const parsed = JSON.parse(encRaw);
      if (isEncryptedBlob(parsed)) {
        const cards = await decryptJson<WalletCard[]>(parsed, pin);
        return Array.isArray(cards) ? cards : [];
      }
    } catch { return []; }
  }
  try {
    const plain = storage.getItem(WALLET_PLAIN_KEY);
    if (!plain) return [];
    const arr = JSON.parse(plain);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

export async function saveWalletCards(
  cards: WalletCard[],
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
  pinOverride?: string,
): Promise<{ encrypted: boolean }> {
  if (!storage) return { encrypted: false };
  const pin = pinOverride ?? (loadVault(storage) ? getActiveVaultPin() : null);
  if (pin) {
    const blob = await encryptJson(cards, pin);
    storage.setItem(WALLET_ENC_KEY, JSON.stringify(blob));
    storage.removeItem(WALLET_PLAIN_KEY);
    return { encrypted: true };
  }
  storage.setItem(WALLET_PLAIN_KEY, JSON.stringify(cards));
  return { encrypted: false };
}

export function isWalletEncrypted(
  storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage !== 'undefined' ? localStorage : undefined,
): boolean {
  return Boolean(storage?.getItem(WALLET_ENC_KEY));
}

function downloadIcsText(ics: string, filename: string) {
  const bytes = new TextEncoder().encode(ics);
  const br = getAndroidBridge();
  if (br?.saveFile) {
    br.saveFile(filename, 'text/calendar', bytesToBase64(bytes), 'share');
    return;
  }
  download(new Blob([bytes], { type: 'text/calendar;charset=utf-8' }), filename);
}

export async function openDocWalletModal(onOpenDoc?: (id: string) => void, onChanged?: () => void) {
  setSecureScreen(true);
  const locked = isWalletEncrypted() && !getActiveVaultPin();
  const localDocs = await listRecent();
  let cards = locked ? [] : await loadWalletCards();
  let activeGroup: FamilyGroup | 'ALL' = 'ALL';

  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'doc-wallet-modal' });
  const listEl = h('div', { class: 'v6-list' });
  const filterEl = h('div', { class: 'v6-tabs' });

  const render = () => {
    filterEl.replaceChildren(
      ...(['ALL', ...FAMILY_GROUPS] as const).map(grp => h('button', {
        class: 'btn v6-tab' + (activeGroup === grp ? ' primary' : ''),
        onclick: () => { activeGroup = grp; render(); },
      }, grp === 'ALL' ? t7('inboxAllStatuses') : trFamily(grp))),
    );

    if (locked) {
      listEl.replaceChildren(h('div', { class: 'v6-alert warn' }, '🔒 ' + t7('vaultUnlockTitle')));
      return;
    }

    const filtered = activeGroup === 'ALL' ? cards : cards.filter(c => c.ownerGroup === activeGroup);
    if (!filtered.length) {
      listEl.replaceChildren(h('p', { class: 'muted' }, t7('walletEmpty')));
      return;
    }

    listEl.replaceChildren(...filtered.map(card => {
      const exp = getExpiryStatus(card.expiryDate);
      const badgeLabel = exp.level === 'expired' ? t7('walletExpired')
        : exp.level === 'urgent30' || exp.level === 'soon60' || exp.level === 'notice90' ? t7('walletExpiringSoon')
        : t7('walletValid');
      return h('div', { class: 'v6-card', 'data-testid': 'wallet-card' },
        h('div', { class: 'v6-card-head' },
          h('strong', {}, `🪪 ${card.title} (${card.docType})`),
          h('span', { class: 'v6-pill', style: { background: exp.color, color: '#fff' } }, badgeLabel),
        ),
        h('small', { class: 'muted' },
          `${t7('walletNumber')}: ${card.docNumber || '—'} · ${card.ownerGroup}`
          + (card.expiryDate ? ` · ${t7('walletExpiry')}: ${card.expiryDate}` : ''),
        ),
        card.notes ? h('div', { class: 'v6-hint' }, card.notes) : null,
        h('div', { class: 'v6-card-actions' },
          card.expiryDate ? h('button', {
            class: 'btn primary',
            'data-testid': 'wallet-ics-btn',
            onclick: () => {
              const ics = generateExpiryRemindersIcs(card);
              downloadIcsText(ics, `Reminder_${card.docType.replace(/\s+/g, '_')}.ics`);
              toast('90 / 60 / 30d .ics ✓', 2200);
            },
          }, t7('walletAddIcs')) : null,
          card.linkedDocId && onOpenDoc ? h('button', {
            class: 'btn',
            onclick: () => { m.close(); onOpenDoc(card.linkedDocId!); },
          }, '📄 ' + t7('open')) : null,
          h('button', {
            class: 'btn',
            onclick: async () => {
              if (!await confirmBox(t7('delete'), card.title)) return;
              cards = cards.filter(c => c.id !== card.id);
              await saveWalletCards(cards);
              onChanged?.();
              render();
            },
          }, '🗑'),
        ),
      );
    }));
  };

  const titleIn = h('input', { class: 'v6-input', placeholder: t7('walletDocType'), 'data-testid': 'wallet-title-in' }) as HTMLInputElement;
  const typeSel = h('select', { class: 'tts-select', 'data-testid': 'wallet-type-sel' },
    ...WALLET_DOC_TYPES.map(tp => h('option', { value: tp }, trWalletType(tp))),
  ) as HTMLSelectElement;
  const groupSel = h('select', { class: 'tts-select', 'data-testid': 'wallet-group-sel' },
    ...FAMILY_GROUPS.map(g => h('option', { value: g }, trFamily(g))),
  ) as HTMLSelectElement;
  const numIn = h('input', { class: 'v6-input', placeholder: t7('walletNumber'), 'data-testid': 'wallet-num-in' }) as HTMLInputElement;
  const expIn = h('input', { class: 'v6-input', type: 'date', 'aria-label': t7('walletExpiry'), 'data-testid': 'wallet-exp-in' }) as HTMLInputElement;
  const linkSel = h('select', { class: 'tts-select' },
    h('option', { value: '' }, '— ' + t7('open') + ' —'),
    ...localDocs.map(d => h('option', { value: d.id }, d.name)),
  ) as HTMLSelectElement;

  const addBtn = h('button', {
    class: 'btn primary',
    'data-testid': 'wallet-add-btn',
    onclick: async () => {
      if (locked) { toast(t7('vaultUnlockTitle'), 2400); return; }
      const title = titleIn.value.trim() || typeSel.value;
      const card: WalletCard = {
        id: 'w_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        title,
        docType: typeSel.value as WalletDocType,
        docNumber: numIn.value.trim(),
        expiryDate: expIn.value || undefined,
        ownerGroup: groupSel.value as FamilyGroup,
        linkedDocId: linkSel.value || undefined,
        updatedAt: Date.now(),
      };
      cards = [card, ...cards];
      await saveWalletCards(cards);
      titleIn.value = ''; numIn.value = ''; expIn.value = ''; linkSel.value = '';
      toast(t7('save') + ' ✓', 2000);
      onChanged?.();
      render();
    },
  }, t7('walletAddCard'));

  const formCard = h('div', { class: 'v6-card' },
    h('strong', {}, t7('walletAddCard')),
    h('div', { class: 'v6-form-grid' }, titleIn, typeSel, groupSel, numIn, expIn, linkSel),
    addBtn,
  );

  wrap.append(
    h('div', { class: 'v6-alert info' }, t7('walletEncryptedNote') + ' ' + t7('vaultSecureNote')),
    formCard,
    filterEl,
    listEl,
  );
  const m = modal(t7('walletTitle'), wrap, { wide: true, onClose: () => setSecureScreen(false) });
  render();
}
