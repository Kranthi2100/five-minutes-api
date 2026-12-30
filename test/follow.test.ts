import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { dayIn } from '../src/store.ts';
import { defaults } from '../src/validate.ts';
import { start } from './helper.ts';

let s: Awaited<ReturnType<typeof start>>, ann: string, token: string;
before(async () => { s = await start(); ann = await s.join('ann'); ({ token } = await s.mint(ann)); });
after(() => s.stop());
const lib = async () => (await s.call('GET', '/v1/library', { cookie: ann })).body;
const brief = async () => (await s.call('GET', '/v1/agent/brief', { token })).body;
const put = (m: any, x: object) => s.call('PUT', `/v1/magazines/${m.id}`, { cookie: ann, body: { name: m.name, active: m.active, settings: { ...m.settings, ...x } } });
const usual = async (x: object, everywhere: string[] = []) => s.call('PUT', '/v1/usual', { cookie: ann, body: { usual: { ...(await lib()).usual, ...x }, everywhere } });
const topic = (name: string, x = {}) => ({ name, goal: '', count: 1, ...x });

test('a magazine that does not follow the usual settings keeps its own until told otherwise', async () => {
  await s.call('POST', '/v1/magazines', { cookie: ann, body: { name: 'Two', settings: { ...defaults } } });
  let two = (await lib()).magazines[1];
  assert.equal(two.settings.follow, true);
  assert.equal((await put(two, { follow: false })).status, 204);
  await usual({ voice: 'eli5', textSize: 22 });
  let all = (await lib()).magazines;
  assert.deepEqual(all.map((m: any) => [m.settings.voice, m.settings.textSize]), [['eli5', 22], ['tutor', 18]]);
  await usual({ voice: 'mentor' }, ['voice']);
  assert.equal((await lib()).magazines[1].settings.voice, 'mentor', 'changing every magazine reaches it too');
  await usual({ voice: 'eli5' });
  two = (await lib()).magazines[1];
  assert.deepEqual([two.settings.voice, two.settings.follow], ['mentor', false], 'and it still does not follow afterwards');
  await put(two, { follow: true });
  await usual({ level: 'advanced' });
  two = (await lib()).magazines[1];
  assert.deepEqual([two.settings.level, two.settings.voice, two.settings.textSize], ['advanced', 'mentor', 18], 'following again keeps what was different');
});

test('a topic’s own way of writing reaches the AI, and the rest follows the magazine', async () => {
  const [m] = (await lib()).magazines, own = topic('Spanish', { voice: 'socratic', layout: 'quiz', level: 'advanced', language: 'Spanish', code: false });
  assert.equal((await put(m, { voice: 'tutor', categories: [topic('Plain'), own], time: '00:00' })).status, 204);
  assert.deepEqual((await lib()).magazines[0].settings.categories, [topic('Plain'), own]);
  const [plain, spanish] = (await brief()).due.find((d: any) => d.magazine === m.id).lessons;
  assert.match(plain.voice, /concise tutor/); assert.match(plain.layout, /^tutorial/); assert.deepEqual([plain.level, plain.language, plain.include], [undefined, undefined, undefined]);
  assert.match(spanish.voice, /Socratic/); assert.match(spanish.layout, /^quiz/);
  assert.deepEqual([spanish.level, spanish.language, spanish.include], ['advanced', 'Spanish', { quote: true, code: false, takeaways: true, question: true }]);
});

test('one planned lesson can differ from its topic, and suggestions survive a change of voice', async () => {
  const [m] = (await lib()).magazines;
  await s.call('POST', '/v1/agent/plan', { token, body: { magazine: m.id, date: dayIn('UTC', 1), lessons: [{ title: 'Idea', category: 'Plain' }] } });
  await put(m, { categories: m.settings.categories.map((c: any) => ({ ...c, voice: 'mentor' })) });
  assert.equal((await lib()).plans.length, 1);
  await s.call('POST', '/v1/plan', { cookie: ann, body: { magazine: m.id, date: dayIn('UTC'), lessons: [{ title: '', category: 'Spanish', notes: '', layout: 'lab' }] } });
  const [l] = (await brief()).due.find((d: any) => d.plan).lessons;
  assert.match(l.voice, /mentor/); assert.match(l.layout, /^lab/); assert.equal(l.language, 'Spanish');
  for (const bad of [{ voice: 'x' }, { level: 'x' }, { code: 'yes' }, { textSize: 18 }]) assert.equal((await put(m, { categories: [topic('A', bad)] })).status, 422);
});

test('a skipped day can go back to following its topics, but only by its owner', async () => {
  const m = (await lib()).magazines[1], bob = await s.join('bob');
  await put(m, { categories: [topic('Plain')], time: '00:00' });
  const { id } = (await s.call('POST', '/v1/plan', { cookie: ann, body: { magazine: m.id, date: dayIn('UTC'), lessons: [{ title: '', category: 'Plain', notes: '' }], skipped: true } })).body;
  const due = async () => (await brief()).due.filter((d: any) => d.magazine === m.id).length;
  assert.equal(await due(), 0);
  assert.equal((await s.call('DELETE', `/v1/plan/${id}`, { cookie: bob })).status, 404);
  assert.equal((await s.call('DELETE', `/v1/plan/${id}`, { cookie: ann })).status, 204);
  assert.equal(await due(), 1);
});
