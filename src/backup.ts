import { randomUUID } from 'node:crypto';
import type { Db, Row } from './db.ts';
import { sha256 } from './secrets.ts';
import { readyHashes } from './starter.ts';
import { dayIn, getProfile, getUsual, listMagazines, listPlans, lockUser, MAX_ACTIVE, storeUsual } from './store.ts';
import { date, HttpError, id, int, issue, list, look, magazine, object, oneOf, ownOnly, plan, profile, text, usual, type Lesson } from './validate.ts';

const FORMAT = 'five-minutes-backup';
const issuesOf = `SELECT i.id, i.magazine_id AS magazine, i.date::text AS date, i.number, i.title, i.length, i.draft, i.look, i.feel, i.feedback, i.saved, i.inks, i.art,
  (SELECT jsonb_agg(jsonb_build_object('kind', l.kind, 'topic', l.topic, 'title', l.title, 'minutes', l.minutes, 'body', l.body, 'quote', l.quote, 'code', l.code, 'question', l.question, 'answer', l.answer,
    'takeaways', l.takeaways, 'sections', l.sections, 'read', l.read_at IS NOT NULL) ORDER BY l.position) FROM lessons l WHERE l.issue_id = i.id) AS lessons
  FROM issues i WHERE i.user_id = $1 ORDER BY i.date, i.created_at, i.id`;

/** Everything the reader made or received. Never passwords, tokens or sessions. */
export async function exportLibrary(db: Db, userId: string) {
  const [{ timezone, goal }, shared, magazines, issues, plans] = await Promise.all([getProfile(db, userId), getUsual(db, userId), listMagazines(db, userId), db.query(issuesOf, [userId]), listPlans(db, userId)]);
  await db.query('UPDATE users SET backed_up_at = now() WHERE id = $1', [userId]);
  return { format: FORMAT, version: 1, day: dayIn(timezone), timezone, goal, usual: shared, magazines, issues: issues.rows.map(({ id: _, ...x }) => x), plans: plans.map(({ id: _, ...p }) => p) };
}

const yes = (v: unknown) => v === true;
function read(v: unknown) {
  const o = object(v, 'backup', ['format', 'version', 'day', 'timezone', 'goal', 'usual', 'magazines', 'issues', 'plans']);
  if (o.format !== FORMAT || o.version !== 1) throw new HttpError(422, 'invalid', 'This is not a Five Minutes backup');
  return {
    profile: profile({ timezone: o.timezone, goal: o.goal }), usual: usual({ usual: o.usual }).usual,
    magazines: list(o.magazines, 'magazines', 1, 50).map(m => { const { id: key, ...rest } = object(m, 'magazine', ['id', 'name', 'active', 'catalog', 'settings']); return { key: id(key, 'magazine.id'), ...magazine(rest) }; }),
    issues: list(o.issues, 'issues', 0, 5000).map(x => {
      const { draft, look: own, feel, feedback, saved, ...rest } = object(x, 'issue', ['magazine', 'date', 'number', 'title', 'length', 'draft', 'look', 'feel', 'feedback', 'saved', 'inks', 'art', 'lessons']);
      const done: boolean[] = [], lessons = list(rest.lessons, 'lessons', 1, 12).map(l => { const { read: r, ...keep } = { ...(l as Row) }; done.push(yes(r)); return keep; });
      const i = issue({ ...rest, lessons });
      return { ...i, magazine: id(i.magazine, 'magazine'), number: int(i.number, 'number', 1, 1_000_000), inks: int(i.inks, 'inks', 0, 5), art: int(i.art, 'art', 0, 5), length: i.length ?? 'short', done, draft: yes(draft), saved: yes(saved), look: look(own ?? {}), feel: feel === null || feel === undefined ? null : oneOf(feel, 'feel', ['easy', 'right', 'hard']), feedback: text(feedback, 'feedback', 1000, 0) };
    }),
    plans: list(o.plans, 'plans', 0, 200).map(p => { const { status, byOwner, data, magazine: m, date: d } = object(p, 'plan', ['magazine', 'date', 'status', 'byOwner', 'data']); return { ...plan({ magazine: m, date: d, skipped: status === 'skipped', ...object(data, 'data', ['lessons', 'length', 'template']) }, true), byOwner: yes(byOwner) }; }),
  };
}

const same = (date: string, number: number, titles: string[]) => JSON.stringify([date, number, titles]);

/** Adds what is missing. It never changes or removes an issue the reader got, so it is safe to run twice. In a new library, the backup takes the place of the issues that came with the app. */
export async function importLibrary(db: Db, userId: string, body: unknown) {
  const b = read(body);
  return db.tx(async q => {
    await lockUser(q, userId);
    const all = (await q.query("SELECT magazine_id AS magazine, date::text AS date, number, content_hash AS hash, (SELECT jsonb_agg(l.title ORDER BY l.position) FROM lessons l WHERE l.issue_id = i.id) AS titles FROM issues i WHERE user_id = $1", [userId])).rows;
    const fresh = all.every(h => readyHashes.includes(h.hash)), swap = fresh && b.issues.length > 0, heads = swap ? [] : all, old = await listMagazines(q, userId), shared = fresh ? b.usual : await getUsual(q, userId);
    if (swap) await q.query('DELETE FROM issues WHERE user_id = $1 AND content_hash = ANY($2::text[])', [userId, readyHashes]);
    if (fresh) {
      await storeUsual(q, userId, shared);
      await q.query('INSERT INTO preferences (user_id, data) VALUES ($1, $2::jsonb) ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = now()', [userId, JSON.stringify(b.profile)]);
    }
    const home = new Map<string, string>();
    let active = old.filter(m => m.active).length, total = old.length;
    for (const m of b.magazines) {
      const taken = new Set(home.values()), free = old.filter(x => !taken.has(x.id));
      const hit = free.find(x => x.id === m.key) ?? free.find(x => m.catalog && x.catalog === m.catalog) ?? free.find(x => !x.catalog && !m.catalog && x.name === m.name), own = JSON.stringify(ownOnly(m.settings, shared));
      if (hit) {
        home.set(m.key, hit.id);
        // A magazine with no issues of its own yet is a starting one, so it takes the settings from the backup.
        if (fresh) await q.query('UPDATE magazines SET settings = $2::jsonb WHERE id = $1', [hit.id, own]);
        continue;
      }
      if (++total > 50) throw new HttpError(409, 'too_many', 'That would be more than 50 magazines');
      const on = m.active && active < MAX_ACTIVE;
      if (on) active++;
      home.set(m.key, (await q.query("INSERT INTO magazines (user_id, name, active, catalog, settings, created_at) VALUES ($1, $2, $3, $4, $5::jsonb, now() + $6 * interval '1 millisecond') RETURNING id", [userId, m.name, on, m.catalog, own, total])).rows[0]!.id);
    }
    const at = (key: string) => { const m = home.get(key); if (!m) throw new HttpError(422, 'invalid', 'The backup has an issue without its magazine'); return m; };
    const have = new Map<string, { numbers: Set<number>; seen: Set<string> }>();
    const shelf = (m: string) => have.get(m) ?? (have.set(m, { numbers: new Set(), seen: new Set() }), have.get(m)!);
    for (const h of heads) { const s = shelf(h.magazine); s.numbers.add(h.number); s.seen.add(`${h.date} ${h.hash}`).add(same(h.date, h.number, h.titles)); }
    const issues: object[] = [], lessons: object[] = [];
    for (const [n, x] of b.issues.entries()) {
      const m = at(x.magazine), s = shelf(m), hash = sha256(JSON.stringify(x.lessons)), print = same(x.date, x.number, x.lessons.map(l => l.title));
      if (s.seen.has(`${x.date} ${hash}`) || s.seen.has(print)) continue;
      const number = s.numbers.has(x.number) ? Math.max(...s.numbers) + 1 : x.number, key = randomUUID();
      s.numbers.add(number); s.seen.add(`${x.date} ${hash}`).add(print);
      issues.push({ id: key, magazine: m, date: x.date, number, title: x.title, length: x.length, draft: x.draft, look: x.look, feel: x.feel, feedback: x.feedback, saved: x.saved, inks: x.inks, art: x.art, hash, n });
      x.lessons.forEach((l: Lesson, position) => lessons.push({ issue: key, position, ...l, read: x.done[position] }));
    }
    await q.query(`INSERT INTO issues (id, user_id, magazine_id, date, number, title, length, draft, look, feel, feedback, saved, inks, art, content_hash, created_at)
      SELECT id, $1, magazine, date, number, title, length, draft, look, feel, feedback, saved, inks, art, hash, now() + n * interval '1 millisecond'
      FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, magazine uuid, date date, number int, title text, length text, draft boolean, look jsonb, feel text, feedback text, saved boolean, inks smallint, art smallint, hash text, n int)`, [userId, JSON.stringify(issues)]);
    await q.query(`INSERT INTO lessons (issue_id, position, kind, topic, title, minutes, body, quote, code, question, answer, takeaways, sections, read_at)
      SELECT issue, position, kind, topic, title, minutes, body, quote, code, question, answer, takeaways, sections, CASE WHEN read THEN now() END
      FROM jsonb_to_recordset($1::jsonb) AS x(issue uuid, position smallint, kind text, topic text, title text, minutes smallint, body text, quote text, code text, question text, answer text, takeaways jsonb, sections jsonb, read boolean)`, [JSON.stringify(lessons)]);
    const planned = new Set((await listPlans(q, userId)).map(p => `${p.magazine} ${p.date}`)), room = 200 - planned.size;
    const plans = b.plans.map(p => ({ magazine: at(p.magazine), date: date(p.date), status: p.skipped ? 'skipped' : 'planned', owner: p.byOwner, data: p.data })).filter(p => !planned.has(`${p.magazine} ${p.date}`)).slice(0, Math.max(0, room));
    await q.query("INSERT INTO plans (user_id, magazine_id, date, status, by_owner, data) SELECT $1, magazine, date, status, owner, data FROM jsonb_to_recordset($2::jsonb) AS x(magazine uuid, date date, status text, owner boolean, data jsonb)", [userId, JSON.stringify(plans)]);
    return { added: issues.length, already: b.issues.length - issues.length };
  });
}
