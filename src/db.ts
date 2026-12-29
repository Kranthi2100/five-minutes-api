import pg from 'pg';
import { databaseConfig } from './config.ts';

export type Row = Record<string, any>;
export type Queryable = { query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }> };
export type Db = Queryable & {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<unknown>;
  close(): Promise<void>;
};

export function postgres(): Db {
  const pool = new pg.Pool({ ...databaseConfig(), max: 10, connectionTimeoutMillis: 30_000, idleTimeoutMillis: 30_000, statement_timeout: 10_000 });
  pool.on('error', e => console.error('database connection error', e.message));
  return {
    query: (sql, params) => pool.query(sql, params as any[]),
    exec: sql => pool.query(sql),
    close: () => pool.end(),
    async tx(fn) {
      const c = await pool.connect();
      let broken: Error | undefined;
      try {
        await c.query('BEGIN');
        const out = await fn({ query: (sql, params) => c.query(sql, params as any[]) });
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch((r: Error) => { broken = r; });
        throw e;
      } finally { c.release(broken); }
    },
  };
}

/** Postgres compiled to run inside Node. Local development and tests only. */
export async function embedded(dir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const p = await PGlite.create(dir);
  return {
    query: (sql, params) => p.query<Row>(sql, params as any[]),
    exec: sql => p.exec(sql),
    close: () => p.close(),
    tx: fn => p.transaction(t => fn({ query: (sql, params) => t.query<Row>(sql, params as any[]) })) as Promise<any>,
  };
}
