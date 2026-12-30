import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { databaseConfig, loadConfig } from '../src/config.ts';
import { start } from './helper.ts';

const CODE = 'a-long-random-setup-code', ORIGIN = 'https://app.example';

test('online, only someone with the setup code can claim the library', async () => {
  assert.throws(() => loadConfig({ APP_ORIGIN: ORIGIN }), /SETUP_CODE/);
  const s = await start({ APP_ORIGIN: ORIGIN, SIGNUPS: 'first', SETUP_CODE: CODE }), headers = { origin: ORIGIN };
  const join = (code?: string) => s.call('POST', '/v1/account', { headers, body: { username: 'ann', password: 'ann-correct-horse', ...(code && { code }) } });
  assert.deepEqual((await s.call('GET', '/v1/setup')).body, { canSignUp: true, needsCode: true });
  for (const c of [undefined, 'wrong']) assert.equal((await join(c)).status, 403);
  const ok = await join(CODE);
  assert.equal(ok.status, 201);
  assert.match(ok.headers.get('set-cookie')!, /^__Host-fm_session=.*HttpOnly; SameSite=Strict.*Secure/);
  assert.match(ok.headers.get('strict-transport-security')!, /max-age/);
  assert.equal((await join(CODE)).status, 403);
  await s.stop();
});

test('limits follow the visitor address the host reports, not one a visitor can invent', async () => {
  const s = await start({ CLIENT_IP_HEADER: 'fly-client-ip' });
  const tryIt = (n: number, ip: string) => s.call('POST', '/v1/session', { headers: { 'fly-client-ip': ip, 'x-forwarded-for': `10.0.0.${n}` }, body: { username: 'nobody', password: 'x' } });
  let last = 0;
  for (let n = 0; n < 9; n++) last = (await tryIt(n, `2001:db8:1:2::${n}`)).status;
  assert.equal(last, 429);
  assert.equal((await tryIt(1, '203.0.113.9')).status, 401);
  await s.stop();
});

test('serves only the built app, never other files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fm-')), dir = join(root, 'web');
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '"home"'); writeFileSync(join(dir, 'assets', 'a.js'), '"js"'); writeFileSync(join(dir, 'assets', 'p.jpg'), '"pic"'); writeFileSync(join(dir, '.env'), '"no"'); writeFileSync(join(root, 'secret.js'), '"no"'); writeFileSync(join(dir, 'landing.html'), '"hello"');
  const s = await start({ WEB_DIR: dir });
  const home = await s.call('GET', '/');
  assert.equal(home.body, 'home');
  assert.match(home.headers.get('content-security-policy')!, /script-src 'self'.*frame-ancestors 'none'/);
  assert.equal((await s.call('GET', '/assets/a.js')).status, 200);
  assert.equal((await s.call('GET', '/assets/p.jpg')).headers.get('content-type'), 'image/jpeg');
  for (const p of ['/.env', '/%2e%2e/secret.js', '/assets/..%2f..%2fsecret.js', '/assets']) assert.equal((await s.call('GET', p)).status, 404, p);
  for (const p of ['/landing', '/landing.html']) { const r = await s.call('GET', p); assert.deepEqual([r.status, r.body], [200, 'hello'], p); }
  assert.equal((await s.call('GET', '/index')).status, 404, 'the app itself keeps one address');
  await s.stop(); rmSync(root, { recursive: true });
});

test('database certificates can be skipped only on a private address', () => {
  const url = (h: string) => `postgresql://u:p@${h}/db`;
  assert.throws(() => databaseConfig({ DATABASE_URL: url('db.example.com'), DATABASE_PRIVATE: '1' }), /private/);
  assert.throws(() => databaseConfig({ DATABASE_URL: url('flympg.net.evil.com'), DATABASE_PRIVATE: '1' }), /private/);
  assert.equal(databaseConfig({ DATABASE_URL: url('direct.abc.flympg.net'), DATABASE_PRIVATE: '1' }).ssl, false);
  assert.notEqual(databaseConfig({ DATABASE_URL: url('db.example.com') }).ssl, false);
});
