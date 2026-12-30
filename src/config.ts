import { readFileSync } from 'node:fs';

export type Config = {
  appOrigin: string; secure: boolean; host: string; port: number;
  signups: 'first' | 'open'; setupCode: string; ipHeader: string; webDir: string;
  /** The username of the only person who can invite others and see what the AI costs. */
  admin: string;
  /** Turns on the app's own AI. Kept on the server and never sent to a browser. */
  aiKey: string; aiUrl: string;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const url = new URL(env.APP_ORIGIN || env.RENDER_EXTERNAL_URL || 'http://localhost:5173');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new Error('APP_ORIGIN must use https outside localhost');
  const signups = env.SIGNUPS || 'first';
  if (signups !== 'first' && signups !== 'open') throw new Error('SIGNUPS must be "first" or "open"');
  const setupCode = env.SETUP_CODE || '';
  // On the internet, "the first person to arrive owns the library" is only safe with a secret.
  if (!local && signups === 'first' && setupCode.length < 20) throw new Error('Set SETUP_CODE to at least 20 random characters, so only you can create the first account');
  return {
    appOrigin: url.origin, secure: url.protocol === 'https:', host: env.HOST || '127.0.0.1',
    port: Number(env.PORT || 8787), signups, setupCode, ipHeader: (env.CLIENT_IP_HEADER || '').toLowerCase(), webDir: env.WEB_DIR || '',
    admin: (env.ADMIN_USERNAME || '').trim().toLowerCase(), aiKey: (env.ANTHROPIC_API_KEY || '').trim(), aiUrl: env.ANTHROPIC_BASE_URL || '',
  };
}

export function databaseConfig(env: Record<string, string | undefined> = process.env) {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is missing. Copy .env.example to .env and fill it in.');
  const url = new URL(env.DATABASE_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  // TLS is decided here, not by the URL, so a pasted "sslmode=no-verify" cannot switch off certificate checks.
  for (const k of [...url.searchParams.keys()]) if (k.startsWith('ssl') || k === 'uselibpqcompat') url.searchParams.delete(k);
  // Skipping certificates is allowed only on Fly's private network, where traffic already travels inside WireGuard.
  const inside = env.DATABASE_PRIVATE === '1';
  if (inside && !/\.(flympg\.net|internal)$/.test(url.hostname)) throw new Error('DATABASE_PRIVATE=1 only works with a private .flympg.net or .internal address');
  const ca = env.DATABASE_CA_FILE ? readFileSync(env.DATABASE_CA_FILE, 'utf8') : undefined;
  return { connectionString: url.href, ssl: local || inside ? false as const : { rejectUnauthorized: true, ...(ca && { ca }) } };
}
