import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { defaults, usualOf } from '../src/validate.ts';
import { lesson, start } from './helper.ts';

let s: Awaited<ReturnType<typeof start>>;
before(async () => { s = await start(); });
after(() => s.stop());
const lib = async (cookie: string) => (await s.call('GET', '/v1/library', { cookie })).body;
const put = (cookie: string, m: any, x = {}) => s.call('PUT', `/v1/magazines/${m.id}`, { cookie, body: { name: m.name, active: m.active, settings: { ...m.settings, ...x } } });

test('usual settings reach every magazine except the ones with their own', async () => {
  const cookie = await s.join('ana');
  let l = await lib(cookie);
  // With one magazine, changing it changes the usual settings.
  assert.equal((await put(cookie, l.magazines[0], { template: 'journal', font: 'serif', cover: 'framed', textSize: 20 })).status, 204);
  l = await lib(cookie);
  assert.deepEqual([l.usual.template, l.usual.textSize], ['journal', 20]);
  const add = (body: object) => s.call('POST', '/v1/magazines', { cookie, body });
  const deep = await add({ name: 'Deep End', catalog: 'deep-end', settings: { ...defaults, ...l.usual, length: 'long', template: 'poster', font: 'serif', cover: 'framed' } });
  assert.equal(deep.status, 201);
  await add({ name: 'Bites', settings: { ...defaults, ...l.usual } });
  const usual = { ...l.usual, template: 'poster', font: 'grotesk', cover: 'full', length: 'bites', voice: 'eli5' };
  assert.equal((await s.call('PUT', '/v1/usual', { cookie, body: { usual } })).status, 204);
  l = await lib(cookie);
  const see = () => l.magazines.map((m: any) => [m.settings.template, m.settings.font, m.settings.length, m.settings.voice]);
  // Deep End keeps its whole style, font included, and its length. It follows the voice.
  assert.deepEqual(see(), [['poster', 'grotesk', 'bites', 'eli5'], ['poster', 'serif', 'long', 'eli5'], ['poster', 'grotesk', 'bites', 'eli5']]);
  await s.call('PUT', '/v1/usual', { cookie, body: { usual, everywhere: ['length'] } });
  l = await lib(cookie);
  assert.deepEqual(see()[1], ['poster', 'serif', 'bites', 'eli5']);
  // Settings that belong to one magazine are never touched.
  assert.equal(l.magazines[1].name, 'Deep End');
  for (const body of [{ usual: { ...usual, days: [1] } }, { usual: { ...usual, voice: 'x' } }, { usual: {} }, { usual, everywhere: ['days'] }])
    assert.equal((await s.call('PUT', '/v1/usual', { cookie, body })).status, 422);
});

test('subscribing twice gives one magazine, and coming back keeps its settings and issues', async () => {
  const cookie = await s.join('bob'), { token } = await s.mint(cookie), body = { name: 'Word a Day', catalog: 'word-a-day', settings: { ...defaults, length: 'bites' } };
  const both = await Promise.all([1, 2].map(() => s.call('POST', '/v1/magazines', { cookie, body })));
  assert.equal(both[0]!.body.id, both[1]!.body.id);
  let l = await lib(cookie);
  assert.equal(l.magazines.length, 2);
  const m = l.magazines[1];
  assert.equal((await s.call('POST', '/v1/agent/issues', { token, body: { date: l.today, magazine: m.id, lessons: [lesson()] } })).status, 201);
  await s.call('PUT', `/v1/magazines/${m.id}`, { cookie, body: { name: m.name, active: false, settings: { ...m.settings, notes: 'Mine' } } });
  assert.ok((await s.call('GET', '/v1/agent/brief', { token })).body.due.every((d: any) => d.magazine !== m.id));
  await s.call('POST', '/v1/magazines', { cookie, body });
  l = await lib(cookie);
  assert.deepEqual([l.magazines.length, l.magazines[1].active, l.magazines[1].settings.notes, l.issues.length], [2, true, 'Mine', 1]);
  assert.equal((await s.call('POST', '/v1/magazines', { cookie, body: { ...body, catalog: '../x' } })).status, 422);
});

test('a new text size replaces older one-issue choices', async () => {
  const cookie = await s.join('cyd'), { token } = await s.mint(cookie);
  let l = await lib(cookie);
  await s.call('POST', '/v1/agent/issues', { token, body: { date: l.today, lessons: [lesson()] } });
  const id = (await lib(cookie)).issues[0].id, look = async () => (await lib(cookie)).issues[0].look;
  const set = () => s.call('PUT', `/v1/issues/${id}/look`, { cookie, body: { textSize: 14, turn: 'fade', template: 'night' } });
  await set(); await put(cookie, l.magazines[0], { textSize: 22 });
  assert.deepEqual(await look(), { turn: 'fade', template: 'night' });
  await set(); await s.call('PUT', '/v1/usual', { cookie, body: { usual: { ...usualOf(defaults), textSize: 22 }, everywhere: ['textSize', 'style'] } });
  assert.deepEqual(await look(), { turn: 'fade' });
});

test('twelve active magazines at most, and nobody can change another library', async () => {
  const cookie = await s.join('dia'), other = await s.join('eve');
  const add = () => s.call('POST', '/v1/magazines', { cookie, body: { name: 'M', settings: defaults } });
  for (let i = 0; i < 11; i++) assert.equal((await add()).status, 201);
  assert.equal((await add()).status, 409);
  let l = await lib(cookie);
  assert.equal((await put(other, l.magazines[0], { voice: 'eli5' })).status, 404);
  await put(cookie, { ...l.magazines[3], active: false });
  assert.equal((await add()).status, 201);
  assert.equal((await put(cookie, l.magazines[3])).status, 409);
  await s.call('PUT', '/v1/usual', { cookie: other, body: { usual: { ...usualOf(defaults), voice: 'eli5' }, everywhere: ['voice'] } });
  l = await lib(cookie);
  assert.ok(l.usual.voice === 'tutor' && l.magazines.every((m: any) => m.settings.voice === 'tutor'));
  assert.equal((await s.call('PUT', '/v1/usual', { body: { usual: usualOf(defaults) } })).status, 401);
});
