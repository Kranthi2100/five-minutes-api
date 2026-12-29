import { loadConfig } from './config.ts';
import { postgres } from './db.ts';
import { createApp } from './server.ts';

const cfg = loadConfig(), db = postgres(), app = createApp(db, cfg);
app.listen(cfg.port, cfg.host, () => console.log(`API on http://${cfg.host}:${cfg.port}`));
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, () => app.close(() => db.close().then(() => process.exit(0))));
