import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createApp } from '../src/server.ts';
import { createSessionCodec } from '../src/security.ts';
import { UpstreamError } from '../src/upstream.ts';
import type { ApiClient } from '../src/upstream.ts';

const origin = 'http://localhost:3002';
async function fixture() {
  const key = randomBytes(32).toString('hex');
  const state = { role: 'admin', revoked: false, outage: false, logoutFailure: false, syncError: 0, calls: 0, logouts: [] as string[] };
  const token = 'test-token-only-not-a-real-credential';
  const api: ApiClient = {
    login: async () => ({ token, expiresAt: new Date(Date.now() + 3600_000).toISOString(), user: { username: 'Logan', role: state.role } }),
    session: async () => { state.calls++; if (state.outage) throw new UpstreamError(503); if (state.revoked) throw new UpstreamError(401); if (state.role !== 'admin') throw new UpstreamError(403); return { userId: 'test-user', role: state.role }; },
    logout: async value => { if (state.logoutFailure) throw new UpstreamError(503); state.revoked = true; state.logouts.push(value); },
    startSync: async () => { if (state.syncError) throw new UpstreamError(state.syncError); return { runId: 'run-123' }; },
    getSync: async (_token, id) => { if (id !== 'run-123') throw new UpstreamError(404); return { id, mode: 'incremental', status: 'completed', counters: { cards: 23 }, error: null }; },
  };
  const app = await createApp({ origin, key, secure: false, api });
  async function authenticate() {
    const login = await app.inject('/login');
    const cookie = login.cookies[0].value;
    const csrf = /name="csrf" value="([^"]+)"/.exec(login.body)![1];
    const response = await app.inject({ method: 'POST', url: '/login', cookies: { pl_admin: cookie }, headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ identifier: 'Logan', password: 'test-only-password', csrf }).toString() });
    return { response, cookie: response.cookies.find(c => c.name === 'pl_admin')?.value ?? '', csrf: createSessionCodec(key).open(response.cookies.find(c => c.name === 'pl_admin')?.value)?.csrf ?? '' };
  }
  return { app, state, key, token, authenticate };
}
for (const path of ['/', '/docs/auth', '/docs/core', '/openapi/auth.json', '/openapi/core.json', '/assets/client.js', '/assets/swagger-ui.css', '/assets/swagger-ui-bundle.js', '/api/sync/run-123']) {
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
