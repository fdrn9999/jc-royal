// The member's own hands as a file (lib/handExport.ts), on SQLite with the real migrations. Who may ask, the limits and
// the answer's shape are in tests/integration/hand-export.test.ts.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { exportHands, handsCsv, handsJson } from './handExport';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from './test-sqlite';

beforeAll(loadSqlite);

const T0 = Date.UTC(2026, 11, 1);

let db: SqliteDb;

interface Stored {
  net: number;
  /** The hand's blind in its record; null for a record that cannot be read. */
  bb?: number | null;
  tournament?: { id: string; format: 'sng' | 'mtt'; level: number };
}

/** A hand of `me` (Ah As) against `rival` (Kd Kc, never shown), as the game worker records it. */
function store(n: number, { net, bb = 10, tournament }: Stored) {
  const ended = T0 + n * 60_000;
  db.prepare(
    `INSERT INTO hands (id, table_id, hand_number, started_at, ended_at, board, pot_total, engine_version, event_log, tournament_id, tournament)
     VALUES (?1, 't', ?2, ?3, ?3, '["2c","7d","9h"]', 200, 'test', ?4, ?5, ?6)`,
  ).run(`h${n}`, n, ended, bb === null ? 'unreadable' : JSON.stringify({ actions: [], blinds: { sb: bb / 2, bb } }), tournament?.id ?? null, tournament ? JSON.stringify({ format: tournament.format, level: tournament.level, bb }) : null);
  for (const [user, seat, cards, x] of [['me', 0, '["Ah","As"]', net], ['rival', 1, '["Kd","Kc"]', -net]] as const)
    db.prepare(
      `INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, went_to_showdown, ended_at, tournament_id)
       VALUES (?1, ?2, ?3, ?4, 1000, 1000 + ?5, ?5, ?6, 0, ?7, ?8)`,
    ).run(`h${n}`, user, seat, cards, x, x > 0 ? 200 : 0, ended, tournament?.id ?? null);
}

const note = (user: string, hand: string, memo: string | null, tags = 0, bookmarked = 0) =>
  db.prepare(`INSERT INTO hand_notes (user_id, hand_id, ended_at, bookmarked, tags, memo, created_at, updated_at) SELECT ?1, id, ended_at, ?4, ?3, ?5, 1, 1 FROM hands WHERE id = ?2`).run(user, hand, tags, bookmarked, memo);

const ids = (r: { hands: { handId: string }[] }) => r.hands.map((h) => h.handId);

beforeEach(() => {
  db = migratedDb();
  for (const u of ['me', 'rival']) db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES (?1, ?1 || '@test.dev', ?1 || '-nick', 'x')`).run(u);
  db.exec(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in) VALUES ('t', '=Table, one', 6, 5, 10, 200, 1000)`);
});

describe('the exported hands', () => {
  it('counts a hand in the blind it was played at, not the one the table has now', async () => {
    store(1, { net: 100 });
    store(2, { net: -45, bb: 20 });
    db.exec(`UPDATE tables SET big_blind = 500 WHERE id = 't'`);
    const { hands } = await exportHands(d1Of(db), 'me', {});
    expect(hands.map((h) => [h.handId, h.bigBlind, h.net, h.netBb])).toEqual([
      ['h2', 20, -45, -2.25],
      ['h1', 10, 100, 10],
    ]);
  });

  it('leaves the blind and the big blinds won empty where the hand has no record of them', async () => {
    store(1, { net: 100, bb: null });
    const { hands } = await exportHands(d1Of(db), 'me', {});
    expect(hands[0]).toMatchObject({ bigBlind: null, netBb: null, net: 100 });
  });

  it('marks a tournament hand with its format, tournament and level, counted from 1', async () => {
    store(1, { net: 100 });
    store(2, { net: 100, bb: 40, tournament: { id: 'tour', format: 'mtt', level: 2 } });
    const { hands } = await exportHands(d1Of(db), 'me', {});
    expect(hands.map((h) => [h.game, h.tournamentId, h.level, h.netBb])).toEqual([
      ['mtt', 'tour', 3, 2.5],
      ['cash', null, null, 10],
    ]);
  });

  it("holds the member's own cards and notes and nothing of the other players", async () => {
    store(1, { net: 100 });
    note('me', 'h1', 'my own memo', 0b11, 1);
    note('rival', 'h1', 'a memo of the rival', 0b100, 1);
    const { hands } = await exportHands(d1Of(db), 'me', {});
    expect(hands[0]).toEqual({
      handId: 'h1',
      endedAt: '2026-12-01T00:01:00.000Z',
      table: '=Table, one',
      handNumber: 1,
      game: 'cash',
      tournamentId: null,
      level: null,
      bigBlind: 10,
      position: null,
      holeCards: ['Ah', 'As'],
      board: ['2c', '7d', '9h'],
      pot: 200,
      won: 200,
      net: 100,
      netBb: 10,
      bestHand: null,
      bookmarked: true,
      tags: ['review', 'bluff'],
      memo: 'my own memo',
    });
    expect(handsCsv(hands) + handsJson(hands)).not.toMatch(/rival|Kd|Kc/);
  });

  it('takes the filters of the hand list', async () => {
    store(1, { net: 100 });
    store(2, { net: -100 });
    store(3, { net: 100 });
    note('me', 'h3', null, 0b1);
    expect(ids(await exportHands(d1Of(db), 'me', { result: 'up' }))).toEqual(['h3', 'h1']);
    expect(ids(await exportHands(d1Of(db), 'me', { tag: 'review' }))).toEqual(['h3']);
    expect(ids(await exportHands(d1Of(db), 'me', { from: T0 + 2 * 60_000 }))).toEqual(['h3', 'h2']);
  });

  it('goes on in the next file where one is full, without a hand twice or left out', async () => {
    for (let n = 1; n <= 5; n++) store(n, { net: 100 });
    // Two hands that ended at the same moment, on either side of the first file's end.
    db.exec(`UPDATE hands SET ended_at = ${T0} WHERE id IN ('h3', 'h4'); UPDATE hand_players SET ended_at = ${T0} WHERE hand_id IN ('h3', 'h4')`);
    const one = await exportHands(d1Of(db), 'me', {}, 2);
    const two = await exportHands(d1Of(db), 'me', { ...one.next! }, 2);
    const three = await exportHands(d1Of(db), 'me', { ...two.next! }, 2);
    expect([ids(one), ids(two), ids(three)]).toEqual([['h5', 'h2'], ['h1', 'h4'], ['h3']]);
    expect(three.next).toBeNull();
  });

  it('names no next file when the last hand just fills this one', async () => {
    store(1, { net: 100 });
    store(2, { net: 100 });
    expect((await exportHands(d1Of(db), 'me', {}, 2)).next).toBeNull();
  });
});

describe('the files', () => {
  it('writes one CSV row a hand, with no cell a spreadsheet would run', async () => {
    store(1, { net: -100 });
    note('me', 'h1', '=1+1\nsecond "line"', 0b11, 1);
    const csv = handsCsv((await exportHands(d1Of(db), 'me', {})).hands);
    expect(csv).toBe(
      'hand_id,ended_at_utc,table,hand_number,game,tournament_id,level,big_blind,position,hole_cards,board,pot,won,net,net_bb,best_hand,bookmarked,tags,memo\r\n' +
        `h1,2026-12-01T00:01:00.000Z,"'=Table, one",1,cash,,,10,,Ah As,2c 7d 9h,200,0,-100,-10,,yes,review bluff,"'=1+1\nsecond ""line"""\r\n`,
    );
  });

  it('writes the same hands as JSON', async () => {
    store(1, { net: 100 });
    const { hands } = await exportHands(d1Of(db), 'me', {});
    expect(JSON.parse(handsJson(hands))).toEqual({ hands });
  });
});
