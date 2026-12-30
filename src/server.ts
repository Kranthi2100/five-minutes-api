import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createAi } from './ai.ts';
import { exportLibrary, importLibrary } from './backup.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { limiter } from './limits.ts';
import { sameSecret } from './secrets.ts';
import { site } from './site.ts';
import { addStarter, fillNew } from './starter.ts';
import * as store from './store.ts';
import { feedback, HttpError, int, issue, look, magazine, object, oneOf, plan, profile, saved, text, usual } from './validate.ts';

const MAX_BODY = 256 * 1024;

const MAX_BACKUP = 12 * 1024 * 1024;

async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'json_only', 'Send application/json');
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new HttpError(413, 'too_large', `Request is larger than ${max >> 10} KB`); parts.push(c); }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))); } catch { throw new HttpError(400, 'bad_json', 'Body is not valid JSON'); }
}
const uuid = (s: string) => { if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s)) throw new HttpError(404, 'not_found', 'Not found'); return s; };

/** One home or phone gets a whole IPv6 block, so limits count the block rather than each address. */
const network = (ip: string) => { const a = ip.replace(/^::ffff:/i, ''); return a.includes(':') ? a.split('::')[0]!.split(':').slice(0, 4).join(':') : a; };

type Ctx = { req: IncomingMessage; res: ServerResponse; params: string[]; ip: string; body: (max?: number) => Promise<unknown> };
type Reply = { status?: number; body?: unknown };
type User = { id: string; username: string; owner: boolean };

export function createApp(db: Db, cfg: Config) {
  const ai = createAi(db, cfg), limit = limiter(), serveFile = site(cfg.webDir), needsCode = cfg.signups === 'first' && !!cfg.setupCode;
  // The __Host- prefix makes browsers refuse the cookie unless it is https-only and tied to this exact host.
  const cookieName = cfg.secure ? '__Host-fm_session' : 'fm_session';
  const setCookie = (res: ServerResponse, value: string, age: number) =>
    res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${cfg.secure ? '; Secure' : ''}`);
  const sessionId = (req: IncomingMessage) => req.headers.cookie?.split(';').map(c => c.trim()).find(c => c.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);

  const routes: [string, RegExp, (c: Ctx) => Promise<Reply>][] = [];
  const add = (method: string, path: string, fn: (c: Ctx) => Promise<Reply>) =>
    routes.push([method, new RegExp(`^${path.replace(/:\w+/g, '([\\w-]{1,64})')}$`), fn]);

  /** Browser requests that change something must come from our own pages. */
  const sameOrigin = (req: IncomingMessage) => { if (req.headers.origin !== cfg.appOrigin) throw new HttpError(403, 'wrong_origin', 'Request came from another site'); };
  const web = (method: string, path: string, fn: (c: Ctx, u: User) => Promise<Reply>) => add(method, path, async c => {
    if (method !== 'GET') sameOrigin(c.req);
    const id = sessionId(c.req), user = id ? await store.sessionUser(db, id) : undefined;
    if (!user) throw new HttpError(401, 'signed_out', 'Sign in first');
    limit(`user:${user.id}`, 300, 60);
    return fn(c, user);
  });
  const boss = (method: string, path: string, fn: (c: Ctx, u: User) => Promise<Reply>) => web(method, path, async (c, u) => { if (!u.owner) throw new HttpError(403, 'owner_only', 'Only the owner can do this'); return fn(c, u); });
  /** The AI's token opens the agent routes and nothing else. */
  const agent = (method: string, path: string, fn: (c: Ctx, t: { id: string; userId: string }) => Promise<Reply>) => add(method, path, async c => {
    limit(`agent-ip:${c.ip}`, 240, 60);
    const token = /^Bearer (fm_[\w-]{43})$/.exec(c.req.headers.authorization ?? '')?.[1];
    const owner = token ? await store.tokenOwner(db, token) : undefined;
    if (!owner) { c.res.setHeader('WWW-Authenticate', 'Bearer'); throw new HttpError(401, 'bad_token', 'Token is missing, expired or revoked'); }
    limit(`token:${owner.id}`, 120, 60);
    return fn(c, owner);
  });

  const credentials = async (c: Ctx, minimum: number) => {
    const b = object(await c.body(), 'body', minimum > 1 ? ['username', 'password', 'code'] : ['username', 'password']);
    const username = text(b.username, 'username', 40).toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new HttpError(422, 'invalid', 'Username needs 3 to 40 letters, numbers, dots, dashes or underscores');
    if (typeof b.password !== 'string' || b.password.length > 200) throw new HttpError(422, 'invalid', 'Password must be text of up to 200 characters');
    if (b.password.length < minimum) throw new HttpError(422, 'invalid', `Password needs at least ${minimum} characters`);
    return { username, password: b.password, code: typeof b.code === 'string' ? b.code.slice(0, 200) : '' };
  };
  const begin = async (c: Ctx, userId: string) => {
    const old = sessionId(c.req);
    if (old) await store.endSession(db, old);
    setCookie(c.res, await store.startSession(db, userId), store.SESSION_DAYS * 86_400);
  };

  add('GET', '/v1/health', async () => { await db.query('SELECT 1'); return { body: { ok: true } }; });
  add('GET', '/v1/setup', async () => ({ body: { canSignUp: cfg.signups === 'open' || !await store.hasOwner(db), needsCode } }));
  add('POST', '/v1/account', async c => {
    sameOrigin(c.req); limit(`signup:${c.ip}`, 10, 3600);
    const { username, password, code } = await credentials(c, 12);
    if (cfg.signups === 'first' && await store.hasOwner(db)) { if (!await store.inviteWorks(db, code)) throw new HttpError(403, 'signups_closed', 'You need an invite that has not been used or expired'); }
    else if (needsCode && !sameSecret(code, cfg.setupCode)) throw new HttpError(403, 'wrong_code', 'That setup code is not right');
    await begin(c, await store.signUp(db, username, password, cfg.signups, code, cfg.admin));
    return { status: 201, body: { username } };
  });
  add('POST', '/v1/session', async c => {
    sameOrigin(c.req); limit(`login-ip:${c.ip}`, 30, 900);
    const { username, password } = await credentials(c, 1);
    limit(`login:${c.ip}:${username}`, 8, 900); limit(`login-user:${username}`, 100, 3600);
    await begin(c, await store.signIn(db, username, password));
    return { body: { username } };
  });
  web('DELETE', '/v1/session', async c => { await store.endSession(db, sessionId(c.req)!); setCookie(c.res, '', 0); return { status: 204 }; });
  web('GET', '/v1/me', async (_, u) => ({ body: { username: u.username, owner: u.owner } }));

  boss('GET', '/v1/people', async (_, u) => ({ body: await store.listPeople(db, u.id) }));
  boss('DELETE', '/v1/people/:id', async c => { await store.removePerson(db, uuid(c.params[0]!)); return { status: 204 }; });
  boss('POST', '/v1/invites', async (_, u) => { limit(`invite:${u.id}`, 20, 3600); return { status: 201, body: await store.createInvite(db, u.id) }; });
  boss('DELETE', '/v1/invites/:id', async c => { await store.cancelInvite(db, uuid(c.params[0]!)); return { status: 204 }; });
  web('POST', '/v1/backup', async (_, u) => { limit(`backup:${u.id}`, 20, 3600); return { body: await exportLibrary(db, u.id) }; });
  web('POST', '/v1/restore', async (c, u) => { limit(`restore:${u.id}`, 10, 3600); return { body: await importLibrary(db, u.id, await c.body(MAX_BACKUP)) }; });

  const done = { status: 204 };
  web('GET', '/v1/library', async (_, u) => { const [all, use] = await Promise.all([store.library(db, u.id), store.aiUse(db, u.id)]); 
    // What the app's AI should write now. Someone's own AI finds out from the brief instead.
    const due = ai.on && use.writer === 'app' ? (await store.brief(db, u.id)).due.map(d => ({ name: d.name, topics: [...new Set(d.lessons.map(l => l.category))] })) : [];
    return { body: { ...all, ai: { ...use, on: ai.on, due } } };
  });
  /** The app's own AI. Its key never leaves the server, and every call is paid from the person's credit. */
  const paid = (id: string) => { limit(`ai:${id}`, 60, 3600); if (!ai.on) throw new HttpError(503, 'ai_off', 'The app’s AI is not set up on this server'); };
  web('PUT', '/v1/writer', async (c, u) => { await store.saveWriter(db, u.id, oneOf(object(await c.body(), 'body', ['writer']).writer, 'writer', ['app', 'own'])); return done; });
  web('POST', '/v1/write', async (_, u) => { paid(u.id); return { body: await ai.writeNext(u.id) }; });
  web('POST', '/v1/errors', async (c, u) => {
    limit(`err:${u.id}`, 20, 3600);
    const b = object(await c.body(4096), 'body', ['at', 'message', 'agent']);
    await store.addError(db, u.id, text(b.at, 'at', 80), text(b.message, 'message', 300), typeof b.agent === 'string' ? b.agent.slice(0, 160) : '');
    return done;
  });
  boss('GET', '/v1/errors', async () => ({ body: await store.listErrors(db) }));
  boss('DELETE', '/v1/errors', async () => { await store.clearErrors(db); return done; });
  web('GET', '/v1/chat', async (_, u) => ({ body: await store.listChat(db, u.id, 60) }));
  web('POST', '/v1/chat', async (c, u) => { paid(u.id); return { body: await ai.chat(u.id, text(object(await c.body(), 'body', ['text']).text, 'text', 1000)) }; });
  web('DELETE', '/v1/chat', async (_, u) => { await store.clearChat(db, u.id); return done; });
  web('PUT', '/v1/profile', async (c, u) => { await store.saveProfile(db, u.id, profile(await c.body())); return done; });
  web('PUT', '/v1/usual', async (c, u) => { const b = usual(await c.body()); await store.saveUsual(db, u.id, b.usual, b.everywhere); return done; });
  web('POST', '/v1/starter', async (_, u) => { limit(`starter:${u.id}`, 20, 3600); return { body: await addStarter(db, u.id) }; });
  web('POST', '/v1/magazines', async (c, u) => { const m = await store.addMagazine(db, u.id, magazine(await c.body())); await fillNew(db, u.id, m.id); return { status: 201, body: m }; });
  web('PUT', '/v1/magazines/:id', async (c, u) => { await store.saveMagazine(db, u.id, uuid(c.params[0]!), magazine(await c.body())); return done; });

  web('GET', '/v1/tokens', async (_, u) => ({ body: await store.listTokens(db, u.id) }));
  web('POST', '/v1/tokens', async (c, u) => {
    limit(`mint:${u.id}`, 20, 3600);
    const b = object(await c.body(), 'body', ['name', 'days']);
    const days = Number(oneOf(String(b.days), 'days', ['30', '90', '365']));
    const made = await store.createToken(db, u.id, text(b.name, 'name', 60), days);
    // Whoever connects their own AI wants it to do the writing. They can switch back in Studio.
    await store.saveWriter(db, u.id, 'own');
    return { status: 201, body: made };
  });
  web('DELETE', '/v1/tokens/:id', async (c, u) => { await store.revokeToken(db, u.id, uuid(c.params[0]!)); return { status: 204 }; });

  web('GET', '/v1/issues/:id', async (c, u) => ({ body: await store.getIssue(db, u.id, uuid(c.params[0]!)) }));
  web('DELETE', '/v1/issues/:id', async (c, u) => { await store.deleteIssue(db, u.id, uuid(c.params[0]!)); return done; });
  web('POST', '/v1/issues/:id/publish', async (c, u) => { await store.publishDraft(db, u.id, uuid(c.params[0]!)); return done; });
  web('PUT', '/v1/issues/:id/look', async (c, u) => { await store.saveLook(db, u.id, uuid(c.params[0]!), look(await c.body())); return done; });
  web('PUT', '/v1/issues/:id/saved', async (c, u) => { await store.saveIssue(db, u.id, uuid(c.params[0]!), saved(await c.body())); return done; });
  web('PUT', '/v1/issues/:id/feedback', async (c, u) => { await store.saveFeedback(db, u.id, uuid(c.params[0]!), feedback(await c.body())); return done; });
  web('POST', '/v1/issues/:id/lessons/:n/read', async (c, u) => { await store.markRead(db, u.id, uuid(c.params[0]!), int(Number(c.params[1]), 'lesson', 0, 11)); return done; });

  web('POST', '/v1/plan', async (c, u) => ({ status: 201, body: await store.addPlan(db, u.id, plan(await c.body(), true)) }));
  web('DELETE', '/v1/plan/:id', async (c, u) => { await store.deletePlan(db, u.id, uuid(c.params[0]!)); return done; });
  web('PUT', '/v1/plan/:id', async (c, u) => { await store.savePlan(db, u.id, uuid(c.params[0]!), plan(await c.body(), true)); return done; });
  web('POST', '/v1/requests', async (c, u) => { await store.addRequest(db, u.id, text(object(await c.body(), 'body', ['text']).text, 'text', 500)); return done; });
  web('DELETE', '/v1/requests/:id', async (c, u) => { await store.deleteRequest(db, u.id, uuid(c.params[0]!)); return done; });

  agent('GET', '/v1/agent/brief', async (_, t) => ({ body: await store.brief(db, t.userId) }));
  agent('POST', '/v1/agent/issues', async (c, t) => {
    const input = issue(await c.body()), { timezone } = await store.getProfile(db, t.userId);
    if (input.date > store.dayIn(timezone, 1)) throw new HttpError(422, 'invalid', 'date can be at most one day ahead');
    const out = await store.pushIssue(db, t, input);
    const { id: _, ...told } = out;
    return { status: out.created ? 201 : 200, body: told };
  });
  agent('POST', '/v1/agent/plan', async (c, t) => {
    const p = plan(await c.body(), false), { timezone } = await store.getProfile(db, t.userId);
    if (p.date < store.dayIn(timezone) || p.date > store.dayIn(timezone, 31)) throw new HttpError(422, 'invalid', 'date must be within the next 31 days');
    await store.suggestPlan(db, t.userId, p);
    return done;
  });
  agent('POST', '/v1/agent/requests/:id/done', async (c, t) => { await store.answerRequest(db, t.userId, uuid(c.params[0]!), text(object(await c.body(), 'body', ['reply']).reply, 'reply', 500)); return done; });

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 16 * 1024 }, async (req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (cfg.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const send = ({ status = 200, body }: Reply) => {
      res.statusCode = status;
      if (body === undefined) return res.end();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(body));
    };
    if (serveFile(req.method, path, res)) return;
    try {
      const ip = network((cfg.ipHeader && String(req.headers[cfg.ipHeader] ?? '').trim().slice(0, 64)) || req.socket.remoteAddress || 'unknown');
      const here = routes.filter(r => r[1].test(path)), route = here.find(r => r[0] === req.method);
      if (!route) throw here.length ? new HttpError(405, 'wrong_method', 'Method not allowed') : new HttpError(404, 'not_found', 'Not found');
      send(await route[2]({ req, res, ip, params: route[1].exec(path)!.slice(1), body: (max = MAX_BODY) => readJson(req, max) }));
    } catch (e) {
      if (!req.complete) res.setHeader('Connection', 'close');
      if (e instanceof HttpError) return send({ status: e.status, body: { error: e.code, message: e.message } });
      // Logged without the URL query, body, cookies or token.
      console.error(req.method, path, e instanceof Error ? e.stack : e);
      send({ status: 500, body: { error: 'server_error', message: 'Something went wrong' } });
    }
  });
  return server;
}
