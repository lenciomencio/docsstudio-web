import { test, expect, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { mkdirSync, readFileSync } from 'node:fs';

const SHOTS = process.env.SHOTS_DIR ?? '../docsstudio-web-screens'; mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, n: string) => p.screenshot({ path: SHOTS + '/v71-' + n + '.png' });
const LINES = ['Finanzamt Stuttgart I', 'Stuttgart, 25.11.2026', 'Steuernummer: 93081/12345', 'Einkommensteuerbescheid für 2025', 'Sehr geehrter Herr Muster,',
  'Ihr Antrag auf Anerkennung der Fahrtkosten wird abgelehnt.', 'Bitte zahlen Sie die Nachzahlung von 312,40 € bis zum 08.01.2027.', 'Bitte reichen Sie die Lohnsteuerbescheinigung nach.', 'Rechtsbehelfsbelehrung', 'Gegen diesen Bescheid können Sie innerhalb eines Monats Einspruch einlegen.'];
async function letter(sum = '312,40') {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const p = d.addPage([595, 842]);
  LINES.forEach((l, i) => p.drawText(l.replace('312,40', sum), { x: 50, y: 780 - i * 34, size: 11, font: f }));
  return Buffer.from(await d.save());
}
async function openLetter(page: Page, name = 'Scan_001.pdf', sum = '312,40') {
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('open-file').click()]);
  await fc.setFiles({ name, mimeType: 'application/pdf', buffer: await letter(sum) });
  await expect(page.getByTestId('pdf-workflow-btn')).toBeAttached({ timeout: 20_000 });
}
const tool = async (page: Page, id: string) => { await page.getByTestId('home-tools71').click(); await page.getByTestId('tool-' + id).click(); };
const closeTop = async (page: Page) => { await page.keyboard.press('Escape'); };
let errors: string[] = [];
test.beforeEach(async ({ page }) => { errors = []; page.on('pageerror', e => errors.push(e.message)); await page.clock.setFixedTime(new Date('2026-12-01T10:00:00+01:00')); await page.goto('/'); });
test.afterEach(() => { expect(errors).toEqual([]); });

test('7.1 guided workflow: PDF to case, deadline, dashboard and timeline', async ({ page }) => {
  await openLetter(page);
  await page.getByTestId('pdf-workflow-btn').click();
  await expect(page.getByTestId('workflow-modal')).toBeVisible();
  await expect(page.getByTestId('wf-name')).toHaveValue('2026_11_25_Finanzamt_Bescheid.pdf');
  await expect(page.getByTestId('workflow-modal')).toContainText('28.12.2026');
  await shot(page, 'workflow');
  await page.getByTestId('wf-case-title').fill('Finanzamt 2025');
  await page.getByTestId('wf-apply').click();
  await expect(page.getByTestId('workflow-modal')).toHaveCount(0);
  await page.getByTestId('back').click();
  await openLetter(page, 'Scan_002.pdf', '412,40');
  await page.getByTestId('pdf-workflow-btn').click();
  await expect(page.getByTestId('wf-case')).not.toHaveValue(''); // the same reference number suggests the existing case
  await page.getByTestId('wf-apply').click(); await expect(page.getByTestId('workflow-modal')).toHaveCount(0);
  await page.getByTestId('back').click();
  await expect(page.getByTestId('home-dashboard-strip')).toBeVisible();
  await shot(page, 'home');
  await page.getByTestId('home-cases').click();
  await page.getByTestId('case-row').first().click();
  await expect(page.getByTestId('case-timeline')).toContainText('28.12.2026');
  await page.getByTestId('case-note').fill('Telefonat'); await page.getByTestId('case-add-note').click();
  await expect(page.getByTestId('case-timeline')).toContainText('Telefonat');
  await page.getByTestId('case-intel').click();
  await expect(page.getByTestId('case-conflict').first()).toBeVisible(); await expect(page.getByTestId('case-intel-result')).toContainText('412.40');
  await page.waitForTimeout(2500); await expect(page.getByTestId('case-intel-result')).toBeVisible(); // stays open
  await shot(page, 'case');
});

test('7.1 Bescheid analyzer from the PDF', async ({ page }) => {
  await openLetter(page);
  await page.getByTestId('pdf-bescheid-btn').click();
  const m = page.getByTestId('bescheid-modal');
  if (!(await m.innerText()).includes('28.12.2026')) await page.getByTestId('bescheid-run').click();
  await expect(m).toContainText('28.12.2026'); await expect(m).toContainText('Lohnsteuerbescheinigung'); await expect(page.getByTestId('bescheid-disclaimer')).toBeVisible();
  await shot(page, 'bescheid');
});

test('7.1 PDF translation makes a new document and leaves the original unchanged', async ({ page }) => {
  await openLetter(page);
  const hashes = () => page.evaluate(async () => {
    const dbs = await indexedDB.databases(); const out: Record<string, string> = {};
    for (const d of dbs) { const db = await new Promise<IDBDatabase>((r, j) => { const q = indexedDB.open(d.name!); q.onsuccess = () => r(q.result); q.onerror = () => j(q.error); });
      for (const s of [...db.objectStoreNames]) { const st = db.transaction(s).objectStore(s); const [ks, vs]: any = await Promise.all(['getAllKeys', 'getAll'].map(f => new Promise(r => { const q = (st as any)[f](); q.onsuccess = () => r(q.result); })));
        for (let i = 0; i < ks.length; i++) { const u = vs[i]?.srcs?.[0] ?? vs[i]?.data?.srcs?.[0]; if (u) out[String(ks[i])] = [...new Uint8Array(await crypto.subtle.digest('SHA-256', u))].join(); } }
      db.close(); }
    return out; });
  const before = await hashes(); expect(Object.keys(before)).toHaveLength(1);
  await page.getByTestId('pdf-translate-btn').click();
  await page.getByTestId('pdftr-lang').selectOption('en').catch(async () => { await page.getByTestId('pdftr-lang').selectOption({ index: 1 }); });
  await page.getByTestId('pdftr-mode').selectOption('bilingual');
  const url = page.url();
  await page.getByTestId('pdftr-start').click();
  await expect.poll(() => page.url(), { timeout: 30_000 }).not.toBe(url);
  await expect(page.getByTestId('pdf-translate-btn')).toBeAttached(); await page.waitForTimeout(1200);
  await shot(page, 'translated');
  const after = await hashes(); expect(Object.keys(after)).toHaveLength(2);
  for (const [k, v] of Object.entries(before)) expect(after[k]).toBe(v);
});

test('7.1 contracts, cancellation letter, expiry and appointment', async ({ page }) => {
  await tool(page, 'contracts');
  await page.getByTestId('contract-new').click(); await page.getByTestId('contract-provider').fill('MONTANA'); await page.getByTestId('contract-number').fill('V-77'); await page.getByTestId('contract-start').fill('2026-03-01');
  await page.getByTestId('contract-save').click();
  await expect(page.getByTestId('contract-row')).toContainText('MONTANA'); await shot(page, 'contracts');
  await page.getByTestId('contract-letter').click();
  await expect(page.getByTestId('contract-letter-text')).toContainText('V-77'); await shot(page, 'kuendigung');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('contract-pdf').click().then(() => page.getByTestId('download').click())]);
  expect(readFileSync(await dl.path()).subarray(0, 5).toString()).toBe('%PDF-');
  await page.reload();
  await tool(page, 'expiry');
  await page.getByTestId('exp-title').fill('Pass'); await page.getByTestId('exp-date').fill('2026-12-20'); await page.getByTestId('exp-add').click();
  await expect(page.getByTestId('exp-row')).toContainText('20.12.2026'); await shot(page, 'expiry');
  await page.reload();
  await tool(page, 'termin');
  await page.getByTestId('termin-add').click(); await page.getByTestId('termin-date').fill('2027-01-15'); await page.getByTestId('termin-pin').fill('998877'); await shot(page, 'termin');
  await page.getByTestId('termin-back').click(); await expect(page.getByTestId('termin-row')).toContainText('15.01.2027');
});

test('7.1 family vault keeps members apart', async ({ page }) => {
  for (const [n, pin] of [['Ana', '1111'], ['Ben', '2222']]) {
    await tool(page, 'family');
    await page.getByTestId('family-name').fill(n); await page.getByTestId('family-pin').fill(pin); await page.getByTestId('family-add').click();
    await page.getByTestId('vault-recovery-done').click();
    await page.getByTestId('family-item-title').fill('Tajna ' + n); await page.getByTestId('family-item-body').fill('x'); await page.getByTestId('family-item-add').click();
    await expect(page.getByTestId('family-item')).toContainText('Tajna ' + n);
    await page.reload();
  }
  await tool(page, 'family');
  await page.getByTestId('family-row').filter({ hasText: 'Ben' }).click();
  await page.getByTestId('family-unlock-pin').fill('1111'); await page.getByTestId('family-unlock').click(); await expect(page.getByTestId('family-error')).toBeVisible();
  await page.getByTestId('family-unlock-pin').fill('2222'); await page.getByTestId('family-unlock').click();
  await expect(page.getByTestId('family-item')).toHaveCount(1); await expect(page.getByTestId('family-modal')).not.toContainText('Tajna Ana'); await shot(page, 'family');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Tajna');
});

test('7.1 backup test, security center and emergency folder', async ({ page }) => {
  await page.getByTestId('home-backup').click();
  await page.getByTestId('backup-pass').fill('Lozinka-2027!');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('backup-export-btn').click()]);
  const file = { name: 'b.json', mimeType: 'application/json', buffer: readFileSync(await dl.path()) };
  await page.getByTestId('home-backup').click(); await page.getByTestId('backup-pass').fill('Lozinka-2027!');
  const run = async () => { const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('backup-test-btn').click()]); await fc.setFiles(file); };
  await run(); await expect(page.getByTestId('backup-report-status')).toBeVisible(); await shot(page, 'backup');
  await page.getByTestId('backup-pass').fill('pogresna'); await run();
  await expect(page.locator('.error:visible, [data-testid=backup-status]:visible').first()).toContainText(/\S/);
  await page.reload();
  await tool(page, 'security'); await expect(page.getByTestId('security-modal')).toBeVisible(); await page.waitForTimeout(300); await shot(page, 'security');
  await page.getByTestId('privacy-local_only').click();
  await page.reload(); await tool(page, 'emergency');
  await page.getByTestId('em-contact-name').fill('Benjamin'); await page.getByTestId('em-contact-phone').fill('0711'); await page.getByTestId('em-contact-add').click(); await expect(page.getByTestId('em-contact')).toContainText('Benjamin');
});

test('7.1 companion pairs with a (simulated) phone and shows the session time', async ({ page }) => {
  await page.route('http://192.168.1.20:4000/**', r => {
    const u = r.request().url(), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (u.endsWith('/api/pair')) return r.request().headers()['x-ds-code'] === '123456' ? r.fulfill({ status: 200, headers: cors, json: { token: 'a'.repeat(64), expiresInSec: 1800 } }) : r.fulfill({ status: 403, headers: cors, json: {} });
    return r.fulfill({ status: 200, headers: cors, json: [{ name: 'Brief.pdf', size: 1200 }] });
  });
  await tool(page, 'companion');
  await page.getByTestId('companion-address').fill('192.168.1.20:4000'); await page.getByTestId('companion-code').fill('000000'); await page.getByTestId('companion-connect').click(); await expect(page.getByTestId('companion-error')).toBeVisible();
  await page.getByTestId('companion-code').fill('123456'); await page.getByTestId('companion-connect').click();
  await expect(page.getByTestId('companion-connected')).toBeVisible(); await expect(page.getByTestId('companion-ttl')).toContainText(/\d/); await expect(page.getByTestId('companion-file')).toContainText('Brief.pdf'); await shot(page, 'companion');
});

test('7.1 offline AI answers with the network switched off', async ({ page, context }) => {
  await openLetter(page); await page.getByTestId('pdf-workflow-btn').waitFor({ state: 'attached' });
  const ext: string[] = []; page.on('request', r => { if (!r.url().startsWith('http://localhost') && /^http/.test(r.url())) ext.push(r.url()); });
  await page.getByTestId('pdf-workflow-btn').click(); await expect(page.getByTestId('wf-name')).toBeVisible(); await page.getByTestId('wf-cancel').click();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; while (!navigator.serviceWorker.controller) await new Promise(r => setTimeout(r, 100)); });
  await context.setOffline(true);
  await page.getByTestId('pdf-bescheid-btn').click(); await expect(page.getByTestId('bescheid-modal')).toBeVisible();
  expect(ext).toEqual([]);
  await context.setOffline(false);
});

for (const scheme of ['light', 'dark'] as const) test('7.1 readable text contrast in ' + scheme + ' mode', async ({ page }) => {
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate(() => { localStorage.setItem('ds_contracts_v1', JSON.stringify([{ id: 'k', createdAt: 0, provider: 'MONTANA', number: '1', startISO: '2026-03-01', type: 'Strom/Gas', termMonths: 12, noticeValue: 1, noticeUnit: 'months', renewMonths: 1, autoRenew: true }])); });
  await page.reload();
  for (const id of ['dashboard', 'termin', 'contracts', 'expiry', 'family', 'security', 'companion']) {
    await tool(page, id); await page.waitForTimeout(350);
    const low = await page.locator('[data-testid$=-modal]').last().evaluate(root => {
      const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const rgba = (s: string) => { c.clearRect(0, 0, 1, 1); c.fillStyle = s; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data]; };
      const L = (p: number[]) => { const f = p.slice(0, 3).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
      const out: string[] = [];
      for (const e of root.querySelectorAll<HTMLElement>('strong,small,span,p,div,button,h3,label')) {
        if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent!.trim()) || !e.offsetParent) continue;
        const chain: number[][] = []; for (let x: HTMLElement | null = e; x; x = x.parentElement) { const b = rgba(getComputedStyle(x).backgroundColor); chain.push(b); if (b[3] === 255) break; }
        let bg = [255, 255, 255]; for (const b of chain.reverse()) bg = bg.map((v, i) => v + (b[i] - v) * b[3] / 255);
        const a = L(rgba(getComputedStyle(e).color)), b = L(bg), r = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        if (r < 3) out.push(e.textContent!.trim().slice(0, 40) + ' ' + r.toFixed(2));
      }
      return out;
    });
    expect(low, id).toEqual([]);
    if (scheme === 'dark') await shot(page, 'dark-' + id);
    await page.reload();
  }
});

for (const lang of ['en', 'de', 'ar'] as const) test('7.1 screens in ' + lang + ': no Serbian text, no horizontal overflow', async ({ page }) => {
  await page.evaluate(l => { for (const k of ['ds_lang', 'lang', 'docsstudio_lang']) localStorage.setItem(k, l); }, lang);
  await page.reload();
  const sel = page.getByTestId('lang-select'); if (await sel.count()) await sel.first().selectOption(lang).catch(() => {});
  await expect(page.locator('html')).toHaveAttribute('lang', new RegExp('^' + lang));
  const bad = /[čćđšž]|\b(Predmet|Dodaj|Sačuvaj|Rok|Otvori|Obriši|Nazad|Ugovor|Porodi|Termin kod|Istek|Prekini)\b/i;
  for (const id of ['dashboard', 'cases', 'bescheid', 'termin', 'contracts', 'expiry', 'family', 'emergency', 'security', 'companion']) {
    await tool(page, id);
    const m = page.locator('[data-testid$=-modal]').last(); await expect(m).toBeVisible(); await page.waitForTimeout(150);
    if (id === 'termin') { await page.getByTestId('termin-add').click(); } if (id === 'contracts') { await page.getByTestId('contract-new').click(); }
    const txt = await m.innerText(); expect(txt.match(bad)?.[0] ?? null, id + ': ' + txt.slice(0, 200)).toBeNull();
    expect(await m.evaluate(e => e.scrollWidth - e.clientWidth), id + ' overflow').toBeLessThanOrEqual(1);
    if (lang !== 'en') await shot(page, lang + '-' + id);
    await page.reload();
  }
});
