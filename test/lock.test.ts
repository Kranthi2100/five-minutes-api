import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from './helper.ts';

test('every table is closed to other database roles, even with read access granted', async () => {
  const s = await start();
  await s.join('ann');
  const open = await s.db.query("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity");
  assert.deepEqual(open.rows, []);
  await s.db.exec('CREATE ROLE anon; GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon; SET ROLE anon;');
  assert.deepEqual((await s.db.query('SELECT * FROM users')).rows, []);
  await s.db.exec('RESET ROLE');
  assert.equal((await s.db.query('SELECT * FROM users')).rows.length, 1);
  await s.stop();
});
