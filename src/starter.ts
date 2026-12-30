import type { Db, Queryable } from './db.ts';
import { sha256 } from './secrets.ts';
import { dayIn, getProfile, getUsual, listMagazines, lockUser, MAX_ACTIVE } from './store.ts';
import { defaults, HttpError, ownOnly, type IssueInput, type Settings } from './validate.ts';

type Lesson = IssueInput['lessons'][number];
const card = (topic: string, title: string, x: Partial<Lesson>): Lesson => ({ kind: 'fact', topic, title, minutes: 1, body: '', quote: '', code: '', question: '', answer: '', takeaways: [], sections: [], ...x });
const tip = (title: string, body: string) => card('Start here', title, { body });

/** The first issue of a new library: how the app works, one tiny card at a time. No AI is needed. */
export const GUIDE = { title: 'How Five Minutes works', length: 'bites', art: 2, lessons: [
  tip('What this is', 'Small magazines about things you want to learn. AI writes them. You read one in about five minutes.'),
  tip('Turn the page', 'Tap the right side to go on and the left side to go back. Or swipe.'),
  tip('Make your own', 'On Today, tap the +. Type anything you are curious about, and it becomes a magazine.'),
  tip('Change anything', 'Tap Edit on a cover to change its topics, its look or its days.'),
  tip('Ask for a lesson', 'Open Studio, then Ask your AI. Ask about anything, or say what was too hard.'),
  card('Start here', 'Not for you?', { kind: 'question', question: 'How do you stop a magazine?', answer: 'Open it in Studio and tap Unsubscribe. The issues you have stay.' }),
] };

type Issue = { title: string; length: string; art: number; lessons: Lesson[] };
type Ready = { catalog: string; name: string; settings: Partial<Settings>; issues: Issue[] };
const read = (topic: string, title: string, body: string, quote: string, takeaways: string[], question: string, answer: string) => ({ title, length: 'short', lessons: [card(topic, title, { kind: 'lesson', body, quote, takeaways, question, answer })] });
const ask = (topic: string, title: string, question: string, answer: string) => card(topic, title, { kind: 'question', question, answer });
const word = (title: string, body: string) => ({ title, length: 'bites', lessons: [card('Words', title, { kind: 'word', body })] });

/** The magazine a new library opens on: three cards with very few words. */
const FIRST = 'good-habits';
/** Magazines with several issues already written, newest first. Their settings match the ones in the app's own list. */
export const READY: Ready[] = [
  { catalog: 'science-shorts', name: 'Science Shorts',
    settings: { template: 'journal', font: 'serif', cover: 'framed', voice: 'eli5', turn: 'curl', inks: 3, days: [1, 3, 5], recap: false, categories: [{ name: 'Science', goal: 'Explain something people see or use every day', count: 2 }] },
    issues: [
      { art: 3, ...read('Science', 'Why the sky is blue', 'Sunlight looks white, but it is every colour mixed together.\n\nAir scatters blue light far more than red. So when you look up, blue reaches your eyes from every direction.', 'You are looking at scattered sunlight.', ['Sunlight holds every colour.', 'Air scatters blue the most.'], 'Why are sunsets red?', 'The light crosses more air, so most of the blue is scattered away first.') },
      { art: 0, ...read('Science', 'Why ice floats', 'Most things shrink when they freeze. Water does the opposite.\n\nAs it turns to ice, its tiny parts lock into a pattern with gaps in it. The same water now takes up more room, so ice is lighter for its size, and it floats.', 'Ice is water with gaps in it.', ['Water grows when it freezes.', 'Lakes freeze from the top, so fish survive below.'], 'Why can a full bottle crack in the freezer?', 'The water needs more room as it turns to ice.') },
      { art: 4, ...read('Science', 'Why onions make you cry', 'An onion is made of tiny sealed rooms. Your knife breaks them open.\n\nWhat was kept apart now mixes and makes a gas. The gas drifts up and stings your eyes, so they make tears to wash it away.', 'The onion is defending itself.', ['Cutting mixes things that were kept apart.', 'A cold onion lets out less gas.'], 'Why does a sharp knife help?', 'It crushes fewer of the tiny rooms, so less gas gets out.') },
    ] },
  { catalog: 'good-habits', name: 'Good Habits',
    settings: { template: 'cards', font: 'grotesk', cover: 'full', voice: 'mentor', turn: 'flipboard', length: 'bites', inks: 1, days: [0, 1, 2, 3, 4, 5, 6], recap: false, categories: [
      { name: 'Habits', goal: 'One small, practical habit for daily life', count: 1 }, { name: 'Focus', goal: 'One simple way to concentrate better', count: 1 }, { name: 'Money', goal: 'One plain idea about everyday money', count: 1 }] },
    issues: [
      { title: 'Three tiny habits', length: 'bites', art: 0, lessons: [
        card('Habits', 'Start with two minutes', { body: 'One page. One stretch. Tomorrow will be easier.' }),
        ask('Focus', 'Phone', 'Phone keeps calling you?', 'Leave it in another room.'),
        card('Money', 'Save first', { body: 'On payday, move a little to savings. Then spend the rest.' })] },
      { title: 'Three small wins', length: 'bites', art: 1, lessons: [
        card('Habits', 'Make it two minutes', { body: 'Start a new habit so small that you cannot say no. One page. One stretch. It can grow later.' }),
        ask('Focus', 'Phone', 'What is the easiest way to check your phone less?', 'Leave it in another room. Distance works better than willpower.'),
        card('Money', 'Pay yourself first', { body: 'Move a little into savings on the day you are paid, before you spend any of it.' })] },
      { title: 'Three gentle nudges', length: 'bites', art: 5, lessons: [
        card('Habits', 'Tie it to something', { body: 'Put a new habit right after one you already have. After you brush your teeth, stretch. The old habit reminds you.' }),
        card('Focus', 'One tab', { body: 'Close every tab except the one you need. You can find the others again. Your attention is harder to get back.' }),
        ask('Money', 'Wait a day', 'You want something you did not plan to buy. What now?', 'Wait a day. If you still want it tomorrow, think again then. Often the wish has gone.')] },
      { title: 'Three easy resets', length: 'bites', art: 2, lessons: [
        card('Habits', 'Never miss twice', { body: 'Missing one day is normal. Just do a tiny version the next day, so one miss does not become the new habit.' }),
        ask('Focus', 'Breaks', 'What makes a good short break?', 'Something without a screen. Stand up, look out of a window or get some water.'),
        card('Money', 'Look once a month', { body: 'Read through what you pay for every month. Cancel one thing you forgot you had.' })] },
    ] },
];
/** Issues for other magazines in the app's list. They arrive when someone subscribes. */
const MORE: Record<string, Issue[]> = {
  'history-bites': [
    { art: 5, ...read('History', 'The great molasses flood', 'On a mild January day in 1919, a giant tank burst in Boston. It was full of molasses.\n\nA brown wave rolled through the streets faster than people could run. It killed 21 people. The tank had leaked for years, and its owners had painted it brown to hide the leaks.', 'They painted the tank brown to hide the leaks.', ['Small warnings came years before.', 'The long court case led to stricter building rules.'], 'What did the owners do about the leaks?', 'They painted the tank brown, so the leaks were harder to see.') },
    { art: 0, ...read('History', 'The war the birds won', 'In 1932, thousands of emus walked into the wheat farms of Western Australia. The farmers asked for soldiers.\n\nThe army came with two machine guns. The birds split into small groups and ran. After about a month the soldiers went home, and the emus stayed.', 'The emus stayed.', ['The birds scattered whenever the guns fired.', 'Fences worked better than soldiers.'], 'Why were the emus so hard to stop?', 'They split into small groups and ran fast.') },
  ],
  'word-a-day': [
    { art: 2, ...word('Serendipity', 'Finding something good without looking for it. Horace Walpole made up the word in 1754, from a tale about three princes of Serendip, an old name for Sri Lanka.') },
    { art: 4, ...word('Muscle', 'From the Latin for “little mouse”. Someone thought a moving muscle looked like a mouse running under the skin.') },
  ],
  'web-security-weekly': [
    { art: 3, ...read('Web security', 'One password, one place', 'When a website is broken into, its passwords often end up for sale.\n\nThieves then try the same email and password on banks, shops and email. If you use a password only once, a leak stays in one place. A password manager remembers them all for you.', 'A leak should stay in one place.', ['Never use a password twice.', 'Let a password manager remember them.'], 'Which password should you change first?', 'The one for your email, because it can reset all the others.') },
  ],
  'agent-notes': [
    { art: 1, ...read('AI agents', 'Give an agent one clear job', 'An AI agent is a model that can use tools and decide its next step.\n\nIt works best with one clear job and a way to know when it is done. “Sort my inbox” is vague. “Label every invoice, then stop” is a job it can finish and you can check.', 'Say what done looks like.', ['One job at a time.', 'Tell it when to stop.'], 'What is missing from “tidy my files”?', 'A clear end, so the agent cannot tell when it is done.') },
  ],
};
const issuesOf = (catalog: string) => READY.find(r => r.catalog === catalog)?.issues ?? MORE[catalog] ?? [];
export const everyIssue: Issue[] = [GUIDE, ...READY.flatMap(r => r.issues), ...Object.values(MORE).flat()];
const hashOf = (lessons: Lesson[]) => sha256(JSON.stringify(lessons));
/** Marks the issues that came with the app, so restoring a backup into a new library can put the person's own ones in their place. */
export const readyHashes = [...everyIssue.map(x => hashOf(x.lessons)), 'aa7a33fbbb0d0e91a6947e51a26142ff8a528a6da3257ebee7151059cda210cc' /* the first guide */];

/** Puts ready issues in a magazine: the first one today, the others on the days before. One that is already there is left alone. */
async function place(q: Queryable, userId: string, m: { id: string; inks: number }, list: Issue[], after = 0) {
  const zone = (await getProfile(q, userId)).timezone, ids: string[] = [];
  // Oldest first, so the numbers follow the days.
  for (const [ago, x] of [...list.entries()].reverse()) {
    const hash = hashOf(x.lessons), had = (await q.query('SELECT id FROM issues WHERE user_id = $1 AND content_hash = $2', [userId, hash])).rows[0];
    const id = had?.id ?? (await q.query(`INSERT INTO issues (user_id, magazine_id, date, number, title, length, inks, art, content_hash, created_at)
      SELECT $1, $2, $3, coalesce(max(number), 0) + 1, $4, $5, $6, $7, $8, now() - $9 * interval '1 millisecond' FROM issues WHERE magazine_id = $2 RETURNING id`, [userId, m.id, dayIn(zone, -ago), x.title, x.length, m.inks, x.art, hash, after])).rows[0]!.id;
    ids.unshift(id);
    if (!had) for (const [n, l] of x.lessons.entries())
      await q.query('INSERT INTO lessons (issue_id, position, kind, topic, title, minutes, body, quote, code, question, answer, takeaways, sections) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb)',
        [id, n, l.kind, l.topic, l.title, l.minutes, l.body, l.quote, l.code, l.question, l.answer, JSON.stringify(l.takeaways), JSON.stringify(l.sections)]);
  }
  return ids;
}
/** A magazine from the app's list that is still empty gets its ready issues. */
export const fillNew = (db: Db, userId: string, id: string) => db.tx(async q => {
  await lockUser(q, userId);
  const m = (await listMagazines(q, userId)).find(x => x.id === id), list = m?.catalog ? issuesOf(m.catalog) : [];
  if (m && list.length && !(await q.query('SELECT 1 FROM issues WHERE magazine_id = $1 LIMIT 1', [id])).rows.length) await place(q, userId, { id, inks: m.settings.inks }, list);
});

/** Adds whichever of the two default magazines are missing, with one issue each. Doing it twice changes nothing. */
export const addStarter = (db: Db, userId: string) => db.tx(async q => {
  await lockUser(q, userId);
  const all = await listMagazines(q, userId), usual = await getUsual(q, userId);
  const own = all.find(m => m.active && !m.catalog) ?? all.find(m => !m.catalog) ?? all[0]!;
  const active = all.filter(m => m.active).length;
  const r = READY.find(x => x.catalog === FIRST)!;
  const old = all.find(m => m.catalog === r.catalog);
  if (!old?.active && active >= MAX_ACTIVE) throw new HttpError(409, 'too_many', `You can have up to ${MAX_ACTIVE} magazines at once. Unsubscribe from one first.`);
  if (!old && all.length >= 50) throw new HttpError(409, 'too_many', 'You can have up to 50 magazines, counting the ones you stopped');
  if (old && !old.active) await q.query('UPDATE magazines SET active = true WHERE id = $1', [old.id]);
  const id = old?.id ?? (await q.query("INSERT INTO magazines (user_id, name, catalog, settings, created_at) VALUES ($1, $2, $3, $4::jsonb, now() + interval '1 millisecond') RETURNING id",
    [userId, r.name, r.catalog, JSON.stringify(ownOnly({ ...defaults, ...usual, time: own.settings.time, ...r.settings }, usual))])).rows[0]!.id as string;

  // Someone who has an older guide keeps that one.
  const guide = (await q.query('SELECT id FROM issues WHERE user_id = $1 AND title = $2 LIMIT 1', [userId, GUIDE.title])).rows[0]?.id ?? (await place(q, userId, { id: own.id, inks: own.settings.inks }, [GUIDE], 1))[0]!;
  // The short one is the newest, so it is the first cover people see.
  return { first: (await place(q, userId, { id, inks: old?.settings.inks ?? r.settings.inks! }, r.issues.slice(0, 1)))[0]!, guide };
});
