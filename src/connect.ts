import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { postgres } from './db.ts';
import { migrate } from './migrate.ts';

// Asks for the database password without showing it, tests it, creates the tables, then saves it to .env.
const file = '.env', slot = '[YOUR-PASSWORD]';
const text = readFileSync(file, 'utf8'), url = /^DATABASE_URL=(.*)$/m.exec(text)?.[1]?.trim() ?? '';
const parts = /^(postgres(?:ql)?:\/\/[^:/@]+:)(.*)(@[^@]+)$/.exec(url);
if (!parts) throw new Error(`DATABASE_URL in .env should look like postgresql://name:${slot}@host/database`);

const ask = (question: string) => new Promise<string>((done, stop) => {
  if (!process.stdin.isTTY) return stop(new Error('Run this in a Terminal window'));
  process.stdout.write(question);
  process.stdin.setRawMode(true).setEncoding('utf8').resume();
  let typed = '';
  const read = (chunk: string) => {
    for (const c of chunk.replace(/\x1b\[20[01]~/g, '')) {
      if (c === '\r' || c === '\n') { process.stdin.setRawMode(false).pause().off('data', read); process.stdout.write('\n'); return done(typed.trim()); }
      if (c === '\x03') { process.stdin.setRawMode(false); process.stdout.write('\n'); process.exit(1); }
      typed = c === '\x7f' ? typed.slice(0, -1) : typed + c;
    }
  };
  process.stdin.on('data', read);
});

const password = await ask('Database password (it stays hidden): ');
if (!password) { console.error('Nothing entered. Nothing was changed.'); process.exit(1); }
const full = parts[1] + encodeURIComponent(password) + parts[3];
process.env.DATABASE_URL = full;
const db = postgres();
try {
  await db.query('SELECT 1');
  console.log('Connected securely.');
  await migrate(db);
  writeFileSync(file, text.replace(/^DATABASE_URL=.*$/m, () => `DATABASE_URL=${full}`), { mode: 0o600 });
  chmodSync(file, 0o600);
  console.log('Tables are ready and .env is saved. You can close this window.');
} catch (e) {
  console.error(`Could not connect: ${e instanceof Error ? e.message : e}\nNothing was saved. Check the password and run this again.`);
  process.exitCode = 1;
} finally { await db.close(); }
