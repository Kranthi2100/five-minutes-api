import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.ts';
import { embedded } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { createApp } from '../src/server.ts';

export const ORIGIN = 'http://localhost:5173';
export const lesson = (x = {}) => ({ topic: 'AI Agents', title: 'Tool calling', minutes: 2, body: 'First.\n\nSecond.', question: 'Who runs it?', answer: 'Your code.', ...x });

export async function start(env: Record<string, string> = {}) {
  const db = await embedded(), log = console.log;
  console.log = () => {}; await migrate(db); await migrate(db); console.log = log;
  const app = createApp(db, loadConfig({ SIGNUPS: 'open', ...env }));
  await new Promise<void>(r => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, o: { cookie?: string; token?: string; body?: unknown; raw?: string; headers?: Record<string, string> } = {}) => {
    const res = await fetch(base + path, {
      method, body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
      headers: { ...(!o.token && { origin: ORIGIN }), ...((o.body !== undefined || o.raw !== undefined) && { 'content-type': 'application/json' }), ...(o.cookie && { cookie: o.cookie }), ...(o.token && { authorization: `Bearer ${o.token}` }), ...o.headers },
    });
    const t = await res.text();
    return { status: res.status, body: t ? JSON.parse(t) : undefined, headers: res.headers };
  };
  const join = async (username: string) => {
    const r = await call('POST', '/v1/account', { body: { username, password: `${username}-correct-horse` } });
    return r.headers.get('set-cookie')!.split(';')[0]!;
  };
  const mint = async (cookie: string) => (await call('POST', '/v1/tokens', { cookie, body: { name: 'Claude', days: 90 } })).body as { id: string; token: string };
  return { db, call, join, mint, stop: async () => { app.closeAllConnections(); await new Promise(r => app.close(r)); await db.close(); } };
}
