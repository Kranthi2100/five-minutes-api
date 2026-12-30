import { loadConfig } from './config.ts';
import { postgres } from './db.ts';
import { createApp } from './server.ts';
import { nameAdmin } from './store.ts';

const cfg = loadConfig(), db = postgres(), app = createApp(db, cfg);
if (cfg.admin && !await nameAdmin(db, cfg.admin)) console.log('ADMIN_USERNAME does not match an account yet, so the admin has not changed');
app.listen(cfg.port, cfg.host, () => console.log(`API on http://${cfg.host}:${cfg.port}`));
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => app.close(() => db.close().then(() => process.exit(0))));
