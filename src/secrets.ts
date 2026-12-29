import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const sameSecret = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
export const secret = (prefix = '') => prefix + randomBytes(32).toString('base64url');

// OWASP scrypt settings: 32 MB per hash. At most four run at once, so sign-in floods cannot exhaust memory.
const N = 2 ** 15, r = 8, p = 3;
let running = 0;
const waiting: (() => void)[] = [];

async function derive(password: string, salt: Buffer): Promise<Buffer> {
  if (running >= 4) await new Promise<void>(go => waiting.push(go)); else running++;
  try {
    return await new Promise((ok, no) => scrypt(password.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? no(e) : ok(k)));
  } finally { const next = waiting.shift(); if (next) next(); else running--; }
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await derive(password, salt)).toString('base64')}`;
}

const decoy = `scrypt$${randomBytes(16).toString('base64')}$${randomBytes(32).toString('base64')}`;

/** Does the same work when the account does not exist, so timing does not reveal usernames. */
export async function checkPassword(password: string, stored?: string) {
  const [, salt = '', key = ''] = (stored ?? decoy).split('$');
  const same = timingSafeEqual(await derive(password, Buffer.from(salt, 'base64')), Buffer.from(key, 'base64'));
  return same && stored !== undefined;
}
