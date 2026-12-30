import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { embedded } from '../src/db.ts';
import { library } from '../src/store.ts';
import { defaults, usualOf } from '../src/validate.ts';

const file = (n: string) => readFileSync(new URL(`../migrations/${n}`, import.meta.url), 'utf8');

test('an existing library keeps its topics, issues and progress', async () => {
  const db = await embedded();
  await db.exec('CREATE TABLE schema_migrations (name text PRIMARY KEY)');
  for (const n of ['001_init.sql', '002_lock_tables.sql', '003_many_issues_a_day.sql']) await db.exec(file(n));
  const topics = [{ name: 'Paused', goal: '', active: false }, { name: 'Agents', goal: 'Build', active: true }, { name: 'SQL', goal: '', active: true }];
  const user = async (name: string, lessonsPerIssue?: number, t = topics) => {
    const id = (await db.query("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [name])).rows[0]!.id;
    if (lessonsPerIssue) await db.query('INSERT INTO preferences (user_id, data) VALUES ($1, $2::jsonb)', [id, JSON.stringify({ topics: t, lessonsPerIssue, level: 'advanced', length: 'deep', notes: 'N', timezone: 'Asia/Kolkata' })]);
    return id as string;
  };
  const one = await user('one', 1), three = await user('three', 3), none = await user('none'), empty = await user('empty', 2, []);
  const issue = (await db.query("INSERT INTO issues (user_id, date, number, inks, art, content_hash) VALUES ($1, '2026-12-29', 7, 1, 1, 'h') RETURNING id", [one])).rows[0]!.id;
  await db.query("INSERT INTO lessons (issue_id, position, topic, title, minutes, body, question, answer, read_at) VALUES ($1, 0, 'Agents', 'Loops', 2, 'B', 'Q', 'A', now())", [issue]);
  await db.exec(file('004_magazines.sql'));
  await db.query(`UPDATE magazines SET settings = settings || '{"turn": "curl"}' WHERE user_id = $1`, [one]);
  await db.query(`UPDATE magazines SET settings = settings || '{"turn": "fade"}' WHERE user_id = $1`, [three]);
  await db.exec(file('005_slide_and_saved.sql'));
  // Usual settings come from the first magazine, and every magazine looks the same as before.
  const raw = async () => (await db.query("SELECT id, user_id, settings FROM magazines ORDER BY id")).rows;
  await db.query(`INSERT INTO magazines (user_id, name, settings, created_at) VALUES ($1, 'Second', '{"template": "journal", "font": "serif", "voice": "eli5"}', now() + interval '1 day'), ($1, 'Third', '{}', now() + interval '2 days')`, [one]);
  const was = new Map((await raw()).map(m => [m.id, { ...defaults, ...m.settings }]));
  await db.exec(file('006_usual_settings.sql')); await db.exec(file('007_invites_and_backups.sql')); await db.exec(file('008_topic_schedules.sql'));
  assert.deepEqual((await library(db, one)).issues[0]!.covers, ['agents'], 'an old issue counts for every topic it was made for');
  assert.deepEqual((await db.query('SELECT id FROM users WHERE owner')).rows, [{ id: one }], 'the first account becomes the owner');
  for (const u of [one, three, none, empty]) for (const m of (await library(db, u)).magazines) assert.deepEqual(m.settings, was.get(m.id));
  const first = (await library(db, one)).magazines[0]!;
  assert.deepEqual((await library(db, one)).usual, usualOf(first.settings));
  const kept = (await raw()).filter(m => m.user_id === one).map(m => Object.keys(m.settings).filter(k => k in usualOf(defaults)).sort().join());
  assert.deepEqual(kept.sort(), ['', 'cover,font,length,level,template,voice', 'length,level'].sort());
  const turn = async (id: string) => (await library(db, id)).magazines[0]!.settings.turn;
  assert.deepEqual([await turn(one), await turn(three), await turn(none)], ['slide', 'fade', 'slide']);
  const counts = async (id: string) => (await library(db, id)).magazines[0]!.settings.categories.map(c => c.count);
  assert.deepEqual(await counts(one), [0, 1, 0]); assert.deepEqual(await counts(three), [0, 2, 1]); assert.deepEqual(await counts(none), []); assert.deepEqual(await counts(empty), []);
  const l = await library(db, one), m = l.magazines[0]!;
  assert.deepEqual([l.timezone, m.name, m.settings.level, m.settings.length, m.settings.notes, m.settings.template], ['Asia/Kolkata', 'Five Minutes', 'advanced', 'long', 'N', 'poster']);
  assert.deepEqual([l.issues[0]!.number, l.issues[0]!.magazine, l.issues[0]!.lessons[0].read], [7, m.id, true]);
  await db.close();
});
