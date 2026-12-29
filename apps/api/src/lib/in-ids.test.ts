import { createDb, schema } from '@jc/db';
import { beforeAll, expect, it } from 'vitest';
import { inIds } from './in-ids';
import { d1Of, loadSqlite, migratedDb } from './test-sqlite';

beforeAll(loadSqlite);

it('finds the rows of a list longer than one query may bind values for, and none for an empty list', async () => {
  const db = migratedDb();
  const add = db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES (?1, ?1 || '@x.dev', ?1, 'x')`);
  for (let i = 0; i < 150; i++) add.run(`u-${i}`);
  const orm = createDb(d1Of(db));
  const find = async (ids: string[]) => (await orm.select({ id: schema.users.id }).from(schema.users).where(inIds(schema.users.id, ids))).map((r) => r.id);
  const ids = Array.from({ length: 120 }, (_, i) => `u-${i}`);
  expect((await find([...ids, 'nobody', `quote'"`])).sort()).toEqual([...ids].sort());
  expect(await find([])).toEqual([]);
});
