// The hand list's pot size filter (lib/handNotes.ts) on SQLite with the real migrations: the hands are stored as the game
// worker records them and filled by HAND_STATS_SQL, whose pots the statistics page counts. Everything else about the list
// is in tests/integration/hand-notes.test.ts.
import { HAND_STATS_SQL } from '@jc/db';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listHands } from './handNotes';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from './test-sqlite';

beforeAll(loadSqlite);

const T0 = Date.UTC(2026, 11, 1);

let db: SqliteDb;

/** A hand of the table at 5/10; `put` and `won`: what each member (me, a, b) paid in and got, the uncalled chips too. */
function store(n: number, put: number[], won: number[]) {
  const id = `h${n}`;
  const ended = T0 + n * 60_000;
  db.prepare(
    `INSERT INTO hands (id, table_id, hand_number, started_at, ended_at, board, pot_total, engine_version, event_log) VALUES (?1, 't', ?2, ?3, ?3, '[]', ?4, 'test', ?5)`,
  ).run(id, n, ended, won.reduce((a, x) => a + x, 0), JSON.stringify({ actions: [], blinds: { sb: 5, bb: 10 } }));
  put.forEach((p, seat) =>
    db
      .prepare(
        `INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, went_to_showdown, ended_at)
         VALUES (?1, ?2, ?3, '["As","Ah"]', 1000, 1000 + ?4, ?4, ?5, 0, ?6)`,
      )
      .run(id, ['me', 'a', 'b'][seat], seat, won[seat]! - p, won[seat], ended),
  );
}

const listed = async (minPot?: number) => (await listHands(d1Of(db), 'me', { limit: 20, minPot })).map((h) => h.id);

beforeEach(() => {
  db = migratedDb();
  for (const u of ['me', 'a', 'b']) db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES (?1, ?1 || '@test.dev', ?1, 'x')`).run(u);
  db.exec(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in) VALUES ('t', 't', 6, 5, 10, 200, 1000)`);
  // All in for 1,000 and the big blind folds: 990 come back uncalled, the pot is 20.
  store(1, [1000, 10], [1010, 0]);
  // Two called all-ins: 2,000.
  store(2, [1000, 1000], [2000, 0]);
  // A raise to 300 folds to a shove of 1,000: 700 come back, the pot is 600.
  store(3, [300, 1000], [0, 1300]);
});

describe('the pot size filter', () => {
  it('counts the pot that was played for, without the chips handed back uncalled', async () => {
    db.exec(HAND_STATS_SQL);
    expect(await listed()).toEqual(['h3', 'h2', 'h1']);
    expect(await listed(20)).toEqual(['h3', 'h2']);
    expect(await listed(50)).toEqual(['h3', 'h2']);
    expect(await listed(100)).toEqual(['h2']);
  });

  it('takes the whole pot of a hand whose statistics are not filled yet', async () => {
    expect(await listed(100)).toEqual(['h3', 'h2', 'h1']);
  });
});
