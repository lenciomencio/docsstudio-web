// Screens for the family vault, emergency folder, security center and the Wi-Fi companion, plus the tools overview.
import { h, modal, toast, confirmBox, pickFile } from '../ui';
import { t71, type K71 } from '../i18n71';
import { t7 } from '../i18n7';
import { listRecent } from '../store';
import { bridge, setSecureScreen } from '../android';
import { getAndroidBridge } from '../android';
import { download } from '../share';
import { FAMILY_ROLES, addFamilyMember, isFamilyUnlocked, listFamily, loadFamilyItems, lockFamilyMember, recoverFamilyMember, removeFamilyMember, saveFamilyItems, unlockFamilyMember, showRecoveryKeyModal, loadEmergency, saveEmergency, visibleEmergencyDocs, loadVault, openVaultModal, getVaultAutoLockMinutes, isVaultSessionUnlocked, type FamilyMember, type FamilyRole } from '../core/vault';
import { isFormsProfileEncrypted, loadFormsProfile } from '../core/forms';
import { AI_PROVIDERS, clearAiKey, getAiPrivacy, loadAiSettings, setAiPrivacy, type AiPrivacy, type AiProviderId } from '../ai/ai';
import { LAST_BACKUP_KEY, LAST_BACKUP_TEST_KEY, openBackupModal } from './backup';
import { SCOPES } from '../sync/config';
import { syncEnabled } from '../sync';
import { WifiError, listPhoneFiles, pairWithPhone, parseWifiAddress, pullPhoneFile, pushPhoneFile, sessionValid, type WifiSession } from './wifiPairing';
import { area, btn, field, inp, ls, loadJson, muted, sel, uid } from './kit71';

const pinIn = (id: string) => inp(id, '', { type: 'password', inputmode: 'numeric', maxlength: '6', autocomplete: 'off', placeholder: '4–6' });

// ---------- family vault ----------
export function openFamilyVaultModal(onChanged?: () => void) {
  setSecureScreen(true);
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'family-modal' });
  const m = modal(t71('hubFamily'), wrap, { wide: true, onClose: () => { setSecureScreen(false); onChanged?.(); } });
  const role = (r: FamilyRole) => t71(('fr_' + r) as K71);
  const errMsg = (e: unknown) => { const c = (e as Error).message; return c === 'pin' ? t71('fvPinRule') : c === 'name' ? t71('fvNeedName') : c === 'recovery' ? t71('fvBadRecovery') : c; };
  const list = () => {
    const name = inp('family-name', '', { placeholder: t71('fvName') }), r = sel('family-role', FAMILY_ROLES.map(x => ({ value: x, label: role(x) }))), pin = pinIn('family-pin');
    const err = h('p', { class: 'error', style: { display: 'none' } });
    wrap.replaceChildren(muted(t71('fvIntro')),
      h('button', { class: 'v6-card k71-row', type: 'button', 'data-testid': 'family-owner', onclick: () => { m.close(); openVaultModal(() => onChanged?.()); } }, h('strong', {}, '👤 ' + t71('fvMe')), h('small', { class: 'muted' }, t71('fvMeHint'))),
      ...listFamily().map(x => h('button', { class: 'v6-card k71-row', type: 'button', 'data-testid': 'family-row', onclick: () => void open(x) }, h('strong', {}, (isFamilyUnlocked(x.id) ? '🔓 ' : '🔒 ') + x.name), h('small', { class: 'muted' }, role(x.role)))),
      h('section', { class: 'v6-card' }, h('strong', {}, '➕ ' + t71('fvAdd')), h('div', { class: 'v6-form-grid' }, name, r, field(t71('fvNewPin'), pin)), err, btn(t71('add'), 'family-add', async () => {
        try {
          const res = await addFamilyMember({ name: name.value, role: r.value as FamilyRole, pin: pin.value });
          showRecoveryKeyModal(res.recoveryKey, () => {}, true);
          void open(res.member);
        } catch (e) { err.textContent = errMsg(e); err.style.display = ''; }
      }, 'primary')));
  };
  const open = async (x: FamilyMember) => {
    if (!isFamilyUnlocked(x.id)) {
      const pin = pinIn('family-unlock-pin'), err = h('p', { class: 'error', 'data-testid': 'family-error', style: { display: 'none' } });
      const rk = inp('family-recovery-key', '', { placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX', autocomplete: 'off' }), np = pinIn('family-recovery-pin');
      const fail = (s: string) => { err.textContent = s; err.style.display = ''; };
      wrap.replaceChildren(btn('‹ ' + t71('back'), 'family-back', list), h('h3', {}, '🔒 ' + x.name), field('PIN', pin), err, btn('🔓 ' + t71('fvUnlock'), 'family-unlock', async () => { if (await unlockFamilyMember(x.id, pin.value)) void open(x); else fail(t71('fvBadPin')); }, 'primary'),
        h('details', {}, h('summary', { 'data-testid': 'family-forgot' }, t71('fvForgot')), h('div', { class: 'stack' }, field('Recovery Key', rk), field(t71('fvNewPin'), np), btn(t71('fvReset'), 'family-recover', async () => { try { const r = await recoverFamilyMember(x.id, rk.value, np.value); showRecoveryKeyModal(r.newRecoveryKey, () => {}, true); void open(x); } catch (e) { fail(errMsg(e)); } }))));
      return;
    }
    const items = await loadFamilyItems(x.id);
    const title = inp('family-item-title', '', { placeholder: t71('title') }), body = area('family-item-body', '', 2);
    const guard = async (fn: () => Promise<void>) => { try { await fn(); } catch (e) { if ((e as Error).message !== 'locked') toast(errMsg(e), 3500); } void open(x); };
    wrap.replaceChildren(h('div', { class: 'row wrap' }, btn('‹ ' + t71('back'), 'family-back', list), btn('🔒 ' + t71('fvLock'), 'family-lock', () => { lockFamilyMember(x.id); list(); }), btn('🗑', 'family-remove', async () => { if (await confirmBox(x.name, t71('fvRemoveAsk'))) { removeFamilyMember(x.id); list(); } })),
      h('h3', { 'data-testid': 'family-open-name' }, '🔓 ' + x.name),
      ...(items.length ? items.map(i => h('div', { class: 'v6-card', 'data-testid': 'family-item' }, h('div', { class: 'row k71-between' }, h('strong', {}, i.title), btn('✕', 'family-item-del', () => guard(() => saveFamilyItems(x.id, items.filter(y => y.id !== i.id))))), h('div', { class: 'k71-pre' }, i.body))) : [muted(t71('nothingHere'))]),
      h('section', { class: 'v6-card' }, title, body, btn('➕ ' + t71('add'), 'family-item-add', () => guard(async () => { if (title.value.trim() || body.value.trim()) await saveFamilyItems(x.id, [...items, { id: uid('v'), title: title.value.trim() || '—', body: body.value.trim(), updated: Date.now() }]); }), 'primary')));
  };
  list();
}

// ---------- emergency folder ----------
export async function openEmergencyModal() {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'emergency-modal' });
  const m = modal(t71('hubEmergency'), wrap, { wide: true });
  const docs = await listRecent();
  const render = () => {
    const e = loadEmergency(), vis = visibleEmergencyDocs(e);
    const set = (fn: () => void) => { fn(); saveEmergency(e); render(); };
    const cn = inp('em-contact-name', '', { placeholder: t71('fvName') }), cp = inp('em-contact-phone', '', { type: 'tel', placeholder: t71('phone') });
    const pn = inp('em-policy-name', '', { placeholder: t71('emPolicyName') }), pr = inp('em-policy-number', '', { placeholder: t71('emPolicyNo') });
    const d = sel('em-doc', [{ value: '', label: '📄 ' + t71('linkDoc') }, ...docs.filter(x => !e.docs.some(y => y.id === x.id)).map(x => ({ value: x.id, label: x.name }))]);
    d.onchange = () => { const x = docs.find(y => y.id === d.value); if (x) set(() => e.docs.push({ id: x.id, name: x.name })); };
    const notes = area('em-notes', e.notes, 3); notes.onchange = () => { e.notes = notes.value; saveEmergency(e); };
    const row = (a: HTMLElement | string, del: () => void) => h('div', { class: 'row k71-between' }, a, btn('✕', 'em-del', () => set(del)));
    wrap.replaceChildren(h('div', { class: 'v6-alert warn' }, '⚠️ ' + t71('emNote')),
      h('section', { class: 'v6-card' }, h('strong', {}, '📞 ' + t71('emContacts')), ...e.contacts.map(c => row(h('a', { href: 'tel:' + c.phone.replace(/[^\d+]/g, ''), 'data-testid': 'em-contact' }, c.name + ' · ' + c.phone), () => { e.contacts = e.contacts.filter(x => x.id !== c.id); })), h('div', { class: 'v6-form-grid' }, cn, cp, btn('➕', 'em-contact-add', () => { if (cn.value.trim() && cp.value.trim()) set(() => e.contacts.push({ id: uid('c'), name: cn.value.trim(), phone: cp.value.trim() })); }))),
      h('section', { class: 'v6-card' }, h('strong', {}, '🛡️ ' + t71('emPolicies')), ...e.policies.map(c => row(h('span', {}, c.name + ' · ' + c.number), () => { e.policies = e.policies.filter(x => x.id !== c.id); })), h('div', { class: 'v6-form-grid' }, pn, pr, btn('➕', 'em-policy-add', () => { if (pn.value.trim()) set(() => e.policies.push({ id: uid('p'), name: pn.value.trim(), number: pr.value.trim() })); }))),
      h('section', { class: 'v6-card' }, h('strong', {}, '📄 ' + t71('emDocs')), ...vis.docs.map(c => row(btn(c.name, 'em-doc-open', () => { m.close(); location.hash = '#/edit/' + encodeURIComponent(c.id); }), () => { e.docs = e.docs.filter(x => x.id !== c.id); })), vis.hidden ? muted(t71('emHidden', { n: vis.hidden })) : '', d),
      field(t71('notes'), notes));
  };
  render();
}

// ---------- security center ----------
export function securityState(st = ls()) {
  const s = loadAiSettings(st as Storage);
  const last = Number(st?.getItem(LAST_BACKUP_KEY) ?? 0);
  return {
    vault: !!loadVault(st as Storage), autoLock: getVaultAutoLockMinutes(), profilePlain: !isFormsProfileEncrypted(st as Storage) && Object.values(loadFormsProfile(st as Storage)).some(v => String(v ?? '').trim()),
    keys: (Object.keys(AI_PROVIDERS) as AiProviderId[]).filter(p => s.apiKeys[p]), provider: s.provider, privacy: getAiPrivacy(st as Storage), lastBackup: last, backupAgeDays: last ? Math.floor((Date.now() - last) / 86_400_000) : null,
    lastTest: loadJson<{ at?: number; ok?: boolean }>(LAST_BACKUP_TEST_KEY, {}, st), driveFileOnly: SCOPES.split(' ').every(x => x.endsWith('/drive.file') || x === 'openid' || x === 'email'),
  };
}
export function openSecurityModal(onChanged?: () => void) {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'security-modal' });
  const m = modal(t71('hubSecurity'), wrap, { wide: true, onClose: onChanged });
  const render = () => {
    const s = securityState();
    const line = (id: string, ok: boolean | null, text: string, act?: HTMLElement) => h('div', { class: 'v6-alert ' + (ok === null ? 'info' : ok ? 'ok' : 'warn'), 'data-testid': 'sec-' + id }, h('span', {}, (ok === null ? 'ℹ️ ' : ok ? '✅ ' : '⚠️ ') + text), act ?? null);
    const d = (n: number) => new Date(n).toLocaleDateString();
    const profiles: AiPrivacy[] = ['local_only', 'pii_masked', 'manual_confirm'];
    wrap.replaceChildren(
      line('vault', s.vault, t71(s.vault ? 'scVaultOn' : 'scVaultOff'), btn(t71('open'), 'sec-open-vault', () => { m.close(); openVaultModal(() => onChanged?.()); })),
      s.vault ? line('autolock', s.autoLock > 0, s.autoLock ? t71('scLockOn', { n: s.autoLock }) : t71('scLockOff')) : '',
      s.profilePlain ? line('profile', false, t71('scProfile')) : '',
      line('backup', s.backupAgeDays !== null && s.backupAgeDays <= 30, s.backupAgeDays === null ? t71('scNoBackup') : t71('scBackup', { d: d(s.lastBackup) }), btn(t71('open'), 'sec-open-backup', () => { m.close(); openBackupModal(() => onChanged?.()); })),
      line('backuptest', !!s.lastTest.ok, s.lastTest.at ? t71(s.lastTest.ok ? 'scTestOk' : 'scTestBad', { d: d(s.lastTest.at) }) : t71('scNoTest')),
      line('screen', bridge ? true : null, t71(bridge ? 'scScreenOn' : 'scScreenWeb')),
      line('drive', s.driveFileOnly, t71('scDrive', { s: t71(syncEnabled() ? 'on' : 'off') })),
      h('section', { class: 'v6-card' }, h('strong', {}, '✨ ' + t71('scAi')), ...profiles.map(p => h('label', { class: 'row k71-check' }, h('input', { type: 'radio', name: 'ai-privacy', checked: s.privacy === p, 'data-testid': 'privacy-' + p, onchange: () => { setAiPrivacy(p); render(); } }), h('span', {}, h('strong', {}, t71(('pp_' + p) as K71)), h('br', {}), h('small', { class: 'muted' }, t71(('ppd_' + p) as K71))))),
        ...(s.keys.length ? s.keys.map(k => h('div', { class: 'row k71-between' }, h('span', {}, '🔑 ' + AI_PROVIDERS[k].name), btn(t71('delete'), 'sec-del-key', () => { clearAiKey(k); render(); }))) : [muted(t71('scNoKeys'))])));
  };
  render();
}

// ---------- companion ----------
let session: WifiSession | null = null;
export function openCompanionModal(onImport: (f: File) => Promise<unknown>) {
  const wrap = h('div', { class: 'v6-modal', 'data-testid': 'companion-modal' });
  let timer: ReturnType<typeof setInterval> | undefined;
  modal(t71('hubCompanion'), wrap, { wide: true, onClose: () => clearInterval(timer) });
  const msg = (e: unknown) => t71(e instanceof WifiError ? (('wf_' + e.code) as K71) : 'wf_network');
  const connect = (note = '') => {
    clearInterval(timer);
    const addr = inp('companion-address', '', { placeholder: '192.168.1.20:41234', inputmode: 'url' }), code = inp('companion-code', '', { inputmode: 'numeric', maxlength: '6', placeholder: '000000', autocomplete: 'off' });
    const err = h('p', { class: 'error', 'data-testid': 'companion-error' }, note);
    wrap.replaceChildren(h('div', { class: 'v6-alert info' }, '🔒 ' + t71('cpIntro')), h('ol', { class: 'v6-ul' }, h('li', {}, t71('cpStep1')), h('li', {}, t71('cpStep2'))), h('div', { class: 'v6-form-grid' }, field(t71('cpAddress'), addr), field(t71('cpCode'), code)), err,
      h('div', { class: 'row wrap' }, btn('🔗 ' + t71('cpConnect'), 'companion-connect', async () => { try { err.textContent = t71('working'); session = await pairWithPhone(addr.value, code.value); await files(); } catch (e) { err.textContent = msg(e); } }, 'primary'),
        btn('↗ ' + t71('cpOpenPage'), 'companion-open-page', () => { const b = parseWifiAddress(addr.value); if (b) { const br = getAndroidBridge(); if (br?.openUrl) br.openUrl(b); else window.open(b, '_blank', 'noopener'); } else err.textContent = t71('wf_address'); })), muted(t71('cpFallback')));
  };
  const files = async () => {
    const s = session!;
    const list = await listPhoneFiles(s);
    const left = h('strong', { 'data-testid': 'companion-ttl' });
    const tick = () => { const n = Math.max(0, Math.round((s.expiresAt - Date.now()) / 1000)); left.textContent = Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0'); if (!n) { session = null; connect(t71('wf_session')); } };
    clearInterval(timer); timer = setInterval(tick, 1000);
    const run = async (fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { if (e instanceof WifiError && e.code === 'session') { session = null; connect(msg(e)); } else toast(msg(e), 4000); } };
    wrap.replaceChildren(h('div', { class: 'v6-alert ok', 'data-testid': 'companion-connected' }, h('span', {}, '✅ ' + t71('cpConnected') + ' ' + s.base.slice(7) + ' · '), left),
      h('div', { class: 'row wrap' }, btn('⬆️ ' + t71('cpSend'), 'companion-send', async () => { for (const f of await pickFile('', true)) await run(async () => { await pushPhoneFile(s, f, f); toast(t71('cpSent', { n: f.name }), 2200); }); await run(files); }, 'primary'), btn('↻', 'companion-refresh', () => run(files)), btn(t71('cpDisconnect'), 'companion-disconnect', () => { session = null; connect(); })),
      ...(list.length ? list.map(f => h('div', { class: 'v6-card', 'data-testid': 'companion-file' }, h('div', { class: 'row k71-between' }, h('span', {}, f.name + ' · ' + Math.max(1, Math.round(f.size / 1024)) + ' KB'), h('span', { class: 'row' }, btn('⬇️', 'companion-download', () => run(async () => download(await pullPhoneFile(s, f.name), f.name))), btn(t71('open'), 'companion-import', () => run(async () => onImport(new File([await pullPhoneFile(s, f.name)], f.name)))))))) : [muted(t71('nothingHere'))]));
    tick();
  };
  if (sessionValid(session)) files().catch(e => { session = null; connect(msg(e)); }); else connect();
}
/** The phone's side: address and the current pairing code with its remaining time. */
export async function openPhoneWifiModal() {
  const QR = (await import('qrcode')).default;
  const box = h('div', { class: 'stack' });
  let timer: ReturnType<typeof setInterval> | undefined;
  const m = modal(t7('wifiTitle'), box, { onClose: () => clearInterval(timer) });
  try {
    const info = JSON.parse(bridge?.startWifiTransfer?.() || '{}');
    if (!info.running || !info.url) { box.replaceChildren(h('p', { class: 'error' }, t71('wfSameNet'))); return; }
    const code = h('strong', { 'data-testid': 'wifi-code', style: { fontSize: '22px', letterSpacing: '3px' } }), ttl = h('span', { class: 'muted', 'data-testid': 'wifi-ttl' });
    const tick = () => { try { const s = JSON.parse(bridge?.getWifiTransferStatus?.() || '{}'); if (!s.running) return; code.textContent = s.pin; const n = Number(s.codeExpiresInSec ?? 0); ttl.textContent = t71('cpValid', { t: Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0') }) + (s.sessions ? ' · ' + t71('cpSessions', { n: s.sessions }) : ''); } catch { /* next tick */ } };
    code.textContent = info.pin; tick(); timer = setInterval(tick, 1000);
    box.replaceChildren(h('p', { class: 'ai-privacy' }, '🔒 ' + t71('cpIntro')), h('img', { src: await QR.toDataURL(info.url, { width: 220, margin: 2 }), alt: 'QR', class: 'k71-qr' }), h('div', { class: 'einvoice-row' }, h('span', { class: 'muted' }, t71('cpAddress')), h('strong', {}, info.url.replace('http://', ''))), h('div', { class: 'einvoice-row' }, h('span', { class: 'muted' }, t71('cpCode')), code), ttl,
      btn('⏹ ' + t71('cpStop'), 'wifi-stop', () => { bridge?.stopWifiTransfer?.(); m.close(); }, 'danger'));
  } catch { box.replaceChildren(h('p', { class: 'error' }, t71('wfSameNet'))); }
}

// ---------- tools overview ----------
export interface Tool71 { id: string; icon: string; label: K71; hint: K71; keywords: string; run: () => void }
export function tools71(o: { onChanged: () => void; onImport: (f: File) => Promise<unknown> }): Tool71[] {
  const cases = () => import('./casesUi'), pro = () => import('./proUi');
  return [
    { id: 'dashboard', icon: '📊', label: 'dashTitle', hint: 'hh_dash', keywords: 'dashboard pregled ubersicht overview', run: () => void cases().then(m => m.openDashboardModal(o.onChanged)) },
    { id: 'cases', icon: '📂', label: 'hubCases', hint: 'hh_cases', keywords: 'cases predmeti vorgange akte', run: () => void cases().then(m => m.openCasesModal({ onChanged: o.onChanged })) },
    { id: 'bescheid', icon: '⚖️', label: 'hubBescheid', hint: 'hh_bescheid', keywords: 'bescheid widerspruch einspruch', run: () => void pro().then(m => m.openBescheidModal()) },
    { id: 'termin', icon: '🗓️', label: 'hubTermin', hint: 'hh_termin', keywords: 'termin appointment amt', run: () => void pro().then(m => m.openTerminModal(o.onChanged)) },
    { id: 'contracts', icon: '📑', label: 'hubContracts', hint: 'hh_contracts', keywords: 'vertrag contract ugovor kundigung kuendigung otkaz', run: () => void pro().then(m => m.openContractsModal(o.onChanged)) },
    { id: 'expiry', icon: '⏳', label: 'hubExpiry', hint: 'hh_expiry', keywords: 'expiry ablauf istek pasos ausweis', run: () => void pro().then(m => m.openExpirationsModal(o.onChanged)) },
    { id: 'family', icon: '👪', label: 'hubFamily', hint: 'hh_family', keywords: 'family familie porodica vault sef', run: () => openFamilyVaultModal(o.onChanged) },
    { id: 'emergency', icon: '🆘', label: 'hubEmergency', hint: 'hh_emergency', keywords: 'notfall emergency hitno', run: () => void openEmergencyModal() },
    { id: 'security', icon: '🛡️', label: 'hubSecurity', hint: 'hh_security', keywords: 'security sicherheit sigurnost privacy', run: () => openSecurityModal(o.onChanged) },
    bridge?.startWifiTransfer
      ? { id: 'companion', icon: '💻', label: 'hubCompanion', hint: 'hh_companion', keywords: 'wifi desktop pc windows linux', run: () => void openPhoneWifiModal() }
      : { id: 'companion', icon: '💻', label: 'hubCompanion', hint: 'hh_companion', keywords: 'wifi desktop pc windows linux', run: () => openCompanionModal(o.onImport) },
  ];
}
export function openToolsModal(tools: Tool71[]) {
  const m = modal(t71('hubTools'), h('div', { class: 'k71-tools', 'data-testid': 'tools71-modal' }, ...tools.map(x => h('button', { class: 'v6-card k71-row', type: 'button', 'data-testid': 'tool-' + x.id, onclick: () => { m.close(); x.run(); } }, h('strong', {}, x.icon + ' ' + t71(x.label)), h('small', { class: 'muted' }, t71(x.hint))))), { wide: true });
}
