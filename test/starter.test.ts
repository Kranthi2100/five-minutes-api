import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { everyIssue, READY } from '../src/starter.ts';
import { defaults, issue, magazine } from '../src/validate.ts';
import { lesson, start } from './helper.ts';

let s: Awaited<ReturnType<typeof start>>;
before(async () => { s = await start(); });
after(() => s.stop());
const lib = async (cookie: string) => (await s.call('GET', '/v1/library', { cookie })).body;
const add = (cookie: string) => s.call('POST', '/v1/starter', { cookie, body: {} });

test('the ready-made content passes the same checks as an AI’s, and stays short', () => {
  for (const x of everyIssue) {
    assert.deepEqual(issue({ date: '2026-01-01', title: x.title, length: x.length, art: x.art, lessons: x.lessons }).lessons, x.lessons);
    for (const l of x.lessons) assert.ok(`${l.body} ${l.question} ${l.answer}`.split(/\s+/).length <= (x.length === 'bites' ? 35 : 80), l.title);
  }
  for (const r of READY) magazine({ name: r.name, catalog: r.catalog, settings: { ...defaults, ...r.settings } });
});

test('a new library gets two magazines with an issue each, the short one first', async () => {
  const cookie = await s.join('ana'), { token } = await s.mint(cookie), r = await add(cookie), l = await lib(cookie);
  assert.equal(r.status, 200);
  assert.deepEqual(l.magazines.map((m: any) => [m.name, m.active, m.settings.length]), [['Five Minutes', true, 'short'], ['Good Habits', true, 'bites']]);
  assert.deepEqual(l.issues.map((i: any) => [i.id, i.title, i.number, i.date, i.lessons.length]), [[r.body.first, 'Three tiny habits', 1, l.today, 3], [r.body.guide, 'How Five Minutes works', 1, l.today, 6]]);
  for (const x of everyIssue.find(x => x.title === 'Three tiny habits')!.lessons) assert.ok(`${x.body} ${x.question} ${x.answer}`.trim().split(/\s+/).length <= 12, x.title);
  // Today is covered by the ready issues, so no AI has to write anything yet.
  assert.equal((await s.call('GET', '/v1/agent/brief', { token })).body.nothingDue, true);
  assert.deepEqual((await add(cookie)).body, r.body);
  assert.equal((await lib(cookie)).issues.length, 2);
});

test('an existing library keeps its issues and gets only what is missing', async () => {
  const cookie = await s.join('ben'), { token } = await s.mint(cookie), day = (await lib(cookie)).today;
  // An older guide has other words but the same title.
  for (const title of ['Mine', 'How Five Minutes works']) assert.equal((await s.call('POST', '/v1/agent/issues', { token, body: { date: day, title, lessons: [lesson({ title })] } })).status, 201);
  await add(cookie);
  let l = await lib(cookie), habits = l.magazines[1];
  assert.deepEqual(l.issues.map((i: any) => i.title).sort(), ['How Five Minutes works', 'Mine', 'Three tiny habits']);
  await s.call('PUT', `/v1/magazines/${habits.id}`, { cookie, body: { name: habits.name, active: false, settings: { ...habits.settings, notes: 'Mine' } } });
  await add(cookie); l = await lib(cookie);
  assert.deepEqual([l.magazines.length, l.magazines[1].active, l.magazines[1].settings.notes, l.issues.length], [2, true, 'Mine', 3]);
  assert.equal((await s.call('POST', '/v1/starter', { body: {} })).status, 401);
});

test('a magazine made from one topic is due today', async () => {
  const cookie = await s.join('fay'), { token } = await s.mint(cookie); await add(cookie);
  const { id } = (await s.call('POST', '/v1/magazines', { cookie, body: { name: 'Space', settings: { ...defaults, time: '00:00', categories: [{ name: 'Space', goal: '', count: 2 }] } } })).body;
  assert.deepEqual((await s.call('GET', '/v1/agent/brief', { token })).body.due.map((d: any) => d.magazine), [id]);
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
