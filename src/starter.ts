import type { Db } from './db.ts';
import { sha256 } from './secrets.ts';
import { dayIn, getProfile, getUsual, listMagazines, lockUser, MAX_ACTIVE } from './store.ts';
import { defaults, HttpError, ownOnly, type IssueInput, type Settings } from './validate.ts';

type Lesson = IssueInput['lessons'][number];
const card = (topic: string, title: string, x: Partial<Lesson>): Lesson => ({ kind: 'fact', topic, title, minutes: 1, body: '', quote: '', code: '', question: '', answer: '', takeaways: [], sections: [], ...x });
const tip = (title: string, body: string) => card('Start here', title, { body });

/** The first issue of a new library: how the app works, one tiny card at a time. No AI is needed. */
export const GUIDE = { title: 'How Five Minutes works', length: 'bites', art: 2, lessons: [
  tip('Your own magazine', 'You pick the topics. AI writes the lessons. You read for about five minutes.'),
  tip('Turn the page', 'Tap the right side to go on and the left side to go back. Or swipe.'),
  tip('Change the look', 'Tap Aa while you read. Try another style, page turn or text size.'),
  tip('Choose your topics', 'Open Studio and tap Five Minutes. Add what you want to learn and pick the days.'),
  tip('Ask for a lesson', 'Open Studio, then Ask your AI. Ask about anything, or say what was too hard.'),
  card('Start here', 'Not for you?', { kind: 'question', question: 'How do you stop a magazine?', answer: 'Open it in Studio and tap Unsubscribe. The issues you have stay.' }),
] };

type Ready = { catalog: string; name: string; settings: Partial<Settings>; issue: { title: string; length: string; art: number; lessons: Lesson[] } };
/** Two magazines set up differently, each with its first issue already written. Their settings match the ones in the app's own list. */
export const READY: Ready[] = [
  { catalog: 'science-shorts', name: 'Science Shorts',
    settings: { template: 'journal', font: 'serif', cover: 'framed', voice: 'eli5', turn: 'curl', inks: 3, days: [1, 3, 5], recap: false, categories: [{ name: 'Science', goal: 'Explain something people see or use every day', count: 2 }] },
    issue: { title: 'Why the sky is blue', length: 'short', art: 3, lessons: [card('Science', 'Why the sky is blue', { kind: 'lesson',
      body: 'Sunlight looks white, but it is every colour mixed together.\n\nAir scatters blue light far more than red. So when you look up, blue reaches your eyes from every direction.',
      quote: 'You are looking at scattered sunlight.', takeaways: ['Sunlight holds every colour.', 'Air scatters blue the most.'], question: 'Why are sunsets red?', answer: 'The light crosses more air, so most of the blue is scattered away first.' })] } },
  { catalog: 'good-habits', name: 'Good Habits',
    settings: { template: 'cards', font: 'grotesk', cover: 'full', voice: 'mentor', turn: 'flipboard', length: 'bites', inks: 1, days: [0, 1, 2, 3, 4, 5, 6], recap: false, categories: [
      { name: 'Habits', goal: 'One small, practical habit for daily life', count: 1 }, { name: 'Focus', goal: 'One simple way to concentrate better', count: 1 }, { name: 'Money', goal: 'One plain idea about everyday money', count: 1 }] },
    issue: { title: 'Three small wins', length: 'bites', art: 1, lessons: [
      card('Habits', 'Make it two minutes', { body: 'Start a new habit so small that you cannot say no. One page. One stretch. It can grow later.' }),
      card('Focus', 'Phone', { kind: 'question', question: 'What is the easiest way to check your phone less?', answer: 'Leave it in another room. Distance works better than willpower.' }),
      card('Money', 'Pay yourself first', { body: 'Move a little into savings on the day you are paid, before you spend any of it.' })] } },
];
const hashOf = (lessons: Lesson[]) => sha256(JSON.stringify(lessons));
/** Marks the issues that came with the app, so restoring a backup into a new library can put the person's own ones in their place. */
export const readyHashes = [GUIDE, ...READY.map(r => r.issue)].map(x => hashOf(x.lessons));

/** Adds whichever of the three default magazines are missing. Doing it twice changes nothing. */
export const addStarter = (db: Db, userId: string) => db.tx(async q => {
  await lockUser(q, userId);
  const all = await listMagazines(q, userId), usual = await getUsual(q, userId), today = dayIn((await getProfile(q, userId)).timezone);
  const own = all.find(m => m.active && !m.catalog) ?? all.find(m => !m.catalog) ?? all[0]!, issues = [{ magazine: own.id, inks: own.settings.inks, ...GUIDE }];
  let active = all.filter(m => m.active).length, total = all.length;
  for (const [i, r] of READY.entries()) {
    const old = all.find(m => m.catalog === r.catalog);
    if (!old?.active && ++active > MAX_ACTIVE) throw new HttpError(409, 'too_many', `You can have up to ${MAX_ACTIVE} magazines at once. Unsubscribe from one first.`);
    if (!old && ++total > 50) throw new HttpError(409, 'too_many', 'You can have up to 50 magazines, counting the ones you stopped');
    if (old && !old.active) await q.query('UPDATE magazines SET active = true WHERE id = $1', [old.id]);
    const id = old?.id ?? (await q.query("INSERT INTO magazines (user_id, name, catalog, settings, created_at) VALUES ($1, $2, $3, $4::jsonb, now() + $5 * interval '1 millisecond') RETURNING id",
      [userId, r.name, r.catalog, JSON.stringify(ownOnly({ ...defaults, ...usual, time: own.settings.time, ...r.settings }, usual)), i + 1])).rows[0]!.id as string;
    issues.push({ magazine: id, inks: old?.settings.inks ?? r.settings.inks!, ...r.issue });
  }
  let guide = '';
  for (const [i, x] of issues.entries()) {
    const hash = hashOf(x.lessons), had = (await q.query('SELECT id FROM issues WHERE user_id = $1 AND content_hash = $2', [userId, hash])).rows[0];
    // The guide is the newest, so it is the first cover people see.
    const id = had?.id ?? (await q.query(`INSERT INTO issues (user_id, magazine_id, date, number, title, length, inks, art, content_hash, created_at)
      SELECT $1, $2, $3, coalesce(max(number), 0) + 1, $4, $5, $6, $7, $8, now() - $9 * interval '1 millisecond' FROM issues WHERE magazine_id = $2 RETURNING id`, [userId, x.magazine, today, x.title, x.length, x.inks, x.art, hash, i])).rows[0]!.id;
    if (!i) guide = id;
    if (!had) for (const [n, l] of x.lessons.entries())
      await q.query('INSERT INTO lessons (issue_id, position, kind, topic, title, minutes, body, quote, code, question, answer, takeaways, sections) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb)',
        [id, n, l.kind, l.topic, l.title, l.minutes, l.body, l.quote, l.code, l.question, l.answer, JSON.stringify(l.takeaways), JSON.stringify(l.sections)]);
  }
  return { guide };
});
