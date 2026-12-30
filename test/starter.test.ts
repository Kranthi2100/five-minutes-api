import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everyIssue, READY } from '../src/starter.ts';
import { defaults, issue, magazine } from '../src/validate.ts';
import { lesson, start } from './helper.ts';

let s: Awaited<ReturnType<typeof start>>;
before(async () => { s = await start(); });
after(() => s.stop());
const lib = async (cookie: string) => (await s.call('GET', '/v1/library', { cookie })).body;
const ago = (d: string, n: number) => new Date(Date.parse(d) - n * 86_400_000).toISOString().slice(0, 10);
const add = (cookie: string) => s.call('POST', '/v1/starter', { cookie, body: {} });

test('the ready-made content passes the same checks as an AI’s, and stays short', () => {
  for (const x of everyIssue) {
    assert.deepEqual(issue({ date: '2026-01-01', title: x.title, length: x.length, art: x.art, lessons: x.lessons }).lessons, x.lessons);
    for (const l of x.lessons) assert.ok(`${l.body} ${l.question} ${l.answer}`.split(/\s+/).length <= (x.length === 'bites' ? 35 : 80), l.title);
  }
  for (const r of READY) magazine({ name: r.name, catalog: r.catalog, settings: { ...defaults, ...r.settings } });
});

test('a new library gets three magazines, each with an issue to read, guide first', async () => {
  const cookie = await s.join('ana'), { token } = await s.mint(cookie), r = await add(cookie), l = await lib(cookie);
  assert.equal(r.status, 200);
  assert.deepEqual(l.magazines.map((m: any) => [m.name, m.active]), [['Five Minutes', true], ['Science Shorts', true], ['Good Habits', true]]);
  assert.deepEqual(l.issues.map((i: any) => [i.title, i.number, i.date]), [
    ['How Five Minutes works', 1, l.today], ['Why the sky is blue', 3, l.today], ['Three small wins', 3, l.today],
    ['Why ice floats', 2, ago(l.today, 1)], ['Three gentle nudges', 2, ago(l.today, 1)], ['Why onions make you cry', 1, ago(l.today, 2)], ['Three easy resets', 1, ago(l.today, 2)]]);
  assert.equal(l.issues[0].id, r.body.guide);
  assert.deepEqual([l.magazines[1].settings.template, l.magazines[2].settings.length, l.magazines[2].settings.turn], ['journal', 'bites', 'flipboard']);
  // Today is covered by the ready issues, so no AI has to write anything yet.
  assert.equal((await s.call('GET', '/v1/agent/brief', { token })).body.nothingDue, true);
  assert.deepEqual((await add(cookie)).body, r.body);
  assert.equal((await lib(cookie)).issues.length, 7);
});

test('an existing library keeps its issues and gets only what is missing', async () => {
  const cookie = await s.join('ben'), { token } = await s.mint(cookie), day = (await lib(cookie)).today;
  assert.equal((await s.call('POST', '/v1/agent/issues', { token, body: { date: day, title: 'Mine', lessons: [lesson()] } })).status, 201);
  await add(cookie);
  let l = await lib(cookie), science = l.magazines[1];
  assert.deepEqual(l.issues.filter((i: any) => i.date === l.today).map((i: any) => i.title).sort(), ['How Five Minutes works', 'Mine', 'Three small wins', 'Why the sky is blue']);
  assert.equal(l.issues.find((i: any) => i.title === 'How Five Minutes works').number, 2);
  await s.call('PUT', `/v1/magazines/${science.id}`, { cookie, body: { name: science.name, active: false, settings: { ...science.settings, notes: 'Mine' } } });
  await add(cookie); l = await lib(cookie);
  assert.deepEqual([l.magazines.length, l.magazines[1].active, l.magazines[1].settings.notes, l.issues.length], [3, true, 'Mine', 8]);
  assert.equal((await s.call('POST', '/v1/starter', { body: {} })).status, 401);
});

test('a backup still restores fully into a new library that has the starter issues', async () => {
  const cookie = await s.join('cara'), { token } = await s.mint(cookie), m = (await lib(cookie)).magazines[0];
  await s.call('PUT', `/v1/magazines/${m.id}`, { cookie, body: { name: m.name, active: true, settings: { ...m.settings, notes: 'Keep me' } } });
  for (const n of [1, 2]) await s.call('POST', '/v1/agent/issues', { token, body: { date: '2026-01-0' + n, title: `Old ${n}`, lessons: [lesson({ title: `L${n}` })] } });
  const file = (await s.call('POST', '/v1/backup', { cookie })).body, fresh = await s.join('dan');
  await add(fresh);
  assert.deepEqual((await s.call('POST', '/v1/restore', { cookie: fresh, body: file })).body, { added: 2, already: 0 });
  const l = await lib(fresh);
  assert.deepEqual(l.issues.map((i: any) => [i.title, i.number]), [['Old 2', 2], ['Old 1', 1]]);
  assert.equal(l.magazines[0].settings.notes, 'Keep me');
});

test('a magazine from the list comes with ready issues once, and one of your own stays empty', async () => {
  const cookie = await s.join('eve'), make = (name: string, catalog?: string) => s.call('POST', '/v1/magazines', { cookie, body: { name, ...(catalog && { catalog }), settings: defaults } });
  const { id } = (await make('History Bites', 'history-bites')).body; await make('Mine');
  let l = await lib(cookie); assert.deepEqual(l.issues.map((i: any) => [i.title, i.number, i.magazine]), [['The great molasses flood', 2, id], ['The war the birds won', 1, id]]);
  await s.call('DELETE', `/v1/issues/${l.issues[1].id}`, { cookie }); await make('History Bites', 'history-bites');
  l = await lib(cookie); assert.equal(l.issues.length, 1);
});
