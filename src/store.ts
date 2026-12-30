import type { Db, Queryable, Row } from './db.ts';
import { checkPassword, hashPassword, secret, sha256 } from './secrets.ts';
import { defaults, GROUPS, HttpError, MAX_LESSONS, ownOnly, usualOf, type Group, type Category, type IssueInput, type Look, type PlanData, type Profile, type Settings, type Usual } from './validate.ts';

// Every function that touches someone's data takes their user id and filters by it.
export const SESSION_DAYS = 30;
const MAX_TOKENS = 10;
const notFound = () => new HttpError(404, 'not_found', 'Not found');

export const dayIn = (timeZone: string, plusDays = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now() + plusDays * 86_400_000);

/* Accounts and sessions */
/** While sign-ups are closed, an unused invite from the owner still opens one account. */
const openInvite = 'code_hash = $1 AND used_at IS NULL AND expires_at > now()';
export const inviteWorks = async (db: Db, code: string) => (await db.query(`SELECT 1 FROM invites WHERE ${openInvite}`, [sha256(code)])).rows.length > 0;
export async function signUp(db: Db, username: string, password: string, mode: 'first' | 'open', invite = '', admin = '') {
  const hash = await hashPassword(password);
  return db.tx(async q => {
    await q.query('LOCK TABLE users IN EXCLUSIVE MODE');
    const people = (await q.query('SELECT count(*)::int AS n FROM users')).rows[0]!.n as number;
    // The admin's name is never free to take, or an invited person could become the admin at the next start.
    if (people && username === admin) throw new HttpError(409, 'taken', 'That username is taken');
    if (mode === 'first' && people) {
      if (people >= MAX_PEOPLE) throw new HttpError(403, 'full', 'This server has no room for more people');
      if (!(await q.query(`UPDATE invites SET used_at = now() WHERE ${openInvite} RETURNING id`, [sha256(invite)])).rows.length) throw new HttpError(403, 'signups_closed', 'You need an invite that has not been used or expired');
    }
    const { rows } = await q.query('INSERT INTO users (username, password_hash, owner) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id', [username, hash, !people]);
    if (!rows[0]) throw new HttpError(409, 'taken', 'That username is taken');
    await q.query("INSERT INTO magazines (user_id, name) VALUES ($1, 'Five Minutes')", [rows[0].id]);
    return rows[0].id as string;
  });
}
export async function signIn(db: Db, username: string, password: string) {
  const { rows } = await db.query('SELECT id, password_hash FROM users WHERE username = $1', [username]);
  if (!await checkPassword(password, rows[0]?.password_hash)) throw new HttpError(401, 'wrong_login', 'Wrong username or password');
  return rows[0]!.id as string;
}
export async function startSession(db: Db, userId: string) {
  const id = secret();
  await db.query('DELETE FROM sessions WHERE expires_at < now()');
  await db.query('INSERT INTO sessions (id_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))', [sha256(id), userId, SESSION_DAYS]);
  return id;
}
export const endSession = (db: Db, id: string) => db.query('DELETE FROM sessions WHERE id_hash = $1', [sha256(id)]);
export async function sessionUser(db: Db, id: string) {
  const { rows } = await db.query('SELECT u.id, u.username, u.owner FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = $1 AND s.expires_at > now()', [sha256(id)]);
  return rows[0] as { id: string; username: string; owner: boolean } | undefined;
}
/** Makes one existing account the only admin. Does nothing if nobody has that name. */
export const nameAdmin = (db: Db, username: string) => db.tx(async q => {
  await q.query('LOCK TABLE users IN EXCLUSIVE MODE');
  if (!(await q.query('SELECT 1 FROM users WHERE username = $1', [username])).rows.length) return false;
  await q.query('UPDATE users SET owner = (username = $1) WHERE owner <> (username = $1)', [username]);
  return true;
});
export const hasOwner = async (db: Db) => (await db.query('SELECT 1 FROM users LIMIT 1')).rows.length > 0;

/* People. Only the owner reaches these. */
const MAX_PEOPLE = 20, INVITE_DAYS = 7;
const SPENT = `coalesce(sum(c.cost), 0)::int AS used, count(c.id) FILTER (WHERE c.kind = 'issue' AND c.output_tokens > 0)::int AS issues, count(c.id) FILTER (WHERE c.kind = 'chat' AND c.output_tokens > 0)::int AS chats`;
/** Who is here and what the app's AI has cost for each of them. Never what they read or asked. */
export async function listPeople(db: Db, ownerId: string) {
  const [people, total, invites] = await Promise.all([
    db.query(`SELECT u.id, u.username, u.created_at AS "joinedAt", u.id = $1 AS me, u.ai_credit AS credit, u.writer, (SELECT coalesce(jsonb_object_agg(f.category, f.n), '{}') FROM (SELECT category, count(*)::int AS n FROM flags WHERE user_id = u.id AND created_at > now() - interval '30 days' GROUP BY category) f) AS stopped, ${SPENT} FROM users u LEFT JOIN ai_calls c ON c.user_id = u.id GROUP BY u.id ORDER BY u.id <> $1, u.created_at`, [ownerId]),
    db.query(`SELECT ${SPENT}, coalesce(sum(c.cost) FILTER (WHERE c.user_id IS NULL), 0)::int AS gone, coalesce(sum(c.cost) FILTER (WHERE c.created_at > now() - interval '30 days'), 0)::int AS month FROM ai_calls c`),
    db.query('SELECT id, hint, expires_at AS "expiresAt" FROM invites WHERE used_at IS NULL AND expires_at > now() ORDER BY created_at DESC')]);
  return { people: people.rows, total: total.rows[0]!, invites: invites.rows };
}
export const createInvite = (db: Db, ownerId: string) => db.tx(async q => {
  await lockUser(q, ownerId);
  await q.query('DELETE FROM invites WHERE expires_at < now() OR used_at IS NOT NULL');
  const n = (await q.query('SELECT (SELECT count(*) FROM users)::int AS people, (SELECT count(*) FROM invites)::int AS open')).rows[0]!;
  if (n.people + n.open >= MAX_PEOPLE) throw new HttpError(409, 'full', `This server has room for ${MAX_PEOPLE} people, counting open invites`);
  const code = secret('inv_');
  return { code, ...(await q.query('INSERT INTO invites (user_id, hint, code_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4)) RETURNING id, expires_at AS "expiresAt"', [ownerId, code.slice(-4), sha256(code), INVITE_DAYS])).rows[0]! };
});
export const cancelInvite = async (db: Db, id: string) => { one(await db.query('DELETE FROM invites WHERE id = $1 AND used_at IS NULL RETURNING id', [id])); };
/** Removes a person with their whole library. The owner cannot be removed. */
export const removePerson = async (db: Db, id: string) => { one(await db.query('DELETE FROM users WHERE id = $1 AND NOT owner RETURNING id', [id])); };

/* The app's own AI: its credit, its calls and the chat */
export const aiUse = async (db: Queryable, userId: string) =>
  (await db.query('SELECT u.writer, u.ai_credit AS credit, coalesce((SELECT sum(cost) FROM ai_calls WHERE user_id = u.id), 0)::int AS used FROM users u WHERE u.id = $1', [userId])).rows[0] as { writer: 'app' | 'own'; credit: number; used: number };
export const saveWriter = (db: Queryable, userId: string, writer: string) => db.query('UPDATE users SET writer = $2 WHERE id = $1', [userId, writer]);
/** Sets aside the most a call could cost. One call at a time for each person, so credit cannot be spent twice. */
export const holdCredit = (db: Db, userId: string, kind: string, model: string, most: number) => db.tx(async q => {
  await lockUser(q, userId);
  if ((await q.query("SELECT 1 FROM ai_calls WHERE user_id = $1 AND open AND created_at > now() - interval '5 minutes'", [userId])).rows.length) throw new HttpError(409, 'ai_working', 'The AI is still working on your last request');
  const { credit, used } = await aiUse(q, userId);
  if (used + most > credit) throw new HttpError(402, 'no_credit', 'Your included AI credit is used up. You can connect your own AI in Studio.');
  return (await q.query('INSERT INTO ai_calls (user_id, kind, model, cost) VALUES ($1, $2, $3, $4) RETURNING id', [userId, kind, model, most])).rows[0]!.id as string;
});
export const settleCredit = (db: Db, id: string, input: number, output: number, cost: number) => db.query('UPDATE ai_calls SET open = false, input_tokens = $2, output_tokens = $3, cost = $4 WHERE id = $1', [id, input, output, cost]);
export const closeCredit = (db: Db, id: string) => db.query('UPDATE ai_calls SET open = false WHERE id = $1', [id]);

/** Remembers that something was stopped, not what it said. A topic that stays the same is counted once a day. Rows go after 90 days. */
export const addFlag = (db: Db, userId: string, source: string, category: string, by: string) => db.tx(async q => {
  await q.query("DELETE FROM flags WHERE created_at < now() - interval '90 days'");
  await q.query("INSERT INTO flags (user_id, source, category, found_by) SELECT $1, $2, $3, $4 WHERE $2 = 'chat' OR NOT EXISTS (SELECT 1 FROM flags WHERE user_id = $1 AND source = $2 AND category = $3 AND created_at > now() - interval '1 day')", [userId, source, category, by]);
});
export const stoppedToday = async (db: Db, userId: string) => (await db.query("SELECT count(*)::int AS n FROM flags WHERE user_id = $1 AND source = 'chat' AND created_at > now() - interval '1 day'", [userId])).rows[0]!.n as number;

/** Keeps a problem the app hit in someone's browser. Only the newest 200 are kept, for 30 days. */
export const addError = (db: Db, userId: string, at: string, message: string, agent: string) => db.tx(async q => {
  await q.query('INSERT INTO app_errors (user_id, at, message, agent) VALUES ($1, $2, $3, $4)', [userId, at, message, agent]);
  await q.query("DELETE FROM app_errors WHERE created_at < now() - interval '30 days' OR id <= (SELECT max(id) - 200 FROM app_errors)");
});
export const listErrors = async (db: Db) =>
  (await db.query('SELECT e.id::text AS id, e.at, e.message, e.agent, e.created_at AS "createdAt", u.username FROM app_errors e LEFT JOIN users u ON u.id = e.user_id ORDER BY e.id DESC LIMIT 50')).rows;
export const clearErrors = (db: Db) => db.query('DELETE FROM app_errors');

/** The last messages, oldest first. */
export const listChat = async (db: Queryable, userId: string, n: number) =>
  (await db.query('SELECT id::text AS id, role, text, did FROM chat WHERE user_id = $1 ORDER BY chat.id DESC LIMIT $2', [userId, n])).rows.reverse();
export const addChat = (db: Db, userId: string, asked: string, reply: string, did: unknown[]) => db.tx(async q => {
  await q.query("INSERT INTO chat (user_id, role, text) VALUES ($1, 'user', $2)", [userId, asked]);
  const { rows } = await q.query("INSERT INTO chat (user_id, role, text, did) VALUES ($1, 'assistant', $2, $3::jsonb) RETURNING id::text AS id, role, text, did", [userId, reply, JSON.stringify(did)]);
  await q.query('DELETE FROM chat WHERE user_id = $1 AND id <= (SELECT max(id) FROM chat WHERE user_id = $1) AND id NOT IN (SELECT id FROM chat WHERE user_id = $1 ORDER BY id DESC LIMIT 200)', [userId]);
  return rows[0]!;
});
export const clearChat = (db: Db, userId: string) => db.query('DELETE FROM chat WHERE user_id = $1', [userId]);

/* Tokens for the AI writer */
export async function createToken(db: Db, userId: string, name: string, days: number) {
  const token = secret('fm_');
  return db.tx(async q => {
    await lockUser(q, userId);
    const n = await q.query('SELECT count(*)::int AS n FROM tokens WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()', [userId]);
    if (n.rows[0]!.n >= MAX_TOKENS) throw new HttpError(409, 'too_many_tokens', `You can have ${MAX_TOKENS} active tokens. Revoke one first.`);
    const { rows } = await q.query('INSERT INTO tokens (user_id, name, hint, token_hash, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5)) RETURNING id, expires_at AS "expiresAt"', [userId, name, token.slice(-4), sha256(token), days]);
    return { ...rows[0], name, token };
  });
}
export const listTokens = async (db: Db, userId: string) =>
  (await db.query('SELECT id, name, hint, created_at AS "createdAt", expires_at AS "expiresAt", last_used_at AS "lastUsedAt" FROM tokens WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC', [userId])).rows;
export async function revokeToken(db: Db, userId: string, id: string) {
  const { rows } = await db.query('UPDATE tokens SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id', [id, userId]);
  if (!rows[0]) throw notFound();
}
export async function tokenOwner(db: Db, token: string) {
  const { rows } = await db.query('SELECT id, user_id AS "userId", last_used_at < now() - interval \'1 minute\' OR last_used_at IS NULL AS stale FROM tokens WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()', [sha256(token)]);
  const t = rows[0];
  if (t?.stale) await db.query('UPDATE tokens SET last_used_at = now() WHERE id = $1', [t.id]);
  return t as { id: string; userId: string } | undefined;
}

/* Profile and magazines */
export async function getProfile(db: Queryable, userId: string): Promise<Profile> {
  const { rows } = await db.query('SELECT data FROM preferences WHERE user_id = $1', [userId]);
  return { timezone: rows[0]?.data.timezone ?? 'UTC', goal: rows[0]?.data.goal ?? null };
}
export const saveProfile = (db: Db, userId: string, p: Profile) =>
  db.query('INSERT INTO preferences (user_id, data) VALUES ($1, $2::jsonb) ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = now()', [userId, JSON.stringify(p)]);

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay(), low = (s: string) => s.toLowerCase();
/** The next publishing days of a magazine, starting the day after today. Used when the chat plans a series. */
export const nextDays = (m: { settings: Settings }, today: string, n: number) => {
  const out: string[] = [];
  for (let i = 1; i <= 120 && out.length < n; i++) { const d = addDays(today, i); if (m.settings.days.includes(weekday(d))) out.push(d); }
  return out;
};
/** The topics of a magazine that are due on a date, each at its own time. */
const topicsOn = (m: Magazine, date: string) => m.settings.categories.filter(c => c.count > 0 && (c.days ?? m.settings.days).includes(weekday(date)));
const timeOf = (m: Magazine, name: string) => m.settings.categories.find(c => low(c.name) === low(name))?.time ?? m.settings.time;
/** Topics due on a date that no issue of that date has covered yet. */
const waiting = (m: Magazine, date: string, issues: Row[]) => {
  const out = new Set(issues.filter(i => i.magazine === m.id && i.date === date).flatMap(i => [...i.covers, ...i.lessons.map((l: Row) => low(l.topic))]));
  return topicsOn(m, date).filter(c => !out.has(low(c.name)));
};
const byTime = <T>(items: T[], time: (x: T) => string) => [...Map.groupBy(items, time)].sort(([a], [b]) => a.localeCompare(b));

type Magazine = { id: string; name: string; active: boolean; catalog: string | null; settings: Settings };
type Input = Omit<Magazine, 'id'>;
export const getUsual = async (q: Queryable, userId: string): Promise<Usual> => ({ ...usualOf(defaults), ...(await q.query('SELECT usual FROM users WHERE id = $1', [userId])).rows[0]?.usual });
export const storeUsual = (q: Queryable, userId: string, u: Usual) => q.query('UPDATE users SET usual = $2::jsonb WHERE id = $1', [userId, JSON.stringify(u)]);
export const listMagazines = async (db: Queryable, userId: string) =>
  (await db.query('SELECT m.id, m.name, m.active, m.catalog, m.settings, u.usual FROM magazines m JOIN users u ON u.id = m.user_id WHERE m.user_id = $1 ORDER BY m.created_at, m.id', [userId])).rows
    .map(({ usual, ...m }) => ({ ...m, settings: { ...defaults, ...usual, ...m.settings } }) as Magazine);

export const MAX_ACTIVE = 12;
const room = (all: Magazine[]) => { if (all.filter(m => m.active).length >= MAX_ACTIVE) throw new HttpError(409, 'too_many', `You can have up to ${MAX_ACTIVE} magazines at once. Unsubscribe from one first.`); };
/** When a magazine's page turn or text size changes, older one-issue choices would hide it, so they go. */
const forgetLooks = async (q: Queryable, id: string, keys: string[]) => { if (keys.length) await q.query('UPDATE issues SET look = look - $2::text[] WHERE magazine_id = $1', [id, keys]); };
const changed = (a: Settings, b: Settings) => (['turn', 'textSize'] as const).filter(k => a[k] !== b[k]);

/** Subscribing again to a ready-made magazine starts the old one again, with its own settings and issues. */
export const addMagazine = (db: Db, userId: string, m: Input) => db.tx(async q => {
  await lockUser(q, userId);
  const all = await listMagazines(q, userId), old = m.catalog && all.find(x => x.catalog === m.catalog);
  if (old && old.active) return { id: old.id };
  room(all);
  if (old) { await q.query('UPDATE magazines SET active = true WHERE id = $1', [old.id]); return { id: old.id }; }
  if (all.length >= 50) throw new HttpError(409, 'too_many', 'You can have up to 50 magazines, counting the ones you stopped');
  const { rows } = await q.query('INSERT INTO magazines (user_id, name, active, catalog, settings) VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id', [userId, m.name, m.active, m.catalog, JSON.stringify(ownOnly(m.settings, await getUsual(q, userId)))]);
  return { id: rows[0]!.id as string };
});
export const saveMagazine = (db: Db, userId: string, id: string, m: Input) => db.tx(async q => {
  await lockUser(q, userId);
  const all = await listMagazines(q, userId), old = all.find(x => x.id === id);
  if (!old) throw notFound();
  if (m.active && !old.active) room(all);
  // With only one magazine, its settings are the usual ones. The next magazine then starts the same way.
  const only = all.length === 1 && m.settings.follow, usual = only ? usualOf(m.settings) : await getUsual(q, userId);
  if (only) await storeUsual(q, userId, usual);
  await q.query('UPDATE magazines SET name = $2, active = $3, settings = $4::jsonb WHERE id = $1', [id, m.name, m.active, JSON.stringify(ownOnly(m.settings, usual))]);
  await forgetLooks(q, id, changed(old.settings, m.settings));
  // The AI's own ideas for coming days were made for the old topics, so they go. What the owner planned stays.
  const shape = ({ categories, days, time }: Settings) => JSON.stringify([categories.map(c => [c.name, c.goal, c.count, c.days, c.time]), days, time]);
  if (shape(old.settings) !== shape(m.settings)) await q.query("DELETE FROM plans WHERE magazine_id = $1 AND status = 'planned' AND NOT by_owner", [id]);
});
/** Changes the shared settings. Magazines with their own choice keep it, except for the groups named in `everywhere`. */
export const saveUsual = (db: Db, userId: string, usual: Usual, everywhere: Group[]) => db.tx(async q => {
  await lockUser(q, userId);
  const before = await listMagazines(q, userId), reset: readonly string[] = everywhere.flatMap(g => [...GROUPS[g]]);
  const own = (await q.query('SELECT id, settings FROM magazines WHERE user_id = $1', [userId])).rows;
  await storeUsual(q, userId, usual);
  for (const m of own) await q.query('UPDATE magazines SET settings = $2::jsonb WHERE id = $1', [m.id, JSON.stringify(ownOnly(Object.fromEntries(Object.entries(m.settings).filter(([k]) => !reset.includes(k))), usual))]);
  const looks = ['template', 'turn', 'textSize'].filter(k => reset.includes(k));
  for (const m of await listMagazines(q, userId)) await forgetLooks(q, m.id, [...new Set([...looks, ...changed(before.find(b => b.id === m.id)!.settings, m.settings)])]);
});

/* Issues */
const one = (r: { rows: Row[] }) => { if (!r.rows[0]) throw notFound(); return r.rows[0]; };
export const lockUser = (q: Queryable, userId: string) => q.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
const HEAD = 'i.id, i.magazine_id AS magazine, i.date::text AS date, i.number, i.title AS name, i.length, i.draft, i.look, i.feel, i.feedback, i.saved, i.inks, i.art, i.covers, i.arrives_at AS arrives';
const LINE = 'l.position, l.kind, l.topic, l.title, l.minutes, l.read_at IS NOT NULL AS read';
const shape = (rows: Row[]) => {
  const out: Row[] = [];
  for (const { id, magazine, date, number, name, length, draft, look, feel, feedback, saved, inks, art, covers, arrives, position, ...lesson } of rows) {
    if (out.at(-1)?.id !== id) out.push({ id, magazine, date, number, title: name, length, draft, look, feel, feedback, saved, inks, art, covers, arrives, lessons: [] });
    out.at(-1)!.lessons.push(lesson);
  }
  return out;
};
export const listIssues = async (db: Queryable, userId: string) =>
  shape((await db.query(`SELECT ${HEAD}, ${LINE} FROM issues i JOIN lessons l ON l.issue_id = i.id WHERE i.user_id = $1 ORDER BY i.date DESC, i.created_at DESC, i.id, l.position`, [userId])).rows);
export async function getIssue(db: Db, userId: string, id: string) {
  const { rows } = await db.query(`SELECT ${HEAD}, ${LINE}, l.body, l.quote, l.code, l.question, l.answer, l.takeaways, l.sections
    FROM issues i JOIN lessons l ON l.issue_id = i.id WHERE i.user_id = $1 AND i.id = $2 ORDER BY l.position`, [userId, id]);
  one({ rows });
  return shape(rows)[0]!;
}
export async function markRead(db: Db, userId: string, id: string, position: number) {
  one(await db.query(`UPDATE lessons l SET read_at = coalesce(l.read_at, now()) FROM issues i
    WHERE i.id = l.issue_id AND i.user_id = $1 AND i.id = $2 AND l.position = $3 RETURNING l.position`, [userId, id, position]));
}
export const deleteIssue = async (db: Db, userId: string, id: string) => { one(await db.query('DELETE FROM issues WHERE user_id = $1 AND id = $2 RETURNING id', [userId, id])); };
export const publishDraft = async (db: Db, userId: string, id: string) => { one(await db.query('UPDATE issues SET draft = false WHERE user_id = $1 AND id = $2 RETURNING id', [userId, id])); };
export const saveLook = async (db: Db, userId: string, id: string, look: Look) => { one(await db.query('UPDATE issues SET look = $3::jsonb WHERE user_id = $1 AND id = $2 RETURNING id', [userId, id, JSON.stringify(look)])); };
export const saveIssue = async (db: Db, userId: string, id: string, saved: boolean) => { one(await db.query('UPDATE issues SET saved = $3 WHERE user_id = $1 AND id = $2 RETURNING id', [userId, id, saved])); };
export const saveFeedback = async (db: Db, userId: string, id: string, f: { feel: string; text: string }) => { one(await db.query('UPDATE issues SET feel = $3, feedback = $4 WHERE user_id = $1 AND id = $2 RETURNING id', [userId, id, f.feel, f.text])); };

/** Always adds, never overwrites. Sending the same content for the same date again returns the first copy. */
export function pushIssue(db: Db, owner: { id: string | null; userId: string }, input: IssueInput) {
  const { date } = input, u = owner.userId, hash = sha256(JSON.stringify(input.lessons));
  return db.tx(async q => {
    await lockUser(q, u);
    const all = await listMagazines(q, u), mag = input.magazine ? all.find(m => m.id === input.magazine) : all[0];
    if (!mag) throw new HttpError(404, 'no_magazine', 'That magazine does not exist. Use an id from the brief.');
    const old = (await q.query('SELECT id, number, draft FROM issues WHERE magazine_id = $1 AND date = $2 AND content_hash = $3', [mag.id, date, hash])).rows[0];
    if (old) return { id: old.id as string, created: false, magazine: mag.name, date, number: old.number as number, draft: old.draft as boolean };
    if ((await q.query("SELECT count(*)::int AS n FROM issues WHERE user_id = $1 AND created_at > now() - interval '1 day'", [u])).rows[0]!.n >= 200) throw new HttpError(429, 'too_many', 'That is 200 issues in one day. Send the rest tomorrow.');
    const plan = (await q.query(`SELECT id, data, date::text AS date FROM plans WHERE user_id = $1 AND magazine_id = $2 AND status = 'planned' AND ${input.plan ? 'id = $3::uuid' : 'date = $3::date'} ORDER BY created_at LIMIT 1`, [u, mag.id, input.plan ?? date])).rows[0];
    const number = input.number ?? (await q.query('SELECT coalesce(max(number), 0) + 1 AS n FROM issues WHERE magazine_id = $1', [mag.id])).rows[0]!.n as number;
    const data = plan?.data as PlanData | undefined;
    // A plan can hold topics with different times. Each issue takes its own part, and the plan is done when none is left.
    const left = input.slot && data ? data.lessons.filter(l => timeOf(mag, l.category) !== input.slot) : [];
    const covers = (input.slot || plan ? topicsOn(mag, date) : []).filter(c => (plan?.date === date && !left.length) || (c.time ?? mag.settings.time) === input.slot).map(c => low(c.name));
    const { timezone } = await getProfile(q, u);
    // One daily run can write everything. Each issue then waits for its own time, unless the owner wants to review it first.
    const { rows } = await q.query(`INSERT INTO issues (user_id, magazine_id, date, number, title, length, draft, look, inks, art, content_hash, token_id, covers, arrives_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13::text[], CASE WHEN $14::text IS NOT NULL AND NOT $7 THEN ($3::date + $14::time) AT TIME ZONE $15 END) ON CONFLICT DO NOTHING RETURNING id`,
      [u, mag.id, date, number, input.title, input.length ?? data?.length ?? mag.settings.length, mag.settings.review, JSON.stringify(data?.template ? { template: data.template } : {}), input.inks ?? mag.settings.inks, input.art ?? (number * 5 + parseInt(mag.id.slice(0, 4), 16)) % 6, hash, owner.id, covers, input.slot ?? null, timezone]);
    if (!rows[0]) throw new HttpError(409, 'number_taken', `${mag.name} already has an issue number ${number}. Leave "number" out to get the next one.`);
    for (const [i, l] of input.lessons.entries())
      await q.query('INSERT INTO lessons (issue_id, position, kind, topic, title, minutes, body, quote, code, question, answer, takeaways, sections) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb)',
        [rows[0].id, i, l.kind, l.topic, l.title, l.minutes, l.body, l.quote, l.code, l.question, l.answer, JSON.stringify(l.takeaways), JSON.stringify(l.sections)]);
    if (plan && left.length) await q.query('UPDATE plans SET data = $2::jsonb WHERE id = $1', [plan.id, JSON.stringify({ ...data, lessons: left })]);
    else if (plan) await q.query("UPDATE plans SET status = 'done' WHERE id = $1", [plan.id]);
    return { id: rows[0].id as string, created: true, magazine: mag.name, date, number, draft: mag.settings.review };
  });
}

/* Plan and requests */
export type PlanInput = { magazine: string; date: string; skipped: boolean; data: PlanData };
export const listPlans = async (db: Queryable, userId: string) =>
  (await db.query("SELECT id, magazine_id AS magazine, date::text AS date, status, by_owner AS \"byOwner\", data FROM plans WHERE user_id = $1 AND status <> 'done' ORDER BY date, created_at", [userId])).rows;
const ownMagazine = async (q: Queryable, userId: string, id: string) => one(await q.query('SELECT id FROM magazines WHERE id = $1 AND user_id = $2', [id, userId]));
export const addPlan = (db: Db, userId: string, p: PlanInput) => db.tx(async q => {
  await lockUser(q, userId);
  await ownMagazine(q, userId, p.magazine);
  if ((await q.query("SELECT count(*)::int AS n FROM plans WHERE user_id = $1 AND status <> 'done'", [userId])).rows[0]!.n >= 200) throw new HttpError(409, 'too_many', 'The plan is full. Remove something first.');
  return (await q.query('INSERT INTO plans (user_id, magazine_id, date, status, by_owner, data) VALUES ($1, $2, $3, $4, true, $5::jsonb) RETURNING id', [userId, p.magazine, p.date, p.skipped ? 'skipped' : 'planned', JSON.stringify(p.data)])).rows[0]!;
});
/** Used by the chat, when the reader asks for a day to change. It counts as their own plan. */
export const replacePlan = (db: Db, userId: string, p: PlanInput) => db.tx(async q => {
  await lockUser(q, userId);
  await ownMagazine(q, userId, p.magazine);
  await q.query("DELETE FROM plans WHERE user_id = $1 AND magazine_id = $2 AND date = $3 AND status <> 'done'", [userId, p.magazine, p.date]);
  if ((await q.query("SELECT count(*)::int AS n FROM plans WHERE user_id = $1 AND status <> 'done'", [userId])).rows[0]!.n >= 200) throw new HttpError(409, 'too_many', 'The plan is full. Remove something first.');
  return (await q.query('INSERT INTO plans (user_id, magazine_id, date, by_owner, data) VALUES ($1, $2, $3, true, $4::jsonb) RETURNING id', [userId, p.magazine, p.date, JSON.stringify(p.data)])).rows[0]!.id as string;
});
export async function savePlan(db: Db, userId: string, id: string, p: PlanInput) {
  await ownMagazine(db, userId, p.magazine);
  one(await db.query("UPDATE plans SET magazine_id = $3, date = $4, status = $5, by_owner = true, data = $6::jsonb WHERE id = $1 AND user_id = $2 AND status <> 'done' RETURNING id", [id, userId, p.magazine, p.date, p.skipped ? 'skipped' : 'planned', JSON.stringify(p.data)]));
}
/** Forgets what was planned or skipped, so the day follows the topics again. */
export const deletePlan = async (db: Db, userId: string, id: string) => { one(await db.query("DELETE FROM plans WHERE id = $1 AND user_id = $2 AND status <> 'done' RETURNING id", [id, userId])); };
/** The AI can fill empty days and rework its own ideas, but never a day the owner has edited or skipped. */
export const suggestPlan = (db: Db, userId: string, p: PlanInput) => db.tx(async q => {
  await lockUser(q, userId);
  await ownMagazine(q, userId, p.magazine);
  const rows = (await q.query("SELECT id, by_owner FROM plans WHERE user_id = $1 AND magazine_id = $2 AND date = $3 AND status <> 'done'", [userId, p.magazine, p.date])).rows;
  if (rows.some(r => r.by_owner)) throw new HttpError(409, 'owner_planned', 'The owner already planned or skipped this day');
  await q.query("DELETE FROM plans WHERE user_id = $1 AND magazine_id = $2 AND date = $3 AND status <> 'done'", [userId, p.magazine, p.date]);
  await q.query('INSERT INTO plans (user_id, magazine_id, date, by_owner, data) VALUES ($1, $2, $3, false, $4::jsonb)', [userId, p.magazine, p.date, JSON.stringify(p.data)]);
});
export const listRequests = async (db: Queryable, userId: string) =>
  (await db.query("SELECT id, text, reply, done_at IS NOT NULL AS done FROM requests WHERE user_id = $1 AND (done_at IS NULL OR done_at > now() - interval '7 days') ORDER BY created_at DESC LIMIT 30", [userId])).rows;
export const addRequest = (db: Db, userId: string, text: string) => db.tx(async q => {
  await lockUser(q, userId);
  if ((await q.query('SELECT count(*)::int AS n FROM requests WHERE user_id = $1 AND done_at IS NULL', [userId])).rows[0]!.n >= 20) throw new HttpError(409, 'too_many', 'You have 20 requests waiting. Remove one first.');
  await q.query('INSERT INTO requests (user_id, text) VALUES ($1, $2)', [userId, text]);
});
export const deleteRequest = async (db: Db, userId: string, id: string) => { one(await db.query('DELETE FROM requests WHERE id = $1 AND user_id = $2 RETURNING id', [id, userId])); };
export const answerRequest = async (db: Db, userId: string, id: string, reply: string) => { one(await db.query('UPDATE requests SET done_at = now(), reply = $3 WHERE id = $1 AND user_id = $2 AND done_at IS NULL RETURNING id', [id, userId, reply])); };

/** One call with everything the app shows outside an open issue. Issues that wait for their time are listed apart. */
export async function library(db: Db, userId: string) {
  const all = await everything(db, userId), early = (i: Row) => !!i.arrives && new Date(i.arrives).getTime() > Date.now();
  return { ...all, issues: all.issues.filter(i => !early(i)), arriving: all.issues.filter(early).map(({ id, magazine, date, title, arrives, covers, lessons }) => ({ id, magazine, date, title: title || lessons[0].title, arrives, covers })) };
}
async function everything(db: Db, userId: string) {
  const [me, profile, usual, magazines, issues, plans, requests] = await Promise.all([db.query('SELECT backed_up_at FROM users WHERE id = $1', [userId]), getProfile(db, userId), getUsual(db, userId), listMagazines(db, userId), listIssues(db, userId), listPlans(db, userId), listRequests(db, userId)]);
  return { ...profile, today: dayIn(profile.timezone), backedUp: me.rows[0]?.backed_up_at ?? null, usual, magazines, issues, plans, requests };
}

const LAYOUT: Record<string, string> = {
  tutorial: 'tutorial: explain one idea step by step', 'deep dive': 'deep dive: one idea in depth, and why it works', flashcard: 'flashcard: the question first, then a short answer', quiz: 'quiz: teach through questions',
  lab: 'lab: something small to try, with steps', 'case study': 'case study: one real example and what it shows', recap: 'recap: go over what was already covered',
};
const VOICE: Record<string, string> = { tutor: 'a concise tutor', eli5: 'explain it like I am five, with everyday comparisons', mentor: 'a senior mentor sharing hard-won advice', storyteller: 'a storyteller', socratic: 'Socratic, leading with questions' };

/** Everything the AI needs to write what is due, in one call. */
export async function brief(db: Db, userId: string) {
  const { timezone, goal, today, magazines, issues, plans, requests } = await everything(db, userId);
  const active = magazines.filter(m => m.active);
  const paused = goal?.paused ?? false;
  const describe = (m: Magazine, slot: string, topics: Category[], plan?: Row, planned: PlanData['lessons'] = []) => {
    const s = m.settings, d = plan?.data as PlanData | undefined, mine = issues.filter(i => i.magazine === m.id), length = d?.length ?? s.length;
    /** A topic's own choices. Level, language and extras are listed only where they differ from the rest of the issue. */
    const write = (name: string, l: { voice?: string; layout?: string } = {}) => {
      const c = s.categories.find(x => low(x.name) === low(name)), own = c && [c.quotes, c.code, c.takeaways, c.check].some(x => x !== undefined);
      return {
        voice: VOICE[l.voice ?? c?.voice ?? s.voice], layout: LAYOUT[l.layout ?? c?.layout ?? s.layout], ...(c?.level && { level: c.level }), ...(c?.language && { language: c.language }),
        ...(own && { include: { quote: c.quotes ?? s.quotes, code: c.code ?? s.code, takeaways: c.takeaways ?? s.takeaways, question: c.check ?? s.check } }),
      };
    };
    return {
      magazine: m.id, name: m.name, date: today, ...(plan && { plan: plan.id }), length, language: s.language, level: s.level, notes: s.notes, slot, deliverBy: slot,
      lessons: planned.length
        ? planned.map(l => ({ title: l.title || 'your choice', category: l.category, ...write(l.category, l), notes: l.notes }))
        : topics.flatMap(c => Array.from({ length: c.count }, () => ({ title: 'your choice', category: c.name, goal: c.goal, ...write(c.name) }))).slice(0, MAX_LESSONS),
      include: { quote: s.quotes, code: s.code, takeaways: s.takeaways, question: s.check },
      ...(!d && s.recap && (mine.length + 1) % 7 === 0 && { recap: `Make this a recap of: ${mine.slice(0, 6).flatMap(i => i.lessons.map((l: Row) => l.title)).join('; ')}` }),
    };
  };
  const due = paused ? [] : [
    ...plans.filter(p => p.status === 'planned' && p.date <= today).flatMap(p => { const m = active.find(x => x.id === p.magazine); return m ? byTime((p.data as PlanData).lessons, l => timeOf(m, l.category)).map(([slot, lessons]) => describe(m, slot, [], p, lessons)) : []; }),
    ...active.filter(m => !plans.some(p => p.magazine === m.id && p.date === today)).flatMap(m => byTime(waiting(m, today, issues), c => c.time ?? m.settings.time).map(([slot, topics]) => describe(m, slot, topics))),
  ].filter(d => d.lessons.length);
  const emptyDays = paused ? [] : [1, 2, 3, 4, 5, 6, 7].flatMap(n => { const date = dayIn(timezone, n); return active.filter(m => topicsOn(m, date).length && !plans.some(p => p.magazine === m.id && p.date === date)).map(m => ({ magazine: m.id, name: m.name, date, topics: topicsOn(m, date).map(c => ({ category: c.name, lessons: c.count, goal: c.goal })) })); }).slice(0, 5);
  return {
    today, goal, due, nothingDue: due.length === 0, alreadyPublishedToday: due.length === 0,
    ...(active.some(m => !m.settings.categories.some(c => c.count)) && { needsSetup: 'Some magazines have no categories yet. Tell the owner to add them under Studio, Topics.' }),
    requests: requests.filter(r => !r.done).map(({ id, text }) => ({ id, text })),
    emptyDays, magazines: magazines.map(({ id, name, active }) => ({ id, name, active })),
    recentFeedback: issues.filter(i => i.feel).slice(0, 5).map(i => ({ titles: i.lessons.map((l: Row) => l.title), felt: { easy: 'too easy', right: 'just right', hard: 'too hard' }[i.feel as string], comment: i.feedback })),
    alreadyCovered: issues.flatMap(i => i.lessons.map((l: Row) => ({ date: i.date, topic: l.topic, title: l.title }))).slice(0, 600),
    publish: {
      method: 'POST', path: '/v1/agent/issues',
      body: { magazine: 'from due', plan: 'from due, if present', slot: 'from due', date: today, title: 'optional issue name', length: 'from due', lessons: [{ kind: 'lesson', topic: 'the category', title: 'up to 90 characters', minutes: 2, body: 'plain text, blank line between paragraphs', quote: 'optional, one short line', code: 'optional', takeaways: ['optional, up to 6 short lines'], question: 'optional quick check', answer: 'its answer', sections: [{ heading: 'long issues only', body: 'the next page', quote: 'optional' }] }] },
      byLength: {
        bites: 'Each lesson is one tiny card of under 40 words. Set kind to fact, question, code, quote or word and mix them. question needs question and answer; code needs code; quote needs quote, with the speaker as title.',
        short: 'Each lesson is 100 to 150 words, in paragraphs of up to 60 words.',
        long: 'Each lesson is a full read. Put the opening in body and every further page in sections, 60 to 120 words each, 3 to 7 sections, in paragraphs of up to 60 words.',
      },
      fit: 'Readers see one phone screen at a time and never scroll. The first sentence of body stands alone under the title, so make it a complete thought of 30 to 160 characters. Keep quote under 90 characters, takeaways to 3 of under 60 characters, question under 120, answer under 250 and code to 12 short lines.',
      rules: ['Send one request for each entry in due, with exactly the lessons it lists, even if its time is later today. The app holds each issue until then.', 'A level, language or include on a lesson replaces the one of its issue, for that lesson only.', 'When the owner asks for an issue now, leave slot out.', 'If nothingDue is true, publish nothing unless the owner asks.', 'Plain text only; Markdown and HTML are shown literally.', 'Do not repeat a subject in alreadyCovered.', 'Adjust difficulty using recentFeedback.'],
    },
    planAhead: { method: 'POST', path: '/v1/agent/plan', body: { magazine: 'from emptyDays', date: 'from emptyDays', lessons: [{ title: 'lesson title', category: 'one of its categories' }] }, rule: 'After publishing, suggest lessons for each entry in emptyDays, using its topics and their lesson counts. Send one request each.' },
    answer: { method: 'POST', path: '/v1/agent/requests/ID/done', body: { reply: 'one line on what you did' }, rule: 'Act on each entry in requests using only these endpoints, then close it. If you cannot do it, say so in the reply.' },
  };
}
