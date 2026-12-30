import { sql } from './analytics-helpers';

const HOUR = 3_600_000;

/**
 * Finished hands of `hero` in every kind the statistics filter tells apart, stored the way the game worker stores them:
 * three cash hands at a big blind of 10 (+30), two at 2,000 (−4,000), one with no blind on record (as hands were before
 * the column existed, +7), and two of an SNG (+900 tournament chips). None is older than a day.
 */
export function seedKinds(hero: string) {
  const key = `e2e-sf-${hero.slice(0, 8)}`;
  const now = Date.now();
  const hands: [bb: number | null, net: number, sng: boolean][] = [
    [10, 10, false],
    [10, 10, false],
    [10, 10, false],
    [2000, -3000, false],
    [2000, -1000, false],
    [null, 7, false],
    [100, 400, true],
    [100, 500, true],
  ];
  const at = (i: number) => now - (i + 1) * HOUR;
  const tn = (sng: boolean) => (sng ? `'${key}-t'` : 'NULL');
  sql(
    `INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, status, room_type) VALUES ('${key}', 'E2E Stats Filter', 6, 5, 10, 100, 1000, 'closed', 'official');` +
      `INSERT INTO tournaments (id, name, status, capacity, min_players, start_stack, levels, level_ms, turn_seconds, tb_enabled, tb_initial_ms, tb_max_ms, tb_unit_ms, tb_refill_hands, tb_refill_ms, min_hands, require_verified, auto_start, format, record_hands, started_at) ` +
      `VALUES ('${key}-t', 'E2E SNG', 'finished', 6, 2, 1500, '[{"sb":50,"bb":100}]', 300000, 20, 1, 30000, 60000, 10000, 10, 5000, 0, 0, 1, 'sng', 1, ${now - 9 * HOUR});` +
      `INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at) VALUES ('${key}-t', '${hero}', 'eliminated', ${now - 9 * HOUR});` +
      `INSERT INTO hands (id, table_id, hand_number, started_at, ended_at, board, pot_total, engine_version, event_log, tournament_id) VALUES ` +
      hands.map(([, , sng], i) => `('${key}-${i}', '${key}', ${i + 1}, ${at(i) - 60_000}, ${at(i)}, '[]', 100, 'e2e', '{"actions":[]}', ${tn(sng)})`).join(', ') +
      ';' +
      `INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, went_to_showdown, ended_at, position, vpip, pfr, saw_flop, pot_won, big_blind, tournament_id) VALUES ` +
      hands.map(([bb, net, sng], i) => `('${key}-${i}', '${hero}', 0, '["Ah","5d"]', 10000, ${10000 + net}, ${net}, ${net > 0 ? net : 0}, 0, ${at(i)}, 'BTN', 1, 0, 0, ${net > 0 ? net : 0}, ${bb ?? 'NULL'}, ${tn(sng)})`).join(', ') +
      ';',
  );
}
