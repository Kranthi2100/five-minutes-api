import { readdirSync, readFileSync } from 'node:fs';
import { postgres, type Db } from './db.ts';

const dir = new URL('../migrations/', import.meta.url);

export async function migrate(db: Db) {
  await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const name of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    const done = await db.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name]);
    if (done.rows.length) continue;
    if (!/^[\w.-]+$/.test(name)) throw new Error(`Unexpected migration name: ${name}`);
    await db.exec(`BEGIN;\n${readFileSync(new URL(name, dir), 'utf8')}\nINSERT INTO schema_migrations (name) VALUES ('${name}');\nCOMMIT;`);
    console.log(`applied ${name}`);
  }
}

if (import.meta.main) {
  const db = postgres();
  try { await migrate(db); console.log('database is up to date'); } finally { await db.close(); }
}
