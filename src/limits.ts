import { HttpError } from './validate.ts';

/** Fixed-window counters in memory. Running several copies of the API? Move these to a shared store. */
export function limiter(now: () => number = Date.now) {
  const seen = new Map<string, { n: number; until: number }>();
  return (key: string, max: number, seconds: number) => {
    const t = now();
    if (seen.size > 20_000) for (const [k, v] of seen) if (v.until <= t) seen.delete(k);
    let e = seen.get(key);
    if (!e || e.until <= t) seen.set(key, e = { n: 0, until: t + seconds * 1000 });
    if (++e.n > max) throw new HttpError(429, 'slow_down', `Too many requests. Try again in ${Math.ceil((e.until - t) / 1000)} seconds.`);
  };
}
