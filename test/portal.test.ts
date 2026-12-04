import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createApp } from '../src/server.ts';
import { createSessionCodec } from '../src/security.ts';
import { UpstreamError } from '../src/upstream.ts';
import type { ApiClient } from '../src/upstream.ts';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const origin = 'http://localhost:3002';
async function fixture(apkDir?: string) {
  const key = randomBytes(32).toString('hex');
  const state = { role: 'admin', revoked: false, outage: false, logoutFailure: false, syncError: 0, calls: 0, logouts: [] as string[] };
  const token = 'test-token-only-not-a-real-credential';
  const api: ApiClient = {
    login: async () => ({ token, expiresAt: new Date(Date.now() + 3600_000).toISOString(), user: { username: 'Logan', role: state.role } }),
    session: async () => { state.calls++; if (state.outage) throw new UpstreamError(503); if (state.revoked) throw new UpstreamError(401); if (state.role !== 'admin') throw new UpstreamError(403); return { userId: 'test-user', role: state.role }; },
    listSets: async () => ({ items: [{ id: 'base1', name: 'Base', printedTotal: 102, releaseDate: '1999-01-09', supported: true }] }),
    listCards: async (_token, setId, page, pageSize) => ({ items: [], page, pageSize, total: setId === 'base1' ? 102 : 0 }),
    logout: async value => { if (state.logoutFailure) throw new UpstreamError(503); state.revoked = true; state.logouts.push(value); },
    startSync: async () => { if (state.syncError) throw new UpstreamError(state.syncError); return { runId: 'run-123' }; },
    getSync: async (_token, id) => { if (id !== 'run-123') throw new UpstreamError(404); return { id, mode: 'incremental', status: 'completed', counters: { cards: 23 }, error: null }; },
  };
  const app = await createApp({ origin, key, secure: false, api, apkDir });
  async function authenticate() {
    const login = await app.inject('/login');
    const cookie = login.cookies[0].value;
    const csrf = /name="csrf" value="([^"]+)"/.exec(login.body)![1];
    const response = await app.inject({ method: 'POST', url: '/login', cookies: { pl_admin: cookie }, headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ identifier: 'Logan', password: 'test-only-password', csrf }).toString() });
    return { response, cookie: response.cookies.find(c => c.name === 'pl_admin')?.value ?? '', csrf: createSessionCodec(key).open(response.cookies.find(c => c.name === 'pl_admin')?.value)?.csrf ?? '' };
  }
  return { app, state, key, token, authenticate };
}
for (const path of ['/', '/docs/auth', '/docs/core', '/openapi/auth.json', '/openapi/core.json', '/assets/client.js', '/assets/swagger-ui.css', '/assets/swagger-ui-bundle.js', '/api/sync/run-123', '/api/apk']) {
  test(`RM-ACC-15: anonymous request cannot access ${path}`, async t => {
    const { app } = await fixture(); t.after(() => app.close());
    const res = await app.inject(path);
    assert.ok([302, 401].includes(res.statusCode)); assert.equal(res.headers['cache-control'], 'no-store');
    assert.ok(!res.body.includes('openapi":'));
  });
}
test('user is explicitly refused and the Auth session is revoked', async t => {
  const f = await fixture(); t.after(() => f.app.close()); f.state.role = 'user';
  const { response } = await f.authenticate(); assert.equal(response.statusCode, 403); assert.match(response.body, /réservé aux administrateurs/); assert.deepEqual(f.state.logouts, [f.token]);
});
test('encrypted HttpOnly cookie does not reveal token; admin can access docs', async t => {
  const f = await fixture(); t.after(() => f.app.close());
  const auth = await f.authenticate(); assert.equal(auth.response.statusCode, 303);
  assert.match(String(auth.response.headers['set-cookie']), /HttpOnly/); assert.match(String(auth.response.headers['set-cookie']), /SameSite=Strict/); assert.ok(!auth.cookie.includes(f.token));
  for (const path of ['/', '/docs/auth', '/docs/core', '/openapi/auth.json', '/openapi/core.json', '/assets/client.js', '/assets/swagger-ui-bundle.js']) {
    const response = await f.app.inject({ url: path, cookies: { pl_admin: auth.cookie } }); assert.equal(response.statusCode, 200, path); assert.ok(!response.body.includes(f.token));
  }
  assert.equal(f.state.calls, 8);
});
test('session revocation immediately blocks HTML, raw docs, assets and API', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate(); f.state.revoked = true;
  for (const path of ['/', '/docs/core', '/openapi/core.json', '/assets/client.js', '/api/sync/run-123']) {
    const response = await f.app.inject({ url: path, cookies: { pl_admin: auth.cookie } }); assert.ok([302, 401].includes(response.statusCode)); assert.match(String(response.headers['set-cookie']), /Max-Age=0|Expires=Thu, 01 Jan 1970/);
  }
});
test('role change blocks all protected resources', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate(); f.state.role = 'user';
  for (const path of ['/docs/auth', '/openapi/auth.json', '/assets/swagger-ui.css', '/api/sync/run-123']) { const response = await f.app.inject({ url: path, cookies: { pl_admin: auth.cookie } }); assert.ok([302, 403].includes(response.statusCode)); }
});
test('expired and tampered cookies are rejected', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate();
  const codec = createSessionCodec(f.key); const expired = codec.seal({ token: f.token, expiresAt: 1, csrf: 'a'.repeat(64) });
  for (const cookie of [expired, `${auth.cookie.slice(0, 20)}X${auth.cookie.slice(21)}`]) { const response = await f.app.inject({ url: '/openapi/core.json', cookies: { pl_admin: cookie } }); assert.equal(response.statusCode, 401); }
});
test('CSRF and foreign Origin cannot trigger sync or logout', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate();
  for (const url of ['/api/sync', '/logout']) {
    const response = await f.app.inject({ method: 'POST', url, cookies: { pl_admin: auth.cookie }, headers: { origin }, payload: { mode: 'full' } }); assert.equal(response.statusCode, 403);
    const foreign = await f.app.inject({ method: 'POST', url, cookies: { pl_admin: auth.cookie }, headers: { origin: 'https://evil.example', 'x-csrf-token': auth.csrf }, payload: { mode: 'full' } }); assert.equal(foreign.statusCode, 403);
  }
  assert.equal(f.state.revoked, false);
});
test('admin starts both modes and reads status; invalid input and unknown run are rejected', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate();
  for (const mode of ['full', 'incremental', 'unknown']) { const res = await f.app.inject({ method: 'POST', url: '/api/sync', cookies: { pl_admin: auth.cookie }, headers: { origin, 'x-csrf-token': auth.csrf }, payload: { mode } }); assert.equal(res.statusCode, mode === 'unknown' ? 400 : 202); }
  const res = await f.app.inject({ url: '/api/sync/run-123', cookies: { pl_admin: auth.cookie } }); assert.equal(res.statusCode, 200); assert.equal(res.json().counters.cards, 23);
  assert.equal((await f.app.inject({ url: '/api/sync/missing', cookies: { pl_admin: auth.cookie } })).statusCode, 404);
});
test('upstream errors never become false success or disclose upstream content', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate();
  for (const status of [401, 403, 404, 500, 503]) { f.state.syncError = status; const res = await f.app.inject({ method: 'POST', url: '/api/sync', cookies: { pl_admin: auth.cookie }, headers: { origin, 'x-csrf-token': auth.csrf }, payload: { mode: 'full' } }); assert.equal(res.statusCode, status === 500 ? 502 : status); assert.ok(!res.body.includes(f.token)); }
});
test('Core outage fails closed without clearing a valid session', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate(); f.state.outage = true;
  const res = await f.app.inject({ url: '/openapi/core.json', cookies: { pl_admin: auth.cookie } }); assert.equal(res.statusCode, 503); assert.equal(res.headers['set-cookie'], undefined);
});
test('logout calls Auth; failure is shown and cookie preserved for retry', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate();
  const options = { method: 'POST' as const, url: '/logout', cookies: { pl_admin: auth.cookie }, headers: { origin, 'x-csrf-token': auth.csrf }, payload: {} };
  f.state.logoutFailure = true; const failed = await f.app.inject(options); assert.equal(failed.statusCode, 503); assert.equal(failed.headers['set-cookie'], undefined);
  f.state.logoutFailure = false; const success = await f.app.inject(options); assert.equal(success.statusCode, 303); assert.deepEqual(f.state.logouts, [f.token]);
  assert.equal((await f.app.inject({ url: '/openapi/core.json', cookies: { pl_admin: auth.cookie } })).statusCode, 401);
});
test('login requires CSRF, Origin, and valid credentials', async t => {
  const f = await fixture(); t.after(() => f.app.close());
  const res = await f.app.inject({ method: 'POST', url: '/login', headers: { origin }, payload: { identifier: 'Logan', password: 'fake' } }); assert.equal(res.statusCode, 403);
});
test('tokens in URLs are rejected and responses cannot be embedded', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const response = await f.app.inject('/login?token=example'); assert.equal(response.statusCode, 400); assert.match(String(response.headers['content-security-policy']), /frame-ancestors 'none'/); assert.equal(response.headers['referrer-policy'], 'same-origin');
});
test('loading another login tab or HEAD does not invalidate an existing form', async t => {
  const f = await fixture(); t.after(() => f.app.close());
  const first = await f.app.inject('/login');
  const csrf = /name="csrf" value="([^"]+)"/.exec(first.body)![1];
  const second = await f.app.inject({ method: 'HEAD', url: '/login', cookies: { pl_admin: first.cookies[0].value } });
  const response = await f.app.inject({ method: 'POST', url: '/login', cookies: { pl_admin: second.cookies[0].value }, headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ csrf, identifier: 'Logan', password: 'test-password' }).toString() });
  assert.equal(response.statusCode, 303);
});
test('visiting login while authenticated preserves the Auth session', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate();
  const res = await f.app.inject({ url: '/login', cookies: { pl_admin: auth.cookie } }); assert.equal(res.statusCode, 302); assert.equal(res.headers.location, '/'); assert.equal(res.headers['set-cookie'], undefined);
});
test('CSRF endpoint requires a valid cookie and never creates or replaces one', async t => {
  const f = await fixture(); t.after(() => f.app.close());
  const anonymous = await f.app.inject('/csrf'); assert.equal(anonymous.statusCode, 401); assert.equal(anonymous.headers['set-cookie'], undefined);
  const page = await f.app.inject('/login');
  const result = await f.app.inject({ url: '/csrf', cookies: { pl_admin: page.cookies[0].value } });
  assert.equal(result.statusCode, 200); assert.match(result.json().csrf, /^[a-f0-9]{64}$/);
  assert.equal(result.headers['cache-control'], 'no-store'); assert.equal(result.headers['set-cookie'], undefined); assert.ok(!result.body.includes(f.token));
});
test('stale HTML nonce is refused; current cookie nonce lets AJAX login succeed', async t => {
  const f = await fixture(); t.after(() => f.app.close());
  const oldPage = await f.app.inject('/login'); const staleCsrf = /name="csrf" value="([^"]+)"/.exec(oldPage.body)![1];
  // Un second chargement anonyme remplace le cookie, mais le formulaire affiché est ancien.
  const newPage = await f.app.inject('/login'); const cookies = { pl_admin: newPage.cookies[0].value };
  const headers = { origin, accept: 'application/json' };
  const stale = await f.app.inject({ method: 'POST', url: '/login', cookies, headers, payload: { csrf: staleCsrf, identifier: 'Logan', password: 'test-only-password' } });
  assert.equal(stale.statusCode, 403);
  const current = await f.app.inject({ url: '/csrf', cookies });
  const res = await f.app.inject({ method: 'POST', url: '/login', cookies, headers: { ...headers, 'x-csrf-token': current.json().csrf }, payload: { identifier: 'Logan', password: 'test-only-password' } });
  assert.equal(res.statusCode, 200); assert.deepEqual(res.json(), { redirect: '/' }); assert.ok(res.cookies.some(cookie => cookie.name === 'pl_admin'));
});
test('nonce from another cookie is rejected even with the AJAX header', async t => {
  const f = await fixture(); t.after(() => f.app.close());
  const first = await f.app.inject('/login'); const second = await f.app.inject('/login');
  const csrf = (await f.app.inject({ url: '/csrf', cookies: { pl_admin: first.cookies[0].value } })).json().csrf;
  const res = await f.app.inject({ method: 'POST', url: '/login', cookies: { pl_admin: second.cookies[0].value }, headers: { origin, accept: 'application/json', 'x-csrf-token': csrf }, payload: { identifier: 'Logan', password: 'test-only-password' } }); assert.equal(res.statusCode, 403);
});
test('AJAX login explicitly rejects a user and revokes its Auth session', async t => {
  const f = await fixture(); t.after(() => f.app.close()); f.state.role = 'user';
  const page = await f.app.inject('/login'); const cookies = { pl_admin: page.cookies[0].value };
  const csrf = (await f.app.inject({ url: '/csrf', cookies })).json().csrf;
  const res = await f.app.inject({ method: 'POST', url: '/login', cookies, headers: { origin, accept: 'application/json', 'x-csrf-token': csrf }, payload: { identifier: 'Logan', password: 'test-only-password' } });
  assert.equal(res.statusCode, 403); assert.equal(res.json().message, 'Accès réservé aux administrateurs.'); assert.deepEqual(f.state.logouts, [f.token]);
});
test('AJAX logout revokes Auth and returns a navigation response', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate();
  const cookies = { pl_admin: auth.cookie }; const csrf = (await f.app.inject({ url: '/csrf', cookies })).json().csrf;
  const res = await f.app.inject({ method: 'POST', url: '/logout', cookies, headers: { origin, accept: 'application/json', 'x-csrf-token': csrf }, payload: {} });
  assert.equal(res.statusCode, 200); assert.deepEqual(res.json(), { redirect: '/login' }); assert.deepEqual(f.state.logouts, [f.token]);
});
test('public login script has no credentials; foreign preflight has no CORS grant', async t => {
  const f = await fixture(); t.after(() => f.app.close());
  const script = await f.app.inject('/login.js'); assert.equal(script.statusCode, 200); assert.ok(!script.body.includes(f.token));
  const preflight = await f.app.inject({ method: 'OPTIONS', url: '/login', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-csrf-token' } }); assert.equal(preflight.headers['access-control-allow-origin'], undefined);
});
for (const path of ['/api/catalog/sets', '/api/catalog/cards?setId=base1&page=1']) {
  test(`catalogue requires admin session: ${path}`, async t => {
    const f = await fixture(); t.after(() => f.app.close()); assert.equal((await f.app.inject(path)).statusCode, 401);
    const auth = await f.authenticate(); f.state.role = 'user';
    assert.equal((await f.app.inject({ url: path, cookies: { pl_admin: auth.cookie } })).statusCode, 403);
  });
}
test('catalogue exposes fixed Core reads with validated filters and pagination', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate(); const cookies = { pl_admin: auth.cookie };
  const sets = await f.app.inject({ url: '/api/catalog/sets', cookies }); assert.equal(sets.statusCode, 200); assert.equal(sets.json().items[0].name, 'Base');
  const page = await f.app.inject({ url: '/api/catalog/cards?setId=base1&page=2&pageSize=24&name=Eevee', cookies }); assert.equal(page.statusCode, 200); assert.equal(page.json().page, 2);
  for (const query of ['', '?setId=..', '?setId=base1&page=0', '?setId=base1&pageSize=101', '?setId=base1&token=secret', '?setId=base1&page=1&page=2', '?setId=base1&name=']) {
    assert.equal((await f.app.inject({ url: '/api/catalog/cards' + query, cookies })).statusCode, 400, query);
  }
});

test('without an APK on the server, the button is disabled and download says so', async t => {
  const f = await fixture(); t.after(() => f.app.close()); const auth = await f.authenticate();
  const page = await f.app.inject({ url: '/', cookies: { pl_admin: auth.cookie } });
  assert.match(page.body, /<button class="secondary" disabled>.*APK Android/); assert.match(page.body, /Aucun APK : dossier des APK non configuré/);
  const download = await f.app.inject({ url: '/apk/download', cookies: { pl_admin: auth.cookie } });
  assert.equal(download.statusCode, 404); assert.match(download.body, /Aucun APK/);
  assert.equal((await f.app.inject({ url: '/api/apk', cookies: { pl_admin: auth.cookie } })).statusCode, 404);
});
test('admin downloads the newest production APK with its size and SHA-256', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pl-apk-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('fake apk for tests only');
  await writeFile(join(dir, 'pokeledger-1.0.0.apk'), 'older');
  await writeFile(join(dir, 'pokeledger-1.10.0.apk'), bytes);
  await writeFile(join(dir, 'pokeledger-1.2.0.apk'), 'not the newest');
  await writeFile(join(dir, 'other.apk'), 'ignored'); await writeFile(join(dir, 'pokeledger-9.9.9.apk.part'), 'ignored');
  await mkdir(join(dir, 'pokeledger-99.0.0.apk')); await writeFile(join(dir, 'pokeledger-50.0.0.apk'), '');
  const f = await fixture(dir); t.after(() => f.app.close()); const auth = await f.authenticate();
  const digest = createHash('sha256').update(bytes).digest('hex');
  const page = await f.app.inject({ url: '/', cookies: { pl_admin: auth.cookie } });
  assert.match(page.body, /href="\/apk\/download" download="pokeledger-1\.10\.0\.apk"/); assert.match(page.body, /Télécharger l’APK 1\.10\.0/);
  assert.ok(page.body.includes(`SHA-256 ${digest}`));
  const info = await f.app.inject({ url: '/api/apk', cookies: { pl_admin: auth.cookie } });
  const body = info.json() as Record<string, unknown>;
  assert.deepEqual({ ...body, modifiedAt: typeof body.modifiedAt }, { fileName: 'pokeledger-1.10.0.apk', version: '1.10.0', size: bytes.length, sha256: digest, modifiedAt: 'string' });
  assert.ok(!info.body.includes(dir));
  const download = await f.app.inject({ url: '/apk/download', cookies: { pl_admin: auth.cookie } });
  assert.equal(download.statusCode, 200); assert.deepEqual(download.rawPayload, bytes);
  assert.equal(download.headers['content-type'], 'application/vnd.android.package-archive');
  assert.equal(download.headers['content-disposition'], 'attachment; filename="pokeledger-1.10.0.apk"');
  assert.equal(download.headers['x-checksum-sha256'], digest); assert.equal(download.headers['cache-control'], 'no-store');
  assert.equal((await f.app.inject({ url: '/apk/download?file=../../etc/passwd', cookies: { pl_admin: auth.cookie } })).statusCode, 400);
});
test('anyone downloads the APK from the login page, without signing in or getting a cookie', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pl-apk-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from('public apk bytes for tests only');
  await writeFile(join(dir, 'pokeledger-1.1.0.apk'), bytes);
  const f = await fixture(dir); t.after(() => f.app.close());
  const page = await f.app.inject('/login');
  assert.match(page.body, /class="login-apk"><a class="secondary" href="\/apk\/download" download="pokeledger-1\.1\.0\.apk"/);
  assert.match(page.body, /Télécharger l’application Android 1\.1\.0/);
  const download = await f.app.inject('/apk/download');
  assert.equal(download.statusCode, 200); assert.deepEqual(download.rawPayload, bytes);
  assert.equal(download.headers['set-cookie'], undefined); assert.equal(f.state.calls, 0);
  // Le téléversement et les informations de l'APK restent réservés.
  assert.equal((await f.app.inject('/api/apk')).statusCode, 401);
  assert.equal((await f.app.inject({ method: 'POST', url: '/api/apk', payload: bytes, headers: { origin, 'content-type': 'application/vnd.android.package-archive', 'x-apk-version': '9.9.9' } })).statusCode, 401);
});
test('without an APK the login page shows no download button', async t => {
  const f = await fixture(); t.after(() => f.app.close());
  const page = await f.app.inject('/login');
  assert.doesNotMatch(page.body, /login-apk/); assert.equal((await f.app.inject('/apk/download')).statusCode, 404);
});

const apkBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('fake apk body for tests only')]);
const upload = (f: Awaited<ReturnType<typeof fixture>>, cookie: string, csrf: string, body: Buffer, version = '1.1.0', extra: Record<string, string> = {}) =>
  f.app.inject({ method: 'POST', url: '/api/apk', cookies: { pl_admin: cookie }, payload: body,
    headers: { origin, 'content-type': 'application/vnd.android.package-archive', 'x-csrf-token': csrf, 'x-apk-version': version, ...extra } });
test('admin uploads the signed APK, which replaces the previous one and is then served', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pl-apk-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'pokeledger-1.0.0.apk'), 'old');
  const f = await fixture(dir); t.after(() => f.app.close()); const auth = await f.authenticate();
  const page = await f.app.inject({ url: '/', cookies: { pl_admin: auth.cookie } });
  assert.match(page.body, /id="open-apk"/); assert.match(page.body, /id="apk-form"/);
  const res = await upload(f, auth.cookie, auth.csrf, apkBytes);
  assert.equal(res.statusCode, 201, res.body);
  assert.equal(res.json().fileName, 'pokeledger-1.1.0.apk'); assert.equal(res.json().sha256, createHash('sha256').update(apkBytes).digest('hex'));
  assert.deepEqual((await readdir(dir)).sort(), ['pokeledger-1.1.0.apk']);
  const download = await f.app.inject({ url: '/apk/download', cookies: { pl_admin: auth.cookie } });
  assert.deepEqual(download.rawPayload, apkBytes);
});
test('APK upload refuses a bad version, a non-APK file, a missing CSRF and a foreign origin', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pl-apk-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'pokeledger-1.0.0.apk'), 'kept');
  const f = await fixture(dir); t.after(() => f.app.close()); const auth = await f.authenticate();
  assert.equal((await upload(f, auth.cookie, auth.csrf, apkBytes, '1.1')).statusCode, 400);
  assert.equal((await upload(f, auth.cookie, auth.csrf, apkBytes, '../1.1.0')).statusCode, 400);
  const notApk = await upload(f, auth.cookie, auth.csrf, Buffer.from('%PDF-1.7 not an apk'));
  assert.equal(notApk.statusCode, 400); assert.match(notApk.json().message, /pas un APK/);
  assert.equal((await upload(f, auth.cookie, 'wrong', apkBytes)).statusCode, 403);
  assert.equal((await upload(f, auth.cookie, auth.csrf, apkBytes, '1.1.0', { origin: 'https://evil.example' })).statusCode, 403);
  assert.equal((await upload(f, auth.cookie, auth.csrf, apkBytes, '1.1.0', { 'content-type': 'application/octet-stream' })).statusCode, 415);
  assert.deepEqual(await readdir(dir), ['pokeledger-1.0.0.apk']);
});
test('APK upload is refused anonymously, after revocation and without a configured folder', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pl-apk-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const f = await fixture(dir); t.after(() => f.app.close());
  const anonymous = await f.app.inject({ method: 'POST', url: '/api/apk', payload: apkBytes, headers: { origin, 'content-type': 'application/vnd.android.package-archive', 'x-apk-version': '1.1.0' } });
  assert.equal(anonymous.statusCode, 401);
  const auth = await f.authenticate(); f.state.revoked = true;
  assert.equal((await upload(f, auth.cookie, auth.csrf, apkBytes)).statusCode, 401);
  assert.deepEqual(await readdir(dir), []);
  const g = await fixture(); t.after(() => g.app.close()); const other = await g.authenticate();
  assert.equal((await upload(g, other.cookie, other.csrf, apkBytes)).statusCode, 503);
  assert.doesNotMatch((await g.app.inject({ url: '/', cookies: { pl_admin: other.cookie } })).body, /id="open-apk"/);
});
