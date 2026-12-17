import { test, expect, Page, BrowserContext, Route, devices, Browser } from '@playwright/test';

// Google Drive sync with a mocked Google: Identity Services (window.google stub), userinfo and a small
// in-memory Drive v3 shared by two browser contexts = two devices (e.g. iPhone and laptop).

interface FFile { id: string; name: string; mimeType: string; parents: string[]; appProperties: Record<string, string>; version: number; content: string; trashed: boolean; created: number }
class FakeDrive {
  files = new Map<string, FFile>();
  revoked: string[] = [];
  seq = 0;
  log: string[] = [];
  expired = false;
  docs() { return [...this.files.values()].filter(f => f.appProperties.ds === '1' && !f.trashed); }
  meta(f: FFile) { return { id: f.id, name: f.name, version: String(f.version), modifiedTime: new Date().toISOString(), appProperties: f.appProperties, trashed: f.trashed }; }
  async handle(route: Route) {
    const req = route.request();
    const url = new URL(req.url());
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,OPTIONS', 'Access-Control-Expose-Headers': 'Location' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status: number, body: unknown) => route.fulfill({ status, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const auth = req.headers()['authorization'] || '';
    this.log.push(req.method() + ' ' + url.pathname + url.search);
    if (url.host === 'oauth2.googleapis.com') { this.revoked.push(url.searchParams.get('token') || ''); return route.fulfill({ status: 200, headers: cors, body: '' }); }
    if (url.pathname === '/oauth2/v3/userinfo') {
      if (auth === 'Bearer tok-dario') return json(200, { sub: '1', email: 'darioperic@gmail.com', email_verified: true });
      if (auth === 'Bearer tok-other') return json(200, { sub: '2', email: 'someone.else@gmail.com', email_verified: true });
      return json(401, { error: 'invalid_token' });
    }
    if (auth !== 'Bearer tok-dario' || this.expired) return json(401, { error: { code: 401 } });
    const m = /^\/(upload\/)?drive\/v3\/files(?:\/([^/]+))?$/.exec(url.pathname);
    if (!m) return json(404, {});
    const [, upload, id] = m;
    if (upload) {
      const b = /boundary=(\S+)/.exec(req.headers()['content-type'] || '')![1];
      const parts = (req.postData() || '').split('--' + b).slice(1, 3).map(p => p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''));
      const md = JSON.parse(parts[0]);
      let f: FFile;
      if (id) { f = this.files.get(id)!; if (!f || f.trashed) return json(404, {}); f.version++; }
      else { f = { id: 'file' + (++this.seq), name: '', mimeType: md.mimeType, parents: md.parents || [], appProperties: {}, version: 1, content: '', trashed: false, created: Date.now() }; this.files.set(f.id, f); }
      f.name = md.name ?? f.name; f.appProperties = { ...f.appProperties, ...(md.appProperties || {}) }; f.content = parts[1];
      return json(200, this.meta(f));
    }
    if (id) {
      const f = this.files.get(id);
      if (!f) return json(404, {});
      if (req.method() === 'PATCH') { Object.assign(f, JSON.parse(req.postData() || '{}')); f.version++; return json(200, this.meta(f)); }
      if (url.searchParams.get('alt') === 'media') return route.fulfill({ status: 200, headers: { ...cors, 'Content-Type': 'application/json' }, body: f.content });
      return json(200, this.meta(f));
    }
    if (req.method() === 'POST') {
      const md = JSON.parse(req.postData() || '{}');
      const f: FFile = { id: 'folder' + (++this.seq), name: md.name, mimeType: md.mimeType, parents: ['root'], appProperties: md.appProperties || {}, version: 1, content: '', trashed: false, created: Date.now() };
      this.files.set(f.id, f);
      return json(200, { id: f.id });
    }
    const q = url.searchParams.get('q') || '';
    let list: FFile[];
    if (q.includes("mimeType='application/vnd.google-apps.folder'")) list = [...this.files.values()].filter(f => f.mimeType === 'application/vnd.google-apps.folder' && !f.trashed).sort((a, b) => a.created - b.created);
    else { const parent = /'([^']+)' in parents/.exec(q)![1]; list = this.docs().filter(f => f.parents.includes(parent)); }
    return json(200, { files: list.map(f => this.meta(f)) });
  }
}

async function device(browser: Browser, drive: FakeDrive, token = 'tok-dario'): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ ...devices['iPhone 12'], serviceWorkers: 'block', locale: 'sr-Latn-RS' });
  await ctx.addInitScript((tok) => {
    const w = window as any;
    w.__DS_GOOGLE_CONFIG__ = { WEB_CLIENT_ID: 'test-client.apps.googleusercontent.com' };
    w.__gis = [];
    w.google = { accounts: { oauth2: {
      initTokenClient: (cfg: any) => ({ requestAccessToken: (o: any) => { w.__gis.push({ scope: cfg.scope, hint: cfg.login_hint, client: cfg.client_id, prompt: o?.prompt }); setTimeout(() => cfg.callback({ access_token: tok, expires_in: 3599 }), 20); } }),
      revoke: (t: string, cb?: () => void) => { w.__revokedGis = (w.__revokedGis || []).concat(t); cb?.(); },
    } } };
  }, token);
  await ctx.route('https://www.googleapis.com/**', r => drive.handle(r));
  await ctx.route('https://oauth2.googleapis.com/**', r => drive.handle(r));
  await ctx.route('https://accounts.google.com/**', r => r.abort());
  const page = await ctx.newPage();
  await page.goto('/');
  await expect(page.getByTestId('sync-chip')).toBeVisible();
  return { ctx, page };
}
async function signIn(page: Page) {
  await page.getByTestId('sync-chip').click();
  await page.getByTestId('sync-signin').click();
  await expect(page.locator('.toast').filter({ hasText: 'darioperic@gmail.com' })).toBeVisible();
}
async function syncNow(page: Page) {
  await page.getByTestId('sync-chip').click();
  await page.getByTestId('sync-now').click();
  await expect(page.getByTestId('sync-chip')).toHaveAttribute('data-status', 'ok');
  await page.keyboard.press('Escape');
}
const docContent = (drive: FakeDrive, name: RegExp) => { const f = drive.docs().find(d => name.test(d.name)); return f ? JSON.parse(f.content) : null; };

test('v1.7: sync is offered with the real client ID, and hidden if the ID is a placeholder', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('new-docx')).toBeVisible();
  await expect(page.getByTestId('sync-chip')).toBeVisible();
  await page.addInitScript(() => { (window as any).__DS_GOOGLE_CONFIG__ = { WEB_CLIENT_ID: 'PASTE_WEB_CLIENT_ID_HERE.apps.googleusercontent.com' }; });
  await page.reload();
  await expect(page.getByTestId('new-docx')).toBeVisible();
  await expect(page.getByTestId('sync-chip')).toHaveCount(0);
});

test('allowlist: another Google account is rejected, revoked and nothing is synced', async ({ browser }) => {
  const drive = new FakeDrive();
  const { ctx, page } = await device(browser, drive, 'tok-other');
  await page.getByTestId('sync-chip').click();
  await page.getByTestId('sync-signin').click();
  await expect(page.getByTestId('sync-not-allowed')).toContainText('someone.else@gmail.com');
  await expect(page.getByTestId('sync-not-allowed')).toContainText('darioperic@gmail.com');
  expect(await page.evaluate(() => (window as any).__gis[0])).toMatchObject({ scope: 'https://www.googleapis.com/auth/drive.file openid email', hint: 'darioperic@gmail.com', client: 'test-client.apps.googleusercontent.com' });
  await expect.poll(() => page.evaluate(() => (window as any).__revokedGis)).toEqual(['tok-other']);
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
  await expect(page.getByTestId('sync-chip')).toHaveAttribute('data-status', 'off');
  await page.getByTestId('new-docx').click();
  await expect(page.getByTestId('doc-editor')).toBeVisible();
  await page.waitForTimeout(3500);
  expect(drive.files.size).toBe(0);
  expect(drive.log.filter(l => l.includes('/drive/'))).toEqual([]);
  await page.screenshot({ path: '/workspace/docsstudio-web-screens/sync-not-allowed.png' });
  await ctx.close();
});

test('upload on save, recents merge across two devices, offline queue, conflict copy', async ({ browser }) => {
  test.setTimeout(180_000);
  const drive = new FakeDrive();
  const A = await device(browser, drive);
  const B = await device(browser, drive);

  // device A: sign in, new Word document -> uploaded automatically
  await signIn(A.page);
  await A.page.keyboard.press('Escape');
  await A.page.getByTestId('new-docx').click();
  const edA = A.page.getByTestId('doc-editor');
  await edA.click(); await A.page.keyboard.press('Control+End'); await A.page.keyboard.type(' Prvi red sa telefona');
  await expect.poll(() => docContent(drive, /\.docx\.docsstudio\.json$/)?.state?.html ?? '', { timeout: 15_000 }).toContain('Prvi red sa telefona');
  expect(drive.docs()).toHaveLength(1);
  expect(drive.docs()[0].parents[0]).toMatch(/^folder/);
  await expect(A.page.getByTestId('sync-chip')).toHaveAttribute('data-status', 'ok');

  // device B: signs in, sees A's document in recents, opens it -> downloads the latest content
  await signIn(B.page);
  await B.page.keyboard.press('Escape');
  await expect(B.page.locator('.recent').filter({ hasText: 'na Google Drive-u' })).toHaveCount(1, { timeout: 15_000 });
  await B.page.screenshot({ path: '/workspace/docsstudio-web-screens/sync-recents-device-b.png' });
  await B.page.locator('.recent-open').first().click();
  await expect(B.page.getByTestId('doc-editor')).toContainText('Prvi red sa telefona');
  await B.page.getByTestId('back').click();

  // B creates a spreadsheet -> A sees it after syncing
  await B.page.getByTestId('new-xlsx').click();
  await expect(B.page.getByTestId('fx')).toBeVisible();
  await expect.poll(() => drive.docs().length, { timeout: 15_000 }).toBe(2);
  await B.page.getByTestId('back').click();
  await A.page.getByTestId('back').click();
  await syncNow(A.page);
  await expect(A.page.locator('.recent')).toHaveCount(2);

  // offline queue: A edits while offline -> waits (⏳), uploads when back online
  const docFile = drive.docs().find(f => f.name.endsWith('.docx.docsstudio.json'))!;
  const v0 = docFile.version;
  await A.ctx.setOffline(true);
  await A.page.locator('.recent-open').filter({ hasText: 'Word' }).click();
  await A.page.getByTestId('doc-editor').click(); await A.page.keyboard.press('Control+End'); await A.page.keyboard.type(' offline izmjena');
  await expect(A.page.getByTestId('sync-chip')).toHaveAttribute('data-status', 'offline', { timeout: 10_000 });
  await A.page.waitForTimeout(1500);
  expect(docFile.version).toBe(v0);
  await A.page.screenshot({ path: '/workspace/docsstudio-web-screens/sync-offline-pending.png' });
  await A.ctx.setOffline(false);
  await A.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => JSON.parse(docFile.content).state.html, { timeout: 15_000 }).toContain('offline izmjena');
  await expect(A.page.getByTestId('sync-chip')).toHaveAttribute('data-status', 'ok');
  await A.page.getByTestId('back').click();

  // conflict: B (copy from before the offline edit) changes the same document offline, then comes online
  await syncNow(B.page); // B learns about A's change but has not downloaded it (marked for download)
  await B.ctx.setOffline(true);
  await B.page.locator('.recent-open').filter({ hasText: 'Word' }).click();
  await expect(B.page.getByTestId('doc-editor')).toContainText('Prvi red sa telefona'); // older copy, opened offline
  await B.page.getByTestId('doc-editor').click(); await B.page.keyboard.press('Control+End'); await B.page.keyboard.type(' izmjena na laptopu');
  await B.page.waitForTimeout(1200);
  await B.page.getByTestId('back').click();
  await B.ctx.setOffline(false);
  await B.page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => drive.docs().filter(f => / \(konflikt \d{4}-\d\d-\d\d \d\d:\d\d\)\.docx\.docsstudio\.json$/.test(f.name)).length, { timeout: 15_000 }).toBe(1);
  const docs = drive.docs().filter(f => f.name.endsWith('.docx.docsstudio.json'));
  const main = docs.find(f => !f.name.includes('konflikt'))!;
  const copy = docs.find(f => f.name.includes('konflikt'))!;
  // B saved last -> its version is the document; A's offline edit is kept as the conflict copy
  expect(JSON.parse(main.content).state.html).toContain('izmjena na laptopu');
  expect(JSON.parse(copy.content).state.html).toContain('offline izmjena');
  await expect(B.page.locator('.recent').filter({ hasText: 'konflikt' })).toHaveCount(1, { timeout: 10_000 });
  await B.page.screenshot({ path: '/workspace/docsstudio-web-screens/sync-conflict-copy.png' });
  await syncNow(A.page);
  await expect(A.page.locator('.recent')).toHaveCount(3);

  // delete on A -> moved to Drive trash, disappears on B
  await A.page.locator('.recent').filter({ hasText: 'konflikt' }).getByRole('button', { name: /Obriši/ }).click();
  await A.page.locator('.modal .btn.danger').click();
  await expect.poll(() => copy.trashed, { timeout: 15_000 }).toBe(true);
  await syncNow(B.page);
  await expect(B.page.locator('.recent')).toHaveCount(2);

  // sign out
  await A.page.getByTestId('sync-chip').click();
  await A.page.getByTestId('sync-signout').click();
  await expect(A.page.getByTestId('sync-chip')).toHaveAttribute('data-status', 'off');
  await A.ctx.close(); await B.ctx.close();
});

async function androidDevice(browser: Browser, drive: FakeDrive, token: string, available = true) {
  const ctx = await browser.newContext({ ...devices['iPhone 12'], serviceWorkers: 'block' });
  await ctx.addInitScript(([tok, available]) => {
    const w = window as any;
    w.__calls = [];
    w.DocsAndroid = {
      getLang: () => 'sr', getLaunch: () => JSON.stringify({ mode: 'home' }), readLaunchFile: () => '', pendingDeletes: () => '[]',
      saveFile: () => { /* */ }, onSaved: (id: string, name: string, type: string) => w.__calls.push({ fn: 'onSaved', id, name, type }), close: () => w.__calls.push({ fn: 'close' }),
      ...(available ? {
        googleAuthAvailable: () => true,
        googleAuth: (interactive: boolean, id: string) => { w.__calls.push({ fn: 'googleAuth', interactive }); setTimeout(() => w.__dsGoogleAuth(id, JSON.stringify({ token: tok, expiresIn: 3600 })), 20); },
        googleClearToken: (t: string) => w.__calls.push({ fn: 'googleClearToken', t }),
      } : {}),
    };
  }, [token, available] as const);
  await ctx.route('https://www.googleapis.com/**', r => drive.handle(r));
  await ctx.route('https://oauth2.googleapis.com/**', r => drive.handle(r));
  const page = await ctx.newPage();
  await page.goto('http://localhost:4174/index.html');
  return { ctx, page };
}

test('android: native token over the bridge, web home with Drive documents, other accounts rejected', async ({ browser }) => {
  const drive = new FakeDrive();
  const other = await androidDevice(browser, drive, 'tok-other');
  await other.page.getByTestId('sync-chip').click();
  await other.page.getByTestId('sync-signin').click();
  await expect(other.page.getByTestId('sync-not-allowed')).toContainText('someone.else@gmail.com');
  await expect.poll(async () => (await other.page.evaluate(() => (window as any).__calls)).filter((c: any) => c.fn === 'googleClearToken').map((c: any) => c.t)).toEqual(['tok-other']);
  expect(drive.files.size).toBe(0);
  await other.ctx.close();

  const a = await androidDevice(browser, drive, 'tok-dario');
  await expect(a.page.getByTestId('new-docx')).toBeVisible(); // launch mode "home" shows the web home inside the app
  await a.page.getByTestId('sync-chip').click();
  await a.page.getByTestId('sync-signin').click();
  await expect(a.page.locator('.toast').filter({ hasText: 'darioperic@gmail.com' })).toBeVisible();
  await a.page.keyboard.press('Escape');
  await a.page.getByTestId('new-docx').click();
  await expect.poll(() => drive.docs().length, { timeout: 15_000 }).toBe(1);
  const calls = await a.page.evaluate(() => (window as any).__calls);
  expect(calls.some((c: any) => c.fn === 'onSaved' && c.type === 'docx')).toBe(true);
  expect(calls.find((c: any) => c.fn === 'googleAuth')).toMatchObject({ interactive: true });
  // back from the document returns to the web home, back again closes
  await a.page.evaluate(() => (window as any).__dsBack());
  await expect(a.page.getByTestId('new-docx')).toBeVisible();
  await a.page.evaluate(() => (window as any).__dsBack());
  await expect.poll(async () => (await a.page.evaluate(() => (window as any).__calls)).some((c: any) => c.fn === 'close')).toBe(true);
  await a.ctx.close();

  const off = await androidDevice(browser, drive, 'tok-dario', false); // app without the Google client configured
  await expect(off.page.getByTestId('new-docx')).toBeVisible();
  await expect(off.page.getByTestId('sync-chip')).toHaveCount(0);
  await off.ctx.close();
});

test('expired token (after ~1 hour): ⚠️, one tap signs in again and the waiting change is sent', async ({ browser }) => {
  const drive = new FakeDrive();
  const A = await device(browser, drive);
  await signIn(A.page);
  await A.page.keyboard.press('Escape');
  drive.expired = true;
  await A.page.getByTestId('new-docx').click();
  await expect(A.page.getByTestId('sync-chip')).toHaveAttribute('data-status', 'auth', { timeout: 10_000 });
  expect(drive.docs()).toHaveLength(0);
  drive.expired = false;
  await A.page.getByTestId('sync-chip').click(); // ⚠️ -> Google sign-in (popup in a real browser)
  await expect.poll(() => drive.docs().length, { timeout: 15_000 }).toBe(1);
  await expect(A.page.getByTestId('sync-chip')).toHaveAttribute('data-status', 'ok');
  await A.ctx.close();
});
