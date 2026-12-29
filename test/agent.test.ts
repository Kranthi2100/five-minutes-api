import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { dayIn } from '../src/store.ts';
import { defaults } from '../src/validate.ts';
import { lesson, start } from './helper.ts';

let s: Awaited<ReturnType<typeof start>>, ann: string, bob: string, token: string, id: string, mag: string;
const today = dayIn('UTC'), tomorrow = dayIn('UTC', 1);
const settings = (x = {}) => ({ ...defaults, categories: [{ name: 'AI Agents', goal: 'Build one', count: 2 }, { name: 'Old', goal: '', count: 0 }], notes: 'Use Python', ...x });
const lib = async (cookie = ann) => (await s.call('GET', '/v1/library', { cookie })).body;
const brief = async (t = token) => (await s.call('GET', '/v1/agent/brief', { token: t })).body;
const push = (body: object, t = token) => s.call('POST', '/v1/agent/issues', { token: t, body });
before(async () => {
  s = await start(); ann = await s.join('ann'); bob = await s.join('bob'); ({ token, id } = await s.mint(ann));
  mag = (await lib()).magazines[0].id;
});
after(() => s.stop());

test('Claude reads the brief, publishes what is due, and the owner reads it', async () => {
  assert.match((await brief()).needsSetup, /categories/); assert.equal((await brief()).nothingDue, true);
  assert.equal((await s.call('PUT', `/v1/magazines/${mag}`, { cookie: ann, body: { name: 'Five Minutes', active: true, settings: settings() } })).status, 204);
  const b = await brief();
  assert.equal(b.due.length, 1); assert.deepEqual(b.due[0].lessons.map((l: any) => l.category), ['AI Agents', 'AI Agents']); assert.equal(b.due[0].notes, 'Use Python');
  assert.equal(b.emptyDays.length, 5);
  const body = { magazine: b.due[0].magazine, date: today, lessons: [lesson({ body: '<script>alert(1)</script>', takeaways: ['One'], sections: [{ heading: 'More', body: 'Page two' }] }), lesson({ title: 'Second' })] };
  const r = await push(body);
  assert.deepEqual([r.status, r.body.number, r.body.draft], [201, 1, false]);
  assert.equal((await push(body)).status, 200, 'same content twice is harmless');
  const more = await push({ date: today, lessons: [lesson({ title: 'Extra' })] });
  assert.deepEqual([more.status, more.body.number], [201, 2], 'a day can have several issues');
  const done = await brief();
  assert.equal(done.nothingDue, true); assert.equal(done.alreadyPublishedToday, true); assert.equal(done.alreadyCovered.length, 3);
  const all = (await lib()).issues; assert.deepEqual(all.map((i: any) => [i.number, i.lessons.length]), [[2, 1], [1, 2]]);
  const i = (await s.call('GET', `/v1/issues/${all[1].id}`, { cookie: ann })).body;
  assert.equal(i.lessons[0].body, '<script>alert(1)</script>', 'kept as plain text'); assert.deepEqual(i.lessons[0].takeaways, ['One']); assert.equal(i.lessons[0].sections[0].heading, 'More');
  assert.equal((await s.call('POST', `/v1/issues/${i.id}/lessons/0/read`, { cookie: ann })).status, 204);
  assert.equal((await s.call('PUT', `/v1/issues/${i.id}/look`, { cookie: ann, body: { template: 'night', turn: 'fade' } })).status, 204);
  assert.equal((await s.call('PUT', `/v1/issues/${i.id}/feedback`, { cookie: ann, body: { feel: 'hard', text: 'Slower' } })).status, 204);
  assert.equal((await s.call('PUT', `/v1/issues/${i.id}/saved`, { cookie: ann, body: { saved: true } })).status, 204);
  assert.equal((await s.call('PUT', `/v1/issues/${i.id}/saved`, { cookie: ann, body: { saved: 'yes' } })).status, 422);
  assert.equal((await lib()).issues[1].saved, true); assert.equal((await lib()).issues[0].saved, false);
  const now = (await lib()).issues[1]; assert.deepEqual([now.lessons[0].read, now.look, now.feel], [true, { template: 'night', turn: 'fade' }, 'hard']);
  assert.deepEqual((await brief()).recentFeedback[0], { titles: ['Tool calling', 'Second'], felt: 'too hard', comment: 'Slower' });
});

test('planned, skipped and paused days decide what is due', async () => {
  const plan = { magazine: mag, date: today, lessons: [{ title: 'WAL', category: 'Databases', voice: 'eli5' }], length: 'long', template: 'journal' };
  const made = await s.call('POST', '/v1/plan', { cookie: ann, body: plan }); assert.equal(made.status, 201);
  const d = (await brief()).due; assert.equal(d.length, 1); assert.deepEqual([d[0].plan, d[0].length, d[0].lessons[0].title], [made.body.id, 'long', 'WAL']);
  assert.equal((await push({ magazine: mag, plan: d[0].plan, date: today, lessons: [lesson({ title: 'WAL' })] })).status, 201);
  const l = await lib(); assert.deepEqual([l.issues[0].length, l.issues[0].look], ['long', { template: 'journal' }]); assert.equal(l.plans.length, 0); assert.equal((await brief()).nothingDue, true);

  const suggest = (title: string, date = tomorrow) => s.call('POST', '/v1/agent/plan', { token, body: { magazine: mag, date, lessons: [{ title, category: 'AI Agents' }] } });
  assert.equal((await suggest('Idea')).status, 204); assert.equal((await suggest('Better idea')).status, 204);
  const p = (await lib()).plans; assert.deepEqual(p.map((x: any) => [x.data.lessons[0].title, x.byOwner]), [['Better idea', false]]);
  assert.equal((await s.call('PUT', `/v1/plan/${p[0].id}`, { cookie: ann, body: { magazine: mag, date: tomorrow, lessons: [], skipped: true } })).status, 204);
  assert.equal((await suggest('Sneaky')).body.error, 'owner_planned', 'Claude cannot undo what the owner chose');
  assert.equal((await suggest('Far', '2999-01-01')).status, 422);

  await s.call('POST', '/v1/plan', { cookie: ann, body: plan });
  const goal = { title: 'Agents in 90 days', start: today, days: 90, paused: true };
  assert.equal((await s.call('PUT', '/v1/profile', { cookie: ann, body: { timezone: 'UTC', goal } })).status, 204);
  assert.equal((await brief()).nothingDue, true, 'paused means nothing is due');
  await s.call('PUT', '/v1/profile', { cookie: ann, body: { timezone: 'UTC', goal: { ...goal, paused: false } } });
  assert.equal((await brief()).due.length, 1);
});

test('drafts wait for the owner', async () => {
  const m = (await s.call('POST', '/v1/magazines', { cookie: ann, body: { name: 'Snacks', settings: settings({ length: 'bites', review: true, template: 'cards' }) } })).body.id;
  const bites = [{ kind: 'question', topic: 'Language', minutes: 1, question: 'Why Q?', answer: 'French.' }, { kind: 'code', topic: 'Shell', title: 'Ports', minutes: 1, code: 'lsof -ti :3000' }, { kind: 'quote', topic: 'History', title: 'Saint-Exupery', minutes: 1, quote: 'Nothing left to take away' }];
  const r = await push({ magazine: m, date: today, title: 'Tuesday Bites', lessons: bites });
  assert.deepEqual([r.status, r.body.number, r.body.draft], [201, 1, true], 'numbers count per magazine');
  const i = (await lib()).issues.find((x: any) => x.magazine === m); assert.deepEqual([i.draft, i.length, i.title], [true, 'bites', 'Tuesday Bites']);
  assert.equal((await s.call('POST', `/v1/issues/${i.id}/publish`, { cookie: ann })).status, 204);
  assert.equal((await lib()).issues.find((x: any) => x.id === i.id).draft, false);
  assert.equal((await push({ magazine: m, date: today, lessons: [{ kind: 'code', topic: 'Shell', title: 'Empty', minutes: 1 }] })).status, 422);
});

test('requests reach Claude and come back answered', async () => {
  assert.equal((await s.call('POST', '/v1/requests', { cookie: ann, body: { text: 'More on retries' } })).status, 204);
  const r = (await brief()).requests; assert.equal(r[0].text, 'More on retries');
  assert.equal((await s.call('POST', `/v1/agent/requests/${r[0].id}/done`, { token, body: { reply: 'Planned for Friday' } })).status, 204);
  assert.deepEqual((await brief()).requests, []); assert.equal((await lib()).requests[0].reply, 'Planned for Friday');
});

test('past issues can be imported with their numbers, and numbers stay unique', async () => {
  assert.equal((await push({ date: '2026-06-07', number: 50, lessons: [lesson()] })).status, 201);
  assert.equal((await push({ date: '2026-06-08', number: 50, lessons: [lesson()] })).body.error, 'number_taken');
  const r = await Promise.all(['2026-06-09', '2026-06-10'].map(date => push({ date, lessons: [lesson()] })));
  assert.deepEqual(r.map(x => x.body.number).sort(), [51, 52]);
});

test('a token opens only the agent routes', async () => {
  const i = (await lib()).issues[0].id;
  for (const [m, p] of [['GET', '/v1/tokens'], ['POST', '/v1/tokens'], ['GET', '/v1/library'], ['PUT', '/v1/profile'], ['POST', '/v1/magazines'], ['PUT', `/v1/magazines/${mag}`], ['POST', '/v1/plan'], ['GET', `/v1/issues/${i}`], ['DELETE', `/v1/issues/${i}`], ['POST', `/v1/issues/${i}/publish`], ['GET', '/v1/me']] as const)
    assert.equal((await s.call(m, p, { token, headers: { origin: 'http://localhost:5173' } })).status, 401, `${m} ${p}`);
  assert.equal((await s.call('GET', '/v1/agent/brief', { cookie: ann })).status, 401, 'a browser session is not a token');
});

test('one user can never reach another user\'s data', async () => {
  await s.call('POST', '/v1/requests', { cookie: ann, body: { text: 'Mine' } });
  const mine = await lib(), i = mine.issues[0].id, theirs = await lib(bob), t = (await s.mint(bob)).token;
  assert.deepEqual([theirs.issues, theirs.plans, theirs.requests, theirs.magazines.length], [[], [], [], 1]);
  const m = { name: 'x', active: true, settings: settings() }, plan = { magazine: mag, date: today, lessons: [{ title: 'x', category: 'x' }] };
  for (const [method, path, body] of [['GET', `/v1/issues/${i}`], ['DELETE', `/v1/issues/${i}`], ['POST', `/v1/issues/${i}/publish`], ['POST', `/v1/issues/${i}/lessons/0/read`], ['PUT', `/v1/issues/${i}/look`, {}], ['PUT', `/v1/issues/${i}/saved`, { saved: true }], ['PUT', `/v1/issues/${i}/feedback`, { feel: 'easy', text: '' }],
    ['PUT', `/v1/magazines/${mag}`, m], ['POST', '/v1/plan', plan], ['PUT', `/v1/plan/${mine.plans[0].id}`, { ...plan, magazine: theirs.magazines[0].id }], ['DELETE', `/v1/requests/${mine.requests[0].id}`], ['DELETE', `/v1/tokens/${id}`]] as const)
    assert.equal((await s.call(method, path, { cookie: bob, body })).status, 404, `${method} ${path}`);
  assert.equal((await push({ magazine: mag, date: today, lessons: [lesson()] }, t)).status, 404);
  assert.equal((await s.call('POST', '/v1/agent/plan', { token: t, body: { ...plan, date: tomorrow } })).status, 404);
  assert.equal((await s.call('POST', `/v1/agent/requests/${mine.requests[0].id}/done`, { token: t, body: { reply: 'x' } })).status, 404);
  assert.deepEqual((await brief(t)).alreadyCovered, []);
});

test('bad content is refused with a useful message', async () => {
  const put = (body: object, d = '2026-01-01') => s.call('POST', '/v1/agent/issues', { token, body: Array.isArray(body) ? body : { date: d, ...body } });
  for (const [body, why] of [[{ lessons: [] }, 'lessons'], [{ lessons: Array(13).fill(lesson()) }, 'lessons'], [{ lessons: [lesson({ title: 'x'.repeat(91) })] }, 'title'], [{ lessons: [lesson({ html: 'x' })] }, 'html'], [{ lessons: [lesson({ body: 'a\u0000b' })] }, 'body'], [{ lessons: [lesson()], user_id: 'x' }, 'user_id'], [{ lessons: [lesson()], magazine: "' OR 1=1" }, 'magazine'], [[], 'issue']] as const) {
    const r = await put(body); assert.equal(r.status, 422); assert.match(r.body.message, new RegExp(why));
  }
  for (const d of ['2026-02-30', '2999-01-01', 'today']) assert.equal((await put({ lessons: [lesson()] }, d)).status, 422, d);
  assert.equal((await s.call('PUT', `/v1/magazines/${mag}`, { cookie: ann, body: { name: 'x', active: true, settings: { ...settings(), time: '25:00' } } })).status, 422);
});

test('revoked and expired tokens stop working at once, and only hashes are stored', async () => {
  const a = await s.mint(ann), b = await s.mint(ann);
  assert.ok(!JSON.stringify((await s.db.query('SELECT * FROM tokens')).rows).includes(a.token));
  assert.ok(!JSON.stringify((await s.call('GET', '/v1/tokens', { cookie: ann })).body).includes(a.token), 'shown once only');
  assert.equal((await s.call('DELETE', `/v1/tokens/${a.id}`, { cookie: ann })).status, 204);
  await s.db.query("UPDATE tokens SET expires_at = now() - interval '1 second' WHERE id = $1", [b.id]);
  for (const t of [a.token, b.token, 'fm_' + 'A'.repeat(43), 'nope']) assert.equal((await s.call('GET', '/v1/agent/brief', { token: t })).status, 401);
});
