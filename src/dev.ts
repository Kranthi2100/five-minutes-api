import { mkdirSync } from 'node:fs';
import { loadConfig } from './config.ts';
import { embedded } from './db.ts';
import { migrate } from './migrate.ts';
import { createApp } from './server.ts';
import { nameAdmin } from './store.ts';

// Local development with no database account: Postgres runs inside this process and saves to .data/
mkdirSync('.data', { recursive: true, mode: 0o700 });
const cfg = loadConfig(), db = await embedded('.data/pg');
await migrate(db);
if (cfg.admin) await nameAdmin(db, cfg.admin);
const app = createApp(db, cfg);
app.listen(cfg.port, '127.0.0.1', () => console.log(`API on http://127.0.0.1:${cfg.port} with a local database in .data/`));
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => { app.closeAllConnections(); app.close(() => db.close().then(() => process.exit(0))); });
