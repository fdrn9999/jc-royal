import { sql } from './analytics-helpers';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Hands of the long session, and the short ones without a hand that follow it on the list. */
export const LONG_HANDS = 40;
export const SHORT_SESSIONS = 25;

/**
 * Closed sessions of `hero` on a closed 5/10 table, stored the way the game worker stores them, oldest first: the newest is two hours
 * and ten minutes of LONG_HANDS hands against `villain`, `short` older ones had no hand. Returns the long one's
 * id, the running result after each of its hands, and its result.
 */
export function seedSessions(hero: string, villain: string, short = SHORT_SESSIONS) {
  const key = `e2e-ps-${hero.slice(0, 8)}`;
  const end = Date.now() - HOUR;
  const start = end - 130 * MIN;
  // Small pots won and lost, one large loss (hand 18) and one large win (hand 31).
  const nets = Array.from({ length: LONG_HANDS }, (_, i) => (i === 17 ? -310 : i === 30 ? 420 : [15, -10, 0, 35, -20, -5, 40, -30][i % 8]!));
  const running = nets.map((_, i) => nets.slice(0, i + 1).reduce((a, n) => a + n, 0));
  const net = running.at(-1)!;
  const hands = nets.map((n, i) => ({ id: `${key}-${i + 1}`, n, no: i + 1, at: start + (i + 1) * 3 * MIN }));
  const player = (h: (typeof hands)[number], user: string, seat: number, n: number, pos: string) =>
    `('${h.id}', '${user}', ${seat}, '["Ah","Kd"]', 1000, ${1000 + n}, ${n}, ${Math.max(0, 2 * n)}, ${h.no % 4 ? 0 : 1}, ${h.at}, '${pos}', ${h.no % 3 ? 1 : 0}, ${h.no % 5 ? 0 : 1}, ${h.no % 2}, ${Math.max(0, 2 * n)}, ${h.no % 3}, ${h.no % 2}, 10)`;
  sql(
    `INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, status, room_type) VALUES ('${key}', 'E2E Session Report', 2, 5, 10, 100, 1000, 'closed', 'official');` +
      `INSERT INTO table_sessions (id, table_id, user_id, seat_index, buy_in, cash_out, status, created_at, closed_at)
        WITH RECURSIVE n(i) AS (SELECT ${short} UNION ALL SELECT i - 1 FROM n WHERE i > 1)
        SELECT '${key}-s' || (i - 1), '${key}', '${hero}', 0, 1000, 1000, 'closed', ${start} - i * ${HOUR}, ${start} - i * ${HOUR} + ${5 * MIN} FROM n;` +
      `INSERT INTO table_sessions (id, table_id, user_id, seat_index, buy_in, cash_out, status, created_at, closed_at) VALUES ('${key}-long', '${key}', '${hero}', 0, 1000, ${1000 + net}, 'closed', ${start}, ${end});` +
      `INSERT INTO hands (id, table_id, hand_number, started_at, ended_at, board, pot_total, engine_version, event_log) VALUES ` +
      hands.map((h) => `('${h.id}', '${key}', ${h.no}, ${h.at - MIN}, ${h.at}, '[]', ${2 * Math.abs(h.n)}, 'e2e', '{"actions":[]}')`).join(', ') +
      ';' +
      `INSERT INTO hand_players (hand_id, user_id, seat_index, hole_cards, stack_start, stack_end, net, won, went_to_showdown, ended_at, position, vpip, pfr, saw_flop, pot_won, post_bets, post_calls, big_blind) VALUES ` +
      hands.flatMap((h) => [player(h, hero, 0, h.n, h.no % 2 ? 'SB' : 'BB'), player(h, villain, 1, -h.n, h.no % 2 ? 'BB' : 'SB')]).join(', ') +
      ';',
  );
  return { id: `${key}-long`, running, net };
}

export const signed = (n: number) => `${n > 0 ? '+' : ''}${n.toLocaleString('en-US')}`;
