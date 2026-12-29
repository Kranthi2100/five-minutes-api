import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { databaseConfig, loadConfig } from '../src/config.ts';
import { start } from './helper.ts';

let s: Awaited<ReturnType<typeof start>>, ann: string;
before(async () => { s = await start({ SIGNUPS: 'first' }); ann = await s.join('ann'); });
after(() => s.stop());
const login = (username: string, password: string, headers = {}) => s.call('POST', '/v1/session', { body: { username, password }, headers });

test('sign in, sign out, and the cookie is locked down', async () => {
  const r = await login('Ann', 'ann-correct-horse');
  const c = r.headers.get('set-cookie')!;
  assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Strict/);
  const cookie = c.split(';')[0]!;
  assert.equal((await s.call('GET', '/v1/me', { cookie })).body.username, 'ann');
  assert.ok(!JSON.stringify((await s.db.query('SELECT * FROM sessions')).rows).includes(cookie.split('=')[1]!));
  assert.equal((await s.call('DELETE', '/v1/session', { cookie })).status, 204);
  assert.equal((await s.call('GET', '/v1/me', { cookie })).status, 401, 'signed out on the server too');
});

test('only the first account can be created by default', async () => {
  assert.equal((await s.call('GET', '/v1/setup')).body.canSignUp, false);
  assert.equal((await s.call('POST', '/v1/account', { body: { username: 'eve', password: 'long-enough-password' } })).status, 403);
});

test('other websites cannot act for a signed-in user', async () => {
  for (const origin of ['https://evil.example', 'null', 'http://localhost:5173.evil.example'])
    assert.equal((await s.call('POST', '/v1/tokens', { cookie: ann, body: { name: 'x', days: 30 }, headers: { origin } })).status, 403);
  assert.equal((await login('ann', 'ann-correct-horse', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await s.call('GET', '/v1/me', { cookie: ann })).headers.get('access-control-allow-origin'), null);
});

test('malformed and oversized requests are refused', async () => {
  const cookie = ann, p = '/v1/profile';
  assert.equal((await s.call('PUT', p, { cookie, raw: '{' })).status, 400);
  assert.equal((await s.call('PUT', p, { cookie, raw: '{}', headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await s.call('PUT', p, { cookie, raw: `"${'x'.repeat(300_000)}"` })).status, 413);
  assert.equal((await s.call('GET', '/v1/nope')).status, 404);
  assert.equal((await s.call('PATCH', p, { cookie })).status, 405);
  assert.equal((await s.call('DELETE', "/v1/tokens/1' OR '1'='1", { cookie })).status, 404);
});

test('wrong passwords and unknown users look the same, then slow down', async () => {
  const a = await login('ann', 'wrong'), b = await login('nobody', 'wrong');
  assert.deepEqual([a.status, a.body], [b.status, b.body]);
  let last = 0;
  for (let i = 0; i < 8; i++) last = (await login('ann', 'wrong')).status;
  assert.equal(last, 429);
});

test('unsafe settings are refused', () => {
  assert.throws(() => loadConfig({ APP_ORIGIN: 'http://magazine.example' }), /https/);
  const d = databaseConfig({ DATABASE_URL: 'postgresql://u:p@db.example/x?sslmode=no-verify' });
  assert.deepEqual(d.ssl, { rejectUnauthorized: true }); assert.ok(!d.connectionString.includes('sslmode'));
});
