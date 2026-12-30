import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { defaults } from '../src/validate.ts';
import { lesson, start } from './helper.ts';

let s: Awaited<ReturnType<typeof start>>, boss: string;
before(async () => { s = await start({ SIGNUPS: 'first' }); boss = await s.join('boss'); });
after(() => s.stop());
const signUp = (username: string, code?: string) => s.call('POST', '/v1/account', { body: { username, password: `${username}-correct-horse`, ...(code && { code }) } });
const cookieOf = (r: { headers: Headers }) => r.headers.get('set-cookie')!.split(';')[0]!;
const invite = async () => (await s.call('POST', '/v1/invites', { cookie: boss })).body as { id: string; code: string };
const lib = async (cookie: string) => (await s.call('GET', '/v1/library', { cookie })).body;

test('an invite opens one private account, once', async () => {
  const { code } = await invite();
  assert.ok(!JSON.stringify((await s.db.query('SELECT * FROM invites')).rows).includes(code), 'only the hash is stored');
  assert.equal((await signUp('mallory', 'inv_wrong')).status, 403);
  assert.equal((await signUp('boss', code)).status, 409);
  const both = await Promise.all([signUp('guest', code), signUp('other', code)]);
  assert.deepEqual(both.map(r => r.status).sort(), [201, 403], 'a taken name does not burn the invite, and two people cannot share it');
  const guest = cookieOf(both.find(r => r.status === 201)!), me = (await s.call('GET', '/v1/me', { cookie: guest })).body;
  assert.equal(me.owner, false);
  for (const [m, p] of [['GET', '/v1/people'], ['POST', '/v1/invites'], ['DELETE', '/v1/people/00000000-0000-0000-0000-000000000000']] as const) assert.equal((await s.call(m, p, { cookie: guest })).status, 403);
  const { people, invites } = (await s.call('GET', '/v1/people', { cookie: boss })).body;
  assert.deepEqual([people.length, people[0].me, people[1].username, invites.length], [2, true, me.username, 0]);
  assert.equal((await s.call('DELETE', `/v1/people/${people[1].id}`, { cookie: boss })).status, 204);
  assert.equal((await s.call('GET', '/v1/me', { cookie: guest })).status, 401);
  const own = (await s.db.query("SELECT id FROM users WHERE username = 'boss'")).rows[0]!.id;
  assert.equal((await s.call('DELETE', `/v1/people/${own}`, { cookie: boss })).status, 404, 'the owner cannot be removed');
});

test('cancelled and expired invites stop working', async () => {
  const a = await invite(), b = await invite();
  assert.equal((await s.call('DELETE', `/v1/invites/${a.id}`, { cookie: boss })).status, 204);
  await s.db.query("UPDATE invites SET expires_at = now() - interval '1 minute' WHERE id = $1", [b.id]);
  for (const x of [a, b]) assert.equal((await signUp('late', x.code)).status, 403);
});

test('a backup brings a library back, and running it twice adds nothing', async () => {
  const { token } = await s.mint(boss);
  let l = await lib(boss);
  const settings = { ...l.magazines[0].settings, template: 'night', voice: 'eli5', notes: 'Mine' };
  await s.call('PUT', `/v1/magazines/${l.magazines[0].id}`, { cookie: boss, body: { name: 'Five Minutes', active: true, settings } });
  await s.call('POST', '/v1/magazines', { cookie: boss, body: { name: 'Word a Day', catalog: 'word-a-day', settings: { ...defaults, length: 'bites' } } });
  l = await lib(boss);
  const push = (body: object) => s.call('POST', '/v1/agent/issues', { token, body: { date: l.today, ...body } });
  await push({ lessons: [lesson({ code: 'a < b', takeaways: ['One'], sections: [{ heading: 'H', body: 'B' }] }), lesson({ title: 'Two' })] });
  await push({ lessons: [lesson({ title: 'Later' })] });
  await push({ magazine: l.magazines[1].id, lessons: [{ kind: 'word', topic: 'W', title: 'Tsundoku', minutes: 1, body: 'Books' }] });
  const first = (await lib(boss)).issues.find((i: any) => i.lessons.length === 2);
  await s.call('POST', `/v1/issues/${first.id}/lessons/1/read`, { cookie: boss });
  await s.call('PUT', `/v1/issues/${first.id}/saved`, { cookie: boss, body: { saved: true } });
  await s.call('PUT', `/v1/issues/${first.id}/feedback`, { cookie: boss, body: { feel: 'hard', text: 'Slower' } });
  await s.call('POST', '/v1/plan', { cookie: boss, body: { magazine: l.magazines[0].id, date: '2030-01-01', lessons: [{ title: 'Next', category: 'AI' }] } });
  const file = (await s.call('POST', '/v1/backup', { cookie: boss })).body;
  assert.ok((await lib(boss)).backedUp);
  assert.ok(!/scrypt|token|hash|fm_/.test(JSON.stringify(file)));
  assert.deepEqual((await s.call('POST', '/v1/restore', { cookie: boss, body: file })).body, { added: 0, already: 3 });

  const guest = cookieOf(await signUp('newhome', (await invite()).code));
  assert.deepEqual((await s.call('POST', '/v1/restore', { cookie: guest, body: file })).body, { added: 3, already: 0 });
  assert.deepEqual((await s.call('POST', '/v1/restore', { cookie: guest, body: file })).body, { added: 0, already: 3 });
  const [was, now] = await Promise.all([lib(boss), lib(guest)]);
  const plain = (x: any) => { const n = (m: string) => x.magazines.find((y: any) => y.id === m).name; return { usual: x.usual, magazines: x.magazines.map(({ id, ...m }: any) => m), issues: x.issues.map(({ id, magazine, ...i }: any) => ({ ...i, magazine: n(magazine) })), plans: x.plans.map(({ id, magazine, ...p }: any) => ({ ...p, magazine: n(magazine) })) }; };
  assert.deepEqual(plain(now), plain(was));
  const again = (await s.call('POST', '/v1/backup', { cookie: guest })).body;
  const strip = (f: any) => f.issues.map(({ magazine, ...i }: any) => i);
  assert.deepEqual(strip(again), strip(file));
});

test('a damaged or foreign file is refused and changes nothing', async () => {
  const file = (await s.call('POST', '/v1/backup', { cookie: boss })).body, before = await lib(boss);
  const extra = { ...file.issues[0], date: '2025-01-01', number: 99 };
  for (const body of [{}, { ...file, format: 'x' }, { ...file, version: 2 }, { ...file, issues: [extra, { ...extra, magazine: '00000000-0000-0000-0000-000000000000', number: 98 }] }, { ...file, issues: [{ ...extra, lessons: [{ title: 1 }] }] }, { ...file, owner: true }])
    assert.equal((await s.call('POST', '/v1/restore', { cookie: boss, body })).status, 422);
  assert.deepEqual((await lib(boss)).issues, before.issues);
  assert.equal((await s.call('POST', '/v1/backup')).status, 401);
});
