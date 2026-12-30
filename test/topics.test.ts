import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { dayIn } from '../src/store.ts';
import { defaults } from '../src/validate.ts';
import { lesson, start } from './helper.ts';

let s: Awaited<ReturnType<typeof start>>, ann: string, token: string, mag: string;
before(async () => { s = await start(); ann = await s.join('ann'); ({ token } = await s.mint(ann)); mag = (await lib()).magazines[0].id; });
after(() => s.stop());
const today = dayIn('UTC'), tomorrow = dayIn('UTC', 1), day = new Date().getUTCDay();
const lib = async () => (await s.call('GET', '/v1/library', { cookie: ann })).body;
const brief = async () => (await s.call('GET', '/v1/agent/brief', { token })).body;
const push = (body: object) => s.call('POST', '/v1/agent/issues', { token, body: { magazine: mag, date: today, ...body } });
const save = (categories: object[], x = {}) => s.call('PUT', `/v1/magazines/${mag}`, { cookie: ann, body: { name: 'M', active: true, settings: { ...defaults, time: '00:00', categories, ...x } } });
const topic = (name: string, x = {}) => ({ name, goal: '', count: 1, ...x });
const suggest = (date: string, lessons: object[]) => s.call('POST', '/v1/agent/plan', { token, body: { magazine: mag, date, lessons } });

test('a topic added after today’s issue is due at once, and Claude’s old ideas make room for it', async () => {
  await save([topic('History')]);
  await push({ slot: '00:00', lessons: [lesson({ topic: 'World history' })] });
  assert.equal((await brief()).nothingDue, true, 'the slot counts even when Claude words the topic differently');
  await suggest(tomorrow, [{ title: 'Rome', category: 'History' }]);
  await s.call('POST', '/v1/plan', { cookie: ann, body: { magazine: mag, date: '2030-01-01', lessons: [{ title: 'Mine', category: 'History' }] } });
  assert.equal((await save([topic('History'), topic('Web security')])).status, 204);
  const b = await brief();
  assert.deepEqual(b.due.map((d: any) => d.lessons.map((l: any) => l.category)), [['Web security']]);
  assert.deepEqual((await lib()).plans.map((p: any) => p.data.lessons[0].title), ['Mine'], 'the owner’s own plan stays');
  assert.deepEqual(b.emptyDays[0].topics.map((t: any) => t.category), ['History', 'Web security']);
  await push({ slot: '00:00', lessons: [lesson({ topic: 'Web security' })] });
  assert.equal((await brief()).nothingDue, true);
});

test('topics with their own days and times become their own issues, which wait for their time', async () => {
  await s.db.query('DELETE FROM issues'); await s.db.query('DELETE FROM plans');
  await save([topic('A'), topic('B', { time: '23:59' }), topic('C', { time: '23:59' }), topic('D', { days: [(day + 1) % 7] })]);
  let b = await brief();
  assert.deepEqual(b.due.map((d: any) => [d.slot, d.lessons.map((l: any) => l.category).join()]), [['00:00', 'A'], ['23:59', 'B,C']]);
  assert.ok(b.emptyDays[0].topics.some((t: any) => t.category === 'D'));
  await push({ slot: '23:59', lessons: [lesson({ topic: 'B' }), lesson({ topic: 'C' })] });
  let l = await lib();
  assert.deepEqual([l.issues.length, l.arriving.length, l.arriving[0].arrives.slice(0, 16)], [0, 1, `${today}T23:59`]);
  b = await brief(); assert.deepEqual(b.due.map((d: any) => d.slot), ['00:00'], 'a waiting issue is not written twice');
  await push({ slot: '00:00', lessons: [lesson({ topic: 'A' })] });
  l = await lib(); assert.deepEqual([l.issues.length, (await brief()).nothingDue], [1, true]);
  await s.db.query("UPDATE issues SET arrives_at = now() - interval '1 second'");
  l = await lib(); assert.deepEqual([l.issues.length, l.arriving.length], [2, 0]);
});

test('the time follows the reader’s clock', async () => {
  await s.db.query('DELETE FROM issues');
  await s.call('PUT', '/v1/profile', { cookie: ann, body: { timezone: 'Asia/Kolkata', goal: null } });
  await push({ date: dayIn('Asia/Kolkata', 1), slot: '06:15', lessons: [lesson({ topic: 'A' })] });
  assert.equal((await lib()).arriving[0].arrives.slice(11, 16), '00:45');
  await s.call('PUT', '/v1/profile', { cookie: ann, body: { timezone: 'UTC', goal: null } });
});

test('a planned day is split by time without losing its titles', async () => {
  await s.db.query('DELETE FROM issues');
  await suggest(today, [{ title: 'One', category: 'A' }, { title: 'Two', category: 'B' }]);
  const due = (await brief()).due; assert.deepEqual(due.map((d: any) => [d.slot, d.lessons[0].title]), [['00:00', 'One'], ['23:59', 'Two']]);
  await push({ plan: due[0].plan, slot: '00:00', lessons: [lesson({ topic: 'A' })] });
  assert.deepEqual((await brief()).due.map((d: any) => [d.slot, d.lessons[0].title]), [['23:59', 'Two']]);
  await push({ plan: due[0].plan, slot: '23:59', lessons: [lesson({ topic: 'B' })] });
  assert.deepEqual([(await lib()).plans.length, (await brief()).nothingDue], [0, true]);
});

test('drafts to review show at once, and bad schedules are refused', async () => {
  await s.db.query('DELETE FROM issues');
  await save([topic('A', { time: '23:59' })], { review: true });
  await push({ slot: '23:59', lessons: [lesson({ topic: 'A' })] });
  assert.equal((await lib()).issues[0].draft, true);
  for (const c of [[topic('A'), topic('a')], [topic('A', { time: '24:00' })], [topic('A', { days: [7] })], [topic('A', { count: 6 }), topic('B', { count: 6 }), topic('C')]]) assert.equal((await save(c)).status, 422);
  assert.equal((await save([topic('A', { count: 6 }), topic('B', { count: 6 }), topic('C', { time: '18:20' })])).status, 204);
  assert.equal((await push({ slot: 'soon', lessons: [lesson()] })).status, 422);
});
