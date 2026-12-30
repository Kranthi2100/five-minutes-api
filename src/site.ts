import { readdirSync, readFileSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { extname, join, relative, sep } from 'node:path';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Serves the built app. Files are read once at startup, so a request can never reach the disk. */
export function site(dir: string) {
  const files = new Map<string, { type: string; body: Buffer }>();
  if (dir) for (const f of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    const full = join(dir, f), type = TYPES[extname(f)];
    if (type && statSync(full).isFile()) files.set(`/${relative(dir, full).split(sep).join('/')}`, { type, body: readFileSync(full) });
  }
  // A page like landing.html also answers at /landing, so the address can be short.
  for (const [path, f] of [...files]) if (path.endsWith('.html') && path !== '/index.html') files.set(path.slice(0, -5), f);
  if (dir && !files.has('/index.html')) throw new Error(`WEB_DIR has no index.html: ${dir}`);
  return (method: string | undefined, path: string, res: ServerResponse): boolean => {
    const f = method === 'GET' || method === 'HEAD' ? files.get(path === '/' ? '/index.html' : path) : undefined;
    if (!f) return false;
    res.setHeader('Content-Type', f.type);
    res.setHeader('Content-Length', f.body.length);
    res.setHeader('Content-Security-Policy', POLICY);
    res.setHeader('Cache-Control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.end(method === 'HEAD' ? undefined : f.body);
    return true;
  };
}
