import { beforeAll, describe, expect, it } from 'vitest';
import { openMismatch } from './economy';
import { d1Of, loadSqlite, migratedDb } from './test-sqlite';

beforeAll(loadSqlite);

describe('a mismatch found by two checks at once', () => {
  it('is recorded once while it is open, and again for another difference or after it was resolved', async () => {
    const db = migratedDb();
    const d1 = d1Of(db);
    const wallet = (subjectId: string, actual: number) => openMismatch(d1, { scope: 'user_ledger', subjectId, expected: 1000, actual, detail: 'x' });
    const open = () => db.prepare('SELECT subject_id AS id, actual, created_at > 0 AS dated FROM reconciliation_events WHERE resolved_at IS NULL ORDER BY rowid').all();

    // Both checks had read the open events before either wrote.
    expect(await Promise.all([wallet('u-1', 1300), wallet('u-1', 1300)])).toEqual([true, false]);
    // The member kept playing between the two: the same difference, of other amounts.
    expect(await openMismatch(d1, { scope: 'user_ledger', subjectId: 'u-1', expected: 400, actual: 700, detail: 'x' })).toBe(false);
    expect(await wallet('u-1', 1200)).toBe(true);
    expect(await wallet('u-2', 1300)).toBe(true);
    expect(await openMismatch(d1, { scope: 'table', subjectId: 'u-1', expected: 1, actual: 301, detail: 'x' })).toBe(true);
    expect(open()).toEqual([
      { id: 'u-1', actual: 1300, dated: 1 },
      { id: 'u-1', actual: 1200, dated: 1 },
      { id: 'u-2', actual: 1300, dated: 1 },
      { id: 'u-1', actual: 301, dated: 1 },
    ]);
    db.exec(`UPDATE reconciliation_events SET resolved_at = 1, resolution = 'revert'`);
    expect(await wallet('u-1', 1300)).toBe(true);
    expect(open()).toHaveLength(1);
  });
});
