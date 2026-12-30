import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { costOf, mostFor } from '../src/ai.ts';
import { nameAdmin } from '../src/store.ts';
import { defaults } from '../src/validate.ts';
import { start } from './helper.ts';

const KEY = 'test-key-never-real';
type Answer = { status?: number; stop?: string; content?: unknown[]; usage?: object; wait?: number };
let s: Awaited<ReturnType<typeof start>>, fake: Server, asked: any[] = [], checks: any[] = [], verdicts: Answer[] = [], seconds: any[] = [], held: Answer[] = [], answers: Answer[] = [], boss: string;
const lesson = (x = {}) => ({ kind: 'lesson', title: 'Why bread rises', minutes: 2, body: 'Yeast makes gas.', quote: '', code: '', takeaways: [], question: '', answer: '', sections: [], ...x });
const says = (v: unknown): Answer => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] });
const uses = (name: string, input: unknown): Answer => ({ stop: 'tool_use', content: [{ type: 'tool_use', id: `t${asked.length}`, name, input }] });
const log = console.error;
before(async () => {
  console.error = () => {};
  fake = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => {
    const body = JSON.parse(b), check = !!body.output_config?.format?.schema?.properties?.verdict;
    const second = check && 'answer' in JSON.parse(body.messages[0].content);
    (second ? seconds : check ? checks : asked).push({ key: req.headers.authorization, body });
    const a = check ? { usage: { input_tokens: 0, output_tokens: 0 }, ...((second ? held : verdicts).shift() ?? says({ verdict: 'ok', kind: 'none' })) } : answers.shift() ?? { status: 500 };
    setTimeout(() => { res.writeHead(a.status ?? 200, { 'content-type': 'application/json' }); res.end(JSON.stringify(a.status ? { type: 'error', error: { type: 'x', message: 'x' } } : { id: 'm', type: 'message', role: 'assistant', model: 'x', content: a.content ?? [], stop_reason: a.stop ?? 'end_turn', usage: { input_tokens: 5000, output_tokens: 2000, ...a.usage } })); }, a.wait ?? 0);
  }); });
  await new Promise<void>(r => fake.listen(0, '127.0.0.1', r));
  s = await start({ ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, ADMIN_USERNAME: 'chief' });
  boss = await s.join('boss');
});
after(async () => { console.error = log; await s.stop(); fake.closeAllConnections(); fake.close(); });
beforeEach(() => { asked = []; answers = []; checks = []; verdicts = []; seconds = []; held = []; });
const lib = async (cookie: string) => (await s.call('GET', '/v1/library', { cookie })).body;
let n = 0, first = '';
const reader = async (count = 1) => {
  const cookie = await s.join(`reader${++n}`); first ||= cookie;
  const id = (await lib(cookie)).magazines[0].id;
  await s.call('PUT', `/v1/magazines/${id}`, { cookie, body: { name: 'Mine', active: true, settings: { ...defaults, time: '00:00', categories: [{ name: 'Food', goal: 'Cook better', count }] } } });
  return { cookie, id };
};

test('prices follow the length of the prompt', () => {
  assert.equal(costOf({ input_tokens: 8000, output_tokens: 5000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }), 3300);
  assert.equal(costOf({ input_tokens: 200_000, output_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }), 102_500);
  assert.ok(mostFor(20_000) >= costOf({ input_tokens: 20_000, output_tokens: 16_000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }));
});

test('the app writes what is due, once, and takes the real price from the credit', async () => {
  const { cookie } = await reader(2);
  assert.deepEqual((await lib(cookie)).ai, { writer: 'app', credit: 5_000_000, used: 0, on: true, due: [{ name: 'Mine', topics: ['Food'] }] });
  answers = [says({ title: 'Bread', lessons: [lesson(), lesson({ title: 'Why salt matters' })] })];
  assert.deepEqual((await s.call('POST', '/v1/write', { cookie })).body, { left: 0 });
  const l = await lib(cookie);
  assert.deepEqual(l.ai.due, []);
  assert.deepEqual([l.issues.length, l.issues[0].title, l.issues[0].lessons.map((x: any) => x.topic), l.ai.used], [1, 'Bread', ['Food', 'Food'], 1500]);
  assert.deepEqual([asked[0].key, asked[0].body.model], [`Bearer ${KEY}`, 'claude-haiku-5-5']);
  assert.deepEqual([(await s.call('POST', '/v1/write', { cookie })).body, asked.length], [{ left: 0 }, 1], 'nothing due means no call');
  assert.ok(!JSON.stringify(l).includes(KEY));
});

test('an answer that does not fit is corrected once, then given up', async () => {
  const { cookie } = await reader();
  answers = [says('not json'), says({ title: 'Bread', lessons: [lesson()] })];
  assert.equal((await s.call('POST', '/v1/write', { cookie })).status, 200);
  const b = await reader();
  answers = [says({ title: '', lessons: [] }), says({ title: '', lessons: [lesson({ body: '' })] })];
  assert.equal((await s.call('POST', '/v1/write', { cookie: b.cookie })).body.error, 'ai_unclear');
  const l = await lib(b.cookie);
  assert.deepEqual([l.issues.length, l.ai.used], [0, 3000]);
});

test('credit cannot be overspent, and failed calls are free', async () => {
  const { cookie } = await reader();
  answers = [{ status: 401 }];
  assert.equal((await s.call('POST', '/v1/chat', { cookie, body: { text: 'Hi' } })).body.error, 'ai_off');
  answers = [{ stop: 'refusal', usage: { output_tokens: 0 } }];
  assert.equal((await s.call('POST', '/v1/chat', { cookie, body: { text: 'Hi' } })).body.error, 'ai_refused');
  assert.equal((await lib(cookie)).ai.used, 500, 'only what the provider counted');
  answers = [{ ...says('Hello'), wait: 150 }];
  const both = await Promise.all([1, 2].map(() => s.call('POST', '/v1/chat', { cookie, body: { text: 'Hi' } })));
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
  await s.db.query("UPDATE users SET ai_credit = 9000 WHERE username = $1", [`reader${n}`]);
  asked = [];
  const r = await s.call('POST', '/v1/write', { cookie });
  assert.deepEqual([r.status, r.body.error, asked.length], [402, 'no_credit', 0]);
});

test('the chat answers, writes, plans and changes settings for its own reader only', async () => {
  const a = await reader(), b = await reader();
  answers = [uses('write_issue', { magazine: a.id, topic: 'Coffee', length: 'short', title: 'Coffee', lessons: [lesson({ title: 'Why coffee smells so good' })] }), says('Your lesson is ready.')];
  const r = (await s.call('POST', '/v1/chat', { cookie: a.cookie, body: { text: 'A lesson about coffee' } })).body, l = await lib(a.cookie);
  assert.deepEqual([r.text, r.did], ['Your lesson is ready.', [{ kind: 'issue', id: l.issues[0].id, label: 'Coffee' }]]);
  answers = [uses('change_magazine', { magazine: b.id, voice: 'eli5' }), says('I could not.')];
  assert.deepEqual((await s.call('POST', '/v1/chat', { cookie: a.cookie, body: { text: 'Change that one' } })).body.did, []);
  assert.equal(asked.at(-1).body.messages.at(-1).content[0].is_error, true);
  assert.equal((await lib(b.cookie)).magazines[0].settings.voice, 'tutor');
  answers = [uses('change_magazine', { magazine: a.id, voice: 'eli5', categories: [], add_topic: { name: 'Coffee', goal: 'Brew better' } }), says('Done.')];
  await s.call('POST', '/v1/chat', { cookie: a.cookie, body: { text: 'Simpler please, and add coffee' } });
  const m = (await lib(a.cookie)).magazines[0].settings;
  assert.deepEqual([m.voice, m.categories.map((c: any) => c.name)], ['eli5', ['Food', 'Coffee']]);
  const day = new Date(Date.now() + 2 * 864e5).toISOString().slice(0, 10);
  answers = [uses('plan_day', { magazine: a.id, date: day, lessons: [{ title: 'Pour over', category: 'Coffee' }] }), { status: 400 }];
  const p = (await s.call('POST', '/v1/chat', { cookie: a.cookie, body: { text: 'Plan it' } })).body;
  assert.deepEqual([p.text, p.did[0].kind], ['Done.', 'plan'], 'finished work is reported even when the last answer fails');
  assert.equal((await s.call('GET', '/v1/chat', { cookie: a.cookie })).body.length, 8);
  assert.equal((await s.call('GET', '/v1/chat', { cookie: b.cookie })).body.length, 0);
  assert.equal((await s.call('DELETE', '/v1/chat', { cookie: a.cookie })).status, 204);
  assert.equal((await s.call('GET', '/v1/chat', { cookie: a.cookie })).body.length, 0);
});

test('connecting your own AI switches the writer, and it can be switched back', async () => {
  const { cookie } = await reader();
  await s.mint(cookie);
  assert.equal((await lib(cookie)).ai.writer, 'own');
  assert.equal((await s.call('PUT', '/v1/writer', { cookie, body: { writer: 'app' } })).status, 204);
  assert.equal((await s.call('PUT', '/v1/writer', { cookie, body: { writer: 'x' } })).status, 422);
  for (const [m, p] of [['POST', '/v1/chat'], ['GET', '/v1/chat'], ['POST', '/v1/write'], ['PUT', '/v1/writer']] as const) assert.equal((await s.call(m, p)).status, 401);
});

test('only the named admin sees what the AI costs, and the total survives a removal', async () => {
  const { cookie } = await reader(), name = `reader${n}`;
  answers = [says('Hello')];
  await s.call('POST', '/v1/chat', { cookie, body: { text: 'A private question' } });
  assert.equal((await s.call('GET', '/v1/people', { cookie })).status, 403);
  const before = (await s.call('GET', '/v1/people', { cookie: boss })).body, me = before.people.find((p: any) => p.username === name);
  assert.deepEqual([before.people[0].username, before.people[0].me, me.used, me.chats, me.issues], ['boss', true, 1500, 1, 0]);
  assert.ok(!JSON.stringify(before).includes('private question'));
  await s.call('DELETE', `/v1/people/${me.id}`, { cookie: boss });
  const later = (await s.call('GET', '/v1/people', { cookie: boss })).body.total;
  assert.deepEqual([later.used, later.gone], [before.total.used, 1500]);

  assert.equal((await s.call('POST', '/v1/account', { body: { username: 'chief', password: 'chief-correct-horse' } })).status, 409, 'nobody can sign up under the admin’s name');
  assert.equal(await nameAdmin(s.db, 'nobody'), false);
  assert.equal((await s.call('GET', '/v1/people', { cookie: boss })).status, 200, 'an unknown name changes nothing');
  assert.equal(await nameAdmin(s.db, 'reader1'), true);
  assert.deepEqual([(await s.call('GET', '/v1/people', { cookie: first })).status, (await s.call('POST', '/v1/invites', { cookie: boss })).status], [200, 403]);
});

test('without a key the app’s AI is simply off', async () => {
  const t = await start(), cookie = await t.join('ann');
  assert.equal((await t.call('GET', '/v1/library', { cookie })).body.ai.on, false);
  assert.equal((await t.call('POST', '/v1/chat', { cookie, body: { text: 'Hi' } })).body.error, 'ai_off');
  await t.stop();
});
