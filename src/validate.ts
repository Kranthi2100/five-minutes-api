export class HttpError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const bad = (m: string): never => { throw new HttpError(422, 'invalid', m); };

export function object(v: unknown, name: string, keys: string[]): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad(`${name} must be an object`);
  for (const k of Object.keys(v)) if (!keys.includes(k)) bad(`${name} has an unknown field "${k.slice(0, 40)}". Allowed: ${keys.join(', ')}`);
  return v as Record<string, unknown>;
}
export function text(v: unknown, name: string, max: number, min = 1): string {
  if (v === undefined && min === 0) return '';
  if (typeof v !== 'string') return bad(`${name} must be text`);
  const s = v.replace(/\r\n?/g, '\n').trim();
  if (/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(s) || !s.isWellFormed()) bad(`${name} contains characters that are not allowed`);
  if (s.length < min) bad(`${name} is required`);
  if (s.length > max) bad(`${name} is longer than ${max} characters`);
  return s;
}
export function int(v: unknown, name: string, min: number, max: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : bad(`${name} must be a whole number from ${min} to ${max}`);
}
export function oneOf<T extends string>(v: unknown, name: string, options: readonly T[]): T {
  return options.includes(v as T) ? v as T : bad(`${name} must be one of: ${options.join(', ')}`);
}
export function list(v: unknown, name: string, min: number, max: number): unknown[] {
  return Array.isArray(v) && v.length >= min && v.length <= max ? v : bad(`${name} must be a list of ${min} to ${max} items`);
}
export function date(v: string): string {
  const d = /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(`${v}T00:00:00Z`) : new Date(NaN);
  return !isNaN(+d) && d.toISOString().slice(0, 10) === v && v >= '2000-01-01' ? v : bad('date must be a real date written YYYY-MM-DD');
}

const flag = (v: unknown, name: string): boolean => typeof v === 'boolean' ? v : bad(`${name} must be true or false`);

export const LENGTHS = ['bites', 'short', 'long'] as const;
export const TEMPLATES = ['poster', 'journal', 'manual', 'cards', 'broadsheet', 'night'] as const;
export const TURNS = ['curl', 'hinge', 'slide', 'stack', 'flipboard', 'fade'] as const;
export const VOICES = ['tutor', 'eli5', 'mentor', 'storyteller', 'socratic'] as const;
export const LAYOUTS = ['tutorial', 'deep dive', 'flashcard', 'quiz', 'lab', 'case study', 'recap'] as const;
const KINDS = ['lesson', 'fact', 'question', 'code', 'quote', 'word'] as const;
export const MAX_LESSONS = 12;

/** How lessons are written. A topic can have its own; whatever it leaves out follows its magazine. */
export type Writing = Pick<Settings, 'voice' | 'layout' | 'level' | 'language' | 'quotes' | 'code' | 'takeaways' | 'check'>;
/** A topic. Without its own days or time it follows the magazine's. */
export type Category = { name: string; goal: string; count: number; days?: number[]; time?: string } & Partial<Writing>;
export type Settings = {
  template: typeof TEMPLATES[number]; inks: number; artStyle: string; font: string; cover: string; coverLines: boolean; largeNumber: boolean;
  length: typeof LENGTHS[number]; split: boolean; turn: typeof TURNS[number]; textSize: number;
  categories: Category[]; voice: typeof VOICES[number]; layout: typeof LAYOUTS[number]; quotes: boolean; code: boolean; takeaways: boolean; check: boolean; level: string; notes: string;
  days: number[]; time: string; recap: boolean; review: boolean; language: string;
  /** Off: the magazine keeps its own copy of the shared settings, so changing the usual ones does not reach it. */
  follow: boolean;
};
export const defaults: Settings = {
  template: 'poster', inks: 0, artStyle: 'risograph', font: 'grotesk', cover: 'full', coverLines: true, largeNumber: true,
  length: 'short', split: true, turn: 'slide', textSize: 18,
  categories: [], voice: 'tutor', layout: 'tutorial', quotes: true, code: true, takeaways: true, check: true, level: 'beginner', notes: '',
  days: [0, 1, 2, 3, 4, 5, 6], time: '07:30', recap: true, review: false, language: 'English', follow: true,
};

const STYLE = ['template', 'font', 'cover'] as const;
/** Settings that every magazine shares unless it has its own. Template, font and cover are one choice: the style. */
export const GROUPS = { style: STYLE, turn: ['turn'], length: ['length'], voice: ['voice'], textSize: ['textSize'], level: ['level'], language: ['language'] } as const;
export type Group = keyof typeof GROUPS;
export const groupNames = Object.keys(GROUPS) as Group[];
type Shared = typeof GROUPS[Group][number];
export type Usual = Pick<Settings, Shared>;
const SHARED = Object.values(GROUPS).flat() as Shared[];
export const usualOf = (s: Usual) => Object.fromEntries(SHARED.map(k => [k, s[k]])) as Usual;
export const sameGroup = (a: Partial<Settings>, b: Partial<Settings>, g: Group) => GROUPS[g].every(k => a[k] === b[k]);
/** What a magazine has to store: everything except the groups that match the usual settings, or simply everything when it does not follow them. */
export const ownOnly = (s: Partial<Settings>, usual: Usual) => {
  if (s.follow === false) return { ...usual, ...s };
  const drop: readonly string[] = groupNames.filter(g => sameGroup(s, usual, g)).flatMap(g => [...GROUPS[g]]);
  return Object.fromEntries(Object.entries(s).filter(([k]) => !drop.includes(k))) as Partial<Settings>;
};
export function usual(v: unknown) {
  const o = object(v, 'body', ['usual', 'everywhere']), u = object(o.usual, 'usual', SHARED);
  return { usual: usualOf(settings({ ...defaults, ...Object.fromEntries(SHARED.map(k => [k, u[k]])) })), everywhere: list(o.everywhere ?? [], 'everywhere', 0, groupNames.length).map(g => oneOf(g, 'everywhere', groupNames)) };
}

const clock = (v: unknown, name: string) => { const t = text(v, name, 5); return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : bad(`${name} must be written HH:MM`); };
const LEVELS = ['beginner', 'intermediate', 'advanced'], LANGUAGES = ['English', 'Spanish', 'French', 'German'];
const WRITING: { [K in keyof Writing]: (v: unknown, name: string) => Writing[K] } = {
  voice: (v, n) => oneOf(v, n, VOICES), layout: (v, n) => oneOf(v, n, LAYOUTS), level: (v, n) => oneOf(v, n, LEVELS), language: (v, n) => oneOf(v, n, LANGUAGES),
  quotes: (v, n) => flag(v, n), code: (v, n) => flag(v, n), takeaways: (v, n) => flag(v, n), check: (v, n) => flag(v, n),
};
const writingKeys = Object.keys(WRITING) as (keyof Writing)[];
const weekdays = (v: unknown, name: string) => [...new Set(list(v, name, 0, 7).map(d => int(d, 'day', 0, 6)))].sort();

export function settings(v: unknown): Settings {
  const o = object(v, 'settings', Object.keys(defaults));
  const time = clock(o.time, 'time'), days = weekdays(o.days, 'days');
  const categories = list(o.categories, 'categories', 0, 12).map((c, i) => {
    const n = `categories[${i}]`, x = object(c, n, ['name', 'goal', 'count', 'days', 'time', ...writingKeys]);
    return { name: text(x.name, `${n}.name`, 60), goal: text(x.goal, `${n}.goal`, 300, 0), count: int(x.count, `${n}.count`, 0, 6),
      ...(x.days !== undefined && { days: weekdays(x.days, `${n}.days`) }), ...(x.time !== undefined && { time: clock(x.time, `${n}.time`) }),
      ...Object.fromEntries(writingKeys.filter(k => x[k] !== undefined).map(k => [k, WRITING[k](x[k], `${n}.${k}`)])) };
  });
  if (new Set(categories.map(c => c.name.toLowerCase())).size < categories.length) bad('Two topics have the same name');
  // Topics that arrive together make one issue.
  for (const d of [0, 1, 2, 3, 4, 5, 6]) {
    const sizes = new Map<string, number>();
    for (const c of categories) if ((c.days ?? days).includes(d)) sizes.set(c.time ?? time, (sizes.get(c.time ?? time) ?? 0) + c.count);
    if (Math.max(0, ...sizes.values()) > MAX_LESSONS) bad(`Topics that arrive together can have up to ${MAX_LESSONS} lessons. Give one of them another time.`);
  }
  return {
    template: oneOf(o.template, 'template', TEMPLATES), inks: int(o.inks, 'inks', 0, 5),
    artStyle: oneOf(o.artStyle, 'artStyle', ['risograph', 'woodblock', 'line', 'halftone']), font: oneOf(o.font, 'font', ['grotesk', 'serif', 'mono']),
    cover: oneOf(o.cover, 'cover', ['full', 'framed', 'split']), coverLines: flag(o.coverLines, 'coverLines'), largeNumber: flag(o.largeNumber, 'largeNumber'),
    length: oneOf(o.length, 'length', LENGTHS), split: flag(o.split, 'split'), turn: oneOf(o.turn, 'turn', TURNS), textSize: int(o.textSize, 'textSize', 14, 24),
    categories, voice: oneOf(o.voice, 'voice', VOICES), layout: oneOf(o.layout, 'layout', LAYOUTS),
    quotes: flag(o.quotes, 'quotes'), code: flag(o.code, 'code'), takeaways: flag(o.takeaways, 'takeaways'), check: flag(o.check, 'check'),
    level: oneOf(o.level, 'level', LEVELS), notes: text(o.notes, 'notes', 1000, 0),
    days, time, recap: flag(o.recap, 'recap'), review: flag(o.review, 'review'),
    language: oneOf(o.language, 'language', LANGUAGES),
    // Backups made before this existed leave it out.
    follow: o.follow === undefined ? true : flag(o.follow, 'follow'),
  };
}
export function magazine(v: unknown) {
  const o = object(v, 'magazine', ['name', 'active', 'settings', 'catalog']), slug = o.catalog === undefined || o.catalog === null ? null : text(o.catalog, 'catalog', 40);
  if (slug !== null && !/^[a-z0-9-]+$/.test(slug)) bad('catalog must be a short name');
  return { catalog: slug, name: text(o.name, 'name', 40), active: o.active === undefined ? true : flag(o.active, 'active'), settings: settings(o.settings) };
}

export type Look = Partial<Pick<Settings, 'template' | 'turn' | 'textSize'>>;
export function look(v: unknown): Look {
  const o = object(v, 'look', ['template', 'turn', 'textSize']);
  return {
    ...(o.template !== undefined && { template: oneOf(o.template, 'template', TEMPLATES) }), ...(o.turn !== undefined && { turn: oneOf(o.turn, 'turn', TURNS) }),
    ...(o.textSize !== undefined && { textSize: int(o.textSize, 'textSize', 14, 24) }),
  };
}
export const saved = (v: unknown) => flag(object(v, 'body', ['saved']).saved, 'saved');
export function feedback(v: unknown) {
  const o = object(v, 'feedback', ['feel', 'text']);
  return { feel: oneOf(o.feel, 'feel', ['easy', 'right', 'hard']), text: text(o.text, 'text', 1000, 0) };
}

export type Goal = { title: string; start: string; days: number; paused: boolean };
export type Profile = { timezone: string; goal: Goal | null };
export function profile(v: unknown): Profile {
  const o = object(v, 'profile', ['timezone', 'goal']), timezone = text(o.timezone, 'timezone', 60);
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { bad('timezone is not recognised'); }
  if (o.goal === null) return { timezone, goal: null };
  const g = object(o.goal, 'goal', ['title', 'start', 'days', 'paused']);
  return { timezone, goal: { title: text(g.title, 'goal.title', 80), start: date(text(g.start, 'goal.start', 10)), days: int(g.days, 'goal.days', 1, 1000), paused: flag(g.paused, 'goal.paused') } };
}

export type PlanData = { lessons: { title: string; category: string; voice?: string; layout?: string; notes: string }[]; length?: string; template?: string };
export function plan(v: unknown, fromOwner: boolean) {
  const o = object(v, 'plan', ['magazine', 'date', 'lessons', ...(fromOwner ? ['length', 'template', 'skipped'] : [])]);
  const data: PlanData = {
    lessons: list(o.lessons, 'lessons', o.skipped ? 0 : 1, MAX_LESSONS).map((l, i) => {
      const n = `lessons[${i}]`, x = object(l, n, ['title', 'category', 'voice', 'layout', 'notes']);
      return {
        title: text(x.title, `${n}.title`, 120, fromOwner ? 0 : 1), category: text(x.category, `${n}.category`, 60), notes: text(x.notes, `${n}.notes`, 1000, 0),
        ...(x.voice !== undefined && { voice: oneOf(x.voice, `${n}.voice`, VOICES) }), ...(x.layout !== undefined && { layout: oneOf(x.layout, `${n}.layout`, LAYOUTS) }),
      };
    }),
    ...(o.length !== undefined && { length: oneOf(o.length, 'length', LENGTHS) }), ...(o.template !== undefined && { template: oneOf(o.template, 'template', TEMPLATES) }),
  };
  return { magazine: id(o.magazine, 'magazine'), date: date(text(o.date, 'date', 10)), skipped: o.skipped === undefined ? false : flag(o.skipped, 'skipped'), data };
}
export const id = (v: unknown, name: string): string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v) ? v : bad(`${name} must be an id from the brief`);

export type Lesson = {
  kind: typeof KINDS[number]; topic: string; title: string; minutes: number; body: string; quote: string; code: string; question: string; answer: string;
  takeaways: string[]; sections: { heading: string; body: string; quote: string }[];
};
export type IssueInput = { date: string; magazine?: string; plan?: string; slot?: string; title: string; length?: typeof LENGTHS[number]; number?: number; inks?: number; art?: number; lessons: Lesson[] };

export function issue(v: unknown): IssueInput {
  const o = object(v, 'issue', ['date', 'magazine', 'plan', 'slot', 'title', 'length', 'number', 'inks', 'art', 'lessons']);
  return {
    date: date(text(o.date, 'date', 10)), title: text(o.title, 'title', 90, 0),
    ...(o.magazine !== undefined && { magazine: id(o.magazine, 'magazine') }), ...(o.plan !== undefined && { plan: id(o.plan, 'plan') }), ...(o.slot !== undefined && { slot: clock(o.slot, 'slot') }),
    ...(o.length !== undefined && { length: oneOf(o.length, 'length', LENGTHS) }),
    ...(o.number !== undefined && { number: int(o.number, 'number', 1, 1_000_000) }),
    ...(o.inks !== undefined && { inks: int(o.inks, 'inks', 0, 5) }), ...(o.art !== undefined && { art: int(o.art, 'art', 0, 5) }),
    lessons: list(o.lessons, 'lessons', 1, MAX_LESSONS).map((l, i) => {
      const n = `lessons[${i}]`, x = object(l, n, ['kind', 'topic', 'title', 'minutes', 'body', 'quote', 'code', 'question', 'answer', 'takeaways', 'sections']);
      const kind = x.kind === undefined ? 'lesson' : oneOf(x.kind, `${n}.kind`, KINDS), need = (...k: string[]) => k.includes(kind) ? 1 : 0;
      const question = text(x.question, `${n}.question`, 300, need('question'));
      return {
        kind, topic: text(x.topic, `${n}.topic`, 60), title: text(x.title ?? (kind === 'question' ? question.slice(0, 90) : undefined), `${n}.title`, 90), minutes: int(x.minutes, `${n}.minutes`, 1, 30),
        body: text(x.body, `${n}.body`, 20_000, need('lesson', 'fact', 'word')), quote: text(x.quote, `${n}.quote`, 300, need('quote')), code: text(x.code, `${n}.code`, 6000, need('code')),
        question, answer: text(x.answer, `${n}.answer`, 1000, question ? 1 : 0),
        takeaways: list(x.takeaways ?? [], `${n}.takeaways`, 0, 6).map((t, j) => text(t, `${n}.takeaways[${j}]`, 200)),
        sections: list(x.sections ?? [], `${n}.sections`, 0, 10).map((t, j) => {
          const m = `${n}.sections[${j}]`, y = object(t, m, ['heading', 'body', 'quote']);
          return { heading: text(y.heading, `${m}.heading`, 90), body: text(y.body, `${m}.body`, 8000), quote: text(y.quote, `${m}.quote`, 300, 0) };
        }),
      };
    }),
  };
}
