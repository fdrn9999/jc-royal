import { schema } from '@jc/db';
import { HAND_RANK_CLASSES, HandExportQuerySchema, HandListQuerySchema, HandNoteInputSchema, POSITIONS, SettingsSaveSchema, type SettingsSaveResult, STATS_SCOPES, TREND_DAYS, type HandDetailDto, type HandExportDto, type HandSummaryDto, type LedgerEntryDto, type PositionStatsDto, type StatsDto, type StatsScope, type StatsTrendDto, type TrendDays } from '@jc/types';
import { and, desc, eq, lt, ne, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireUser } from '../lib/auth';
import { badgesFor } from '../lib/badges';
import { challengesFor } from '../lib/challenges';
import { replayLog, replayPlayer, replayUser } from '../lib/community';
import { exportHands, handsCsv, handsJson } from '../lib/handExport';
import { countNote, failureMetric, isFiltered, listHands, readNote, savedMetrics, saveNote } from '../lib/handNotes';
import { fail, parseBody } from '../lib/http';
import { countOps } from '../lib/ops';
import { PLAY_STATS_COLUMNS, playRatios, type PlayStatsRow } from '../lib/play-stats';
import { rateLimit } from '../lib/rate-limit';
import { referralMe } from '../lib/referral';
import { realtimeToUsers } from '../lib/realtime';
import { claimRefill, REFILL_RATE, refillSnapshot } from '../lib/refill';
import { clientFails, countSettings, markSynced, needsSyncMark, readRow, saveFailure, saveSettings, toDto, toState } from '../lib/settings';

function pageParams(q: (k: string) => string | undefined) {
  const limit = Math.min(Math.max(Number(q('limit') ?? 20) || 20, 1), 100);
  const before = Number(q('before') ?? 0) || undefined;
  return { limit, before };
}

const DAY = 86_400_000;

/**
 * The period a statistics request asks for: `days` (TREND_DAYS) and `tz` (minutes east of UTC, as the browser reports
 * it negated), and `from`, the first moment of the first of those days in that time zone (today counts as one).
 * Without `days`, `all` asks for every hand (from 0) and otherwise the default is 30 days.
 */
function statsPeriod(q: (k: string) => string | undefined, all: boolean): { days: TrendDays | null; tz: number; from: number } {
  const raw = q('days');
  const days = Number(raw ?? 30);
  const tz = Number(q('tz') ?? 0);
  if (!(raw === undefined && all) && !(TREND_DAYS as readonly number[]).includes(days)) fail(400, 'bad_request', `days must be one of ${TREND_DAYS.join(', ')}`);
  if (!Number.isInteger(tz) || tz < -720 || tz > 840) fail(400, 'bad_request', 'tz must be minutes east of UTC (-720 to 840)');
  if (raw === undefined && all) return { days: null, tz, from: 0 };
  const off = tz * 60_000;
  const today = Math.floor((Date.now() + off) / DAY);
  return { days: days as TrendDays, tz, from: (today - days + 1) * DAY - off };
}

/**
 * The hands a statistics request counts: `scope` (STATS_SCOPES, cash by default) and `bb`, one big blind of the cash
 * hands. A tournament's blinds go up as it is played, so a blind of one says nothing.
 */
function statsHands(q: (k: string) => string | undefined): { scope: StatsScope; bigBlind: number | null } {
  const scope = (q('scope') ?? 'cash') as StatsScope;
  if (!STATS_SCOPES.includes(scope)) fail(400, 'bad_request', `scope must be one of ${STATS_SCOPES.join(', ')}`);
  const bb = q('bb');
  if (bb === undefined) return { scope, bigBlind: null };
  if (scope !== 'cash' || !/^[1-9]\d{0,14}$/.test(bb)) fail(400, 'bad_request', 'bb must be a big blind of cash hands (a positive integer)');
  return { scope, bigBlind: Number(bb) };
}

/** The tournaments of a kind the member entered: the way to their hands there without reading every tournament. */
const enteredSql = (format: 'sng' | 'mtt') =>
  `SELECT e.tournament_id FROM tournament_entries e JOIN tournaments t ON t.id = e.tournament_id WHERE e.user_id = ?1 AND t.format = '${format}'`;

/** The rows of hand_players a scope counts, of member ?1 from the moment ?2 on. */
const HANDS_SQL: Record<StatsScope, string> = {
  cash: 'user_id = ?1 AND ended_at >= ?2 AND tournament_id IS NULL',
  sng: `user_id = ?1 AND ended_at >= ?2 AND tournament_id IN (${enteredSql('sng')})`,
  mtt: `user_id = ?1 AND ended_at >= ?2 AND tournament_id IN (${enteredSql('mtt')})`,
};

export const meRoutes = new Hono<AppEnv>()
  .use('*', requireUser)
  /** The free chip refill: its terms, what the member has, and whether (or when) they may claim one (lib/refill.ts). */
  .get('/refill', async (c) => c.json((await refillSnapshot(c.env, c.var.user!.id)).status))
  /**
   * Claims it. 409 refill_refused (details.status says why, and when the next one comes) or refill_changed (the wallet
   * or a seat changed while it was decided: nothing was paid, ask again). Repeating a paid claim pays nothing more.
   */
  .post('/refill', async (c) => {
    const uid = c.var.user!.id;
    await rateLimit(c, `refill:${uid}`, REFILL_RATE.limit, REFILL_RATE.windowMs);
    const r = await claimRefill(c.env, uid);
    if (!r.ok) fail(409, r.code, r.code === 'refill_changed' ? 'chips changed while the refill was decided; try again' : 'no refill now', { status: r.status });
    // The member's other pages read the new balance; this one has it in the answer.
    if (!r.claim.duplicate) realtimeToUsers(c, [uid], { scope: 'user', type: 'wallet.changed' });
    return c.json(r.claim);
  })
  /**
   * The member's referral code, share link and rewards (lib/referral.ts). Opening it also pays what the member's
   * referrals may pay now, so it is rate limited.
   */
  .get('/referral', async (c) => {
    const uid = c.var.user!.id;
    await rateLimit(c, `referral-me:${uid}`, 30, 60_000);
    return c.json(await referralMe(c.env, uid, new URL(c.req.url).origin));
  })
  /**
   * This day's and this week's challenges (lib/challenges.ts): judged again from the server's records before they are
   * counted, so it is rate limited. Never chips.
   */
  .get('/challenges', async (c) => {
    const uid = c.var.user!.id;
    await rateLimit(c, `challenges:${uid}`, 30, 60_000);
    return c.json(await challengesFor(c.env.DB, uid, Date.now()));
  })
  /**
   * Newest first, entries of one moment in the order they were written. The next page: `before` and `beforeId` of the
   * last entry shown; with `before` alone it goes on by the time and can skip entries of that same moment.
   */
  .get('/ledger', async (c) => {
    const { limit, before } = pageParams((k) => c.req.query(k));
    const beforeId = c.req.query('beforeId');
    const uid = c.var.user!.id;
    const l = schema.chipLedger;
    const older = !before
      ? undefined
      : beforeId
        ? sql`(${l.createdAt}, ${l}.rowid) < (${before}, (SELECT rowid FROM ${l} WHERE id = ${beforeId} AND user_id = ${uid}))`
        : lt(l.createdAt, before);
    const rows = await c.var.db
      .select()
      .from(l)
      // (A row of 0 chips marks a buy-in or top-up that was never taken: nothing of the member's moved.)
      .where(and(eq(l.userId, uid), ne(l.amount, 0), older))
      .orderBy(desc(l.createdAt), sql`${l}.rowid DESC`)
      .limit(limit);
    const out: LedgerEntryDto[] = rows.map((r) => ({
      id: r.id,
      type: r.type,
      amount: r.amount,
      balanceAfter: r.balanceAfter,
      tableId: r.tableId,
      memo: r.memo,
      createdAt: r.createdAt,
    }));
    return c.json(out);
  })
  /**
   * Only the user's own hand_players rows: a seat dealt into a hand, never a hand watched. vpip, pfr, saw_flop,
   * position and pot_won come from HAND_STATS_SQL (packages/db/src/handStats.ts), the 3-bet, c-bet, aggression and big
   * blind columns from the game worker's detail-stats.ts; rows not filled yet are left out of the figures that
   * need them, so nothing is estimated. One kind of game at a time (`scope`, cash by default): a recorded tournament
   * hand is played with tournament chips, which are no part of a member's chips won or lost. `bb` counts one blind only.
   * Rate limited, since it reads every hand of the period, and for the pots the hand's other players too.
   */
  .get('/stats', async (c) => {
    const uid = c.var.user!.id;
    // The last 7, 30 or 90 days (the trend's days), or every hand without `days`.
    const { days, from } = statsPeriod((k) => c.req.query(k), true);
    const { scope, bigBlind } = statsHands((k) => c.req.query(k));
    await rateLimit(c, `stats:${uid}`, 60, 60_000);
    const inScope = HANDS_SQL[scope];
    const counted = bigBlind === null ? inScope : `${inScope} AND big_blind = ?3`;
    const args = bigBlind === null ? [uid, from] : [uid, from, bigBlind];
    const [aggR, potR, bestR, posR, scopeR] = await c.env.DB.batch([
      c.env.DB.prepare(
        `SELECT COUNT(*) AS played,
                COUNT(pot_won) AS measured,
                COALESCE(SUM(pot_won > 0), 0) AS won,
                COALESCE(SUM(pot_won), 0) AS totalWon,
                COALESCE(SUM(net), 0) AS net,
                COALESCE(MAX(CASE WHEN net > 0 THEN net END), 0) AS biggestWin,
                ${PLAY_STATS_COLUMNS},
                TOTAL(CASE WHEN big_blind > 0 THEN net * 1.0 / big_blind END) AS bbWon
         FROM hand_players WHERE ${counted}`,
      ).bind(...args),
      // Chips a player put in are won - net (payouts include uncalled chips handed back). The contested pot is all chips
      // put in minus the part of the largest contribution nobody matched: what everyone but the largest put in, and as
      // much again as the most of those. Only hands the user put chips into count. MATERIALIZED: without it SQLite works
      // out each hand's pot twice, for the largest and for the average.
      c.env.DB.prepare(
        `WITH pots AS MATERIALIZED (
           SELECT COALESCE((SELECT SUM(put) + MAX(put) FROM (
                    SELECT o.won - o.net AS put FROM hand_players o WHERE o.hand_id = me.hand_id ORDER BY put DESC LIMIT -1 OFFSET 1
                  )), 0) AS pot
           FROM hand_players me WHERE ${counted} AND won > net
         )
         SELECT COALESCE(MAX(pot), 0) AS largest, AVG(pot) AS avg FROM pots`,
      ).bind(...args),
      c.env.DB.prepare(
        `SELECT rank_class AS rankClass, rank_value AS rankValue, best_five AS bestFive FROM hand_players
         WHERE ${counted} AND went_to_showdown = 1 AND rank_value IS NOT NULL
         ORDER BY rank_value DESC LIMIT 1`,
      ).bind(...args),
      // By blind as well, and of every blind: the list to choose a blind from comes from the same rows.
      c.env.DB.prepare(
        `SELECT position, big_blind AS bigBlind, COUNT(*) AS hands, COALESCE(SUM(vpip), 0) AS vpip, COALESCE(SUM(pfr), 0) AS pfr, COALESCE(SUM(net), 0) AS net,
                COUNT(big_blind) AS counted, TOTAL(CASE WHEN big_blind > 0 THEN net * 1.0 / big_blind END) AS bbWon
         FROM hand_players WHERE ${inScope} GROUP BY position, big_blind`,
      ).bind(uid, from),
      c.env.DB.prepare(
        `SELECT DISTINCT t.format FROM tournament_entries e JOIN tournaments t ON t.id = e.tournament_id
         WHERE e.user_id = ?1 AND e.status NOT IN ('registered', 'unregistered', 'dropped') AND t.record_hands = 1`,
      ).bind(uid),
    ]);
    type Agg = PlayStatsRow & Record<'played' | 'measured' | 'won' | 'totalWon' | 'net' | 'biggestWin' | 'bbWon', number>;
    const agg = (aggR!.results as Agg[])[0]!;
    const pot = (potR!.results as { largest: number; avg: number | null }[])[0];
    const best = (bestR!.results as { rankClass: string; rankValue: number; bestFive: string | null }[])[0];
    type Group = Omit<PositionStatsDto, 'position' | 'bb100'> & { position: string | null; bigBlind: number | null; bbWon: number };
    const byPos = new Map<string | null, Pick<Group, 'hands' | 'vpip' | 'pfr' | 'net' | 'counted' | 'bbWon'>>();
    const byBlind = new Map<number | null, number>();
    for (const r of posR!.results as Group[]) {
      byBlind.set(r.bigBlind, (byBlind.get(r.bigBlind) ?? 0) + r.hands);
      if (bigBlind !== null && r.bigBlind !== bigBlind) continue;
      const sum = byPos.get(r.position) ?? { hands: 0, vpip: 0, pfr: 0, net: 0, counted: 0, bbWon: 0 };
      for (const k of ['hands', 'vpip', 'pfr', 'net', 'counted', 'bbWon'] as const) sum[k] += r[k];
      byPos.set(r.position, sum);
    }
    const formats = (scopeR!.results as { format: string }[]).map((r) => r.format);
    const bb100 = (bbWon: number, counted: number) => (counted > 0 ? Math.round((bbWon / counted) * 100 * 100) / 100 : null);
    const stats: StatsDto = {
      days,
      handsPlayed: agg.played,
      handsWon: agg.won,
      // No hand to measure, no rate (not 0%).
      winRate: agg.measured > 0 ? Math.round((agg.won / agg.measured) * 1000) / 10 : null,
      totalWon: agg.totalWon,
      netChips: agg.net,
      largestPot: pot?.largest ?? 0,
      avgPot: pot?.avg == null ? null : Math.round(pot.avg),
      biggestWin: agg.biggestWin,
      bestHand:
        best && (HAND_RANK_CLASSES as readonly string[]).includes(best.rankClass)
          ? { rankClass: best.rankClass, cards: best.bestFive ? (JSON.parse(best.bestFive) as string[]) : [] }
          : null,
      ...playRatios(agg),
      raiseShare: { n: agg.pfr, of: agg.vpip },
      bb100: bb100(agg.bbWon, agg.counted),
      positions: POSITIONS.map((position) => {
        const r = byPos.get(position);
        return { position, hands: r?.hands ?? 0, vpip: r?.vpip ?? 0, pfr: r?.pfr ?? 0, net: r?.net ?? 0, counted: r?.counted ?? 0, bb100: r ? bb100(r.bbWon, r.counted) : null };
      }),
      blinds:
        scope === 'cash'
          ? [...byBlind].map(([bb, hands]) => ({ bigBlind: bb, hands })).sort((a, b) => (a.bigBlind ?? Infinity) - (b.bigBlind ?? Infinity))
          : [],
      scopes: STATS_SCOPES.filter((s) => s === 'cash' || formats.includes(s)),
    };
    return c.json(stats);
  })
  /**
   * Per day over the last `days` days, cut at the caller's time zone (`tz`, minutes east of UTC, as the browser reports
   * it negated): hands, net chips, and the counts behind VPIP, PFR, the showdown figures and BB/100, with the same
   * columns, rules, `scope` and `bb` as /stats, and the same limit. Days without hands are left out.
   */
  .get('/stats/trend', async (c) => {
    const uid = c.var.user!.id;
    const { days, tz, from } = statsPeriod((k) => c.req.query(k), false);
    const { scope, bigBlind } = statsHands((k) => c.req.query(k));
    await rateLimit(c, `stats-trend:${uid}`, 60, 60_000);
    const off = tz * 60_000;
    const { results } = await c.env.DB.prepare(
      `SELECT CAST((ended_at + ?3) / ${DAY} AS INTEGER) AS d, COUNT(*) AS hands, SUM(net) AS net,
              COUNT(vpip) AS dealt, COALESCE(SUM(vpip), 0) AS vpip, COALESCE(SUM(pfr), 0) AS pfr,
              COALESCE(SUM(saw_flop), 0) AS sawFlop, COALESCE(SUM(saw_flop AND went_to_showdown), 0) AS wtsd,
              COALESCE(SUM(went_to_showdown AND pot_won IS NOT NULL), 0) AS showdowns, COALESCE(SUM(went_to_showdown AND pot_won > 0), 0) AS wsd,
              COUNT(big_blind) AS counted, TOTAL(CASE WHEN big_blind > 0 THEN net * 1.0 / big_blind END) AS bbWon
       FROM hand_players WHERE ${HANDS_SQL[scope]}${bigBlind === null ? '' : ' AND big_blind = ?4'} GROUP BY d ORDER BY d`,
    )
      .bind(uid, from, off, ...(bigBlind === null ? [] : [bigBlind]))
      .all<Record<'d' | 'hands' | 'net' | 'dealt' | 'vpip' | 'pfr' | 'sawFlop' | 'wtsd' | 'showdowns' | 'wsd' | 'counted' | 'bbWon', number>>();
    const out: StatsTrendDto = {
      days: days!,
      tz,
      points: results.map((r) => ({
        day: new Date(r.d * DAY).toISOString().slice(0, 10),
        hands: r.hands,
        net: r.net,
        vpip: { n: r.vpip, of: r.dealt },
        pfr: { n: r.pfr, of: r.dealt },
        wtsd: { n: r.wtsd, of: r.sawFlop },
        wsd: { n: r.wsd, of: r.showdowns },
        counted: r.counted,
        bbWon: Math.round(r.bbWon * 10_000) / 10_000,
      })),
    };
    return c.json(out);
  })
  /**
   * The member's hands, newest first, with their own notes (lib/handNotes.ts). Filters: date range, position, result,
   * pot size, tag, bookmarked; the next page starts after `before` (and `beforeId`, the last hand shown). A filtered
   * list is rate limited, since a narrow filter may read many of the member's hands.
   */
  .get('/hands', async (c) => {
    const uid = c.var.user!.id;
    const { limit, before } = pageParams((k) => c.req.query(k));
    const parsed = HandListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) fail(400, 'bad_request', 'invalid filter', parsed.error.issues.map((i) => ({ path: i.path, message: i.message })));
    const q = parsed.data;
    if (isFiltered(q)) await rateLimit(c, `hand-list:${uid}`, 60, 60_000);
    const out: HandSummaryDto[] = await listHands(c.env.DB, uid, { ...q, limit, before });
    return c.json(out);
  })
  /**
   * The member's own hands as one file, CSV or JSON, narrowed like the list (lib/handExport.ts). A file holds at most
   * HAND_EXPORT_MAX hands; `next` asks for the ones after it.
   */
  .get('/hands/export', async (c) => {
    const uid = c.var.user!.id;
    const parsed = HandExportQuerySchema.safeParse(c.req.query());
    if (!parsed.success) fail(400, 'bad_request', 'invalid export', parsed.error.issues.map((i) => ({ path: i.path, message: i.message })));
    const { format, ...q } = parsed.data;
    await rateLimit(c, `hand-export:${uid}`, 10, 60_000);
    const { hands, next } = await exportHands(c.env.DB, uid, q);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const out: HandExportDto = { filename: `jc-royal-hands-${stamp}.${format}`, count: hands.length, text: format === 'csv' ? handsCsv(hands) : handsJson(hands), next };
    return c.json(out);
  })
  /**
   * Replay of a finished hand the user played in. Hole cards of other players
   * are only included when they were face up at showdown (not folded, not mucked).
   */
  .get('/hands/:id', async (c) => {
    const handId = c.req.param('id');
    const uid = c.var.user!.id;
    const mine = await c.var.db.query.handPlayers.findFirst({ where: and(eq(schema.handPlayers.handId, handId), eq(schema.handPlayers.userId, uid)) });
    if (!mine) fail(404, 'not_found', 'hand not found');
    const [row] = await c.var.db
      .select({ h: schema.hands, t: { name: schema.tables.name, maxSeats: schema.tables.maxSeats } })
      .from(schema.hands)
      .innerJoin(schema.tables, eq(schema.tables.id, schema.hands.tableId))
      .where(eq(schema.hands.id, handId))
      .limit(1);
    if (!row) fail(404, 'not_found', 'hand not found');
    const { h: hand, t } = row;
    const [players, note] = await Promise.all([
      c.var.db
        .select({ hp: schema.handPlayers, user: replayUser })
        .from(schema.handPlayers)
        .innerJoin(schema.users, eq(schema.users.id, schema.handPlayers.userId))
        .where(eq(schema.handPlayers.handId, handId)),
      readNote(c.env.DB, uid, handId),
    ]);
    const badge = await badgesFor(c, players.map((p) => p.user.role));
    const out: HandDetailDto = {
      id: hand.id,
      tableId: hand.tableId,
      tableName: t.name,
      handNumber: hand.handNumber,
      board: JSON.parse(hand.board) as string[],
      potTotal: hand.potTotal,
      endedAt: hand.endedAt,
      maxSeats: t.maxSeats,
      ...replayLog(hand.eventLog, players.map((p) => p.hp)),
      players: players
        .sort((a, b) => a.hp.seatIndex - b.hp.seatIndex)
        .map(({ hp, user }) => ({ ...replayPlayer(hp, user, uid, badge), userId: hp.userId, isYou: hp.userId === uid })),
      note,
    };
    return c.json(out);
  })
  /**
   * Saves the member's bookmark, tags or memo on a hand they were dealt into (lib/handNotes.ts). 404 not_found for any
   * other hand; 409 note_conflict, with the saved note in details, when the memo changed since revision `rev`. Saves and
   * refusals are counted per kind for operations statistics; nothing written is counted, logged or audited.
   */
  .put('/hands/:id/note', async (c) => {
    const uid = c.var.user!.id;
    const handId = c.req.param('id');
    try {
      await rateLimit(c, `hand-note:${uid}`, 60, 60_000);
      const input = await parseBody(c, HandNoteInputSchema);
      const r = await saveNote(c.env.DB, uid, handId, input);
      if (!r.ok) {
        if (r.code === 'not_found') fail(404, 'not_found', 'hand not found');
        fail(409, 'note_conflict', 'the memo changed since it was opened', { note: r.note });
      }
      await countNote(c.env.DB, savedMetrics(input));
      return c.json(r.note);
    } catch (e) {
      await countNote(c.env.DB, [failureMetric(e)]);
      throw e;
    }
  })
  /**
   * The member's account settings (lib/settings.ts). One read by key; the sync mark is written at most every ten
   * minutes, after the answer. `fails`: attempts that failed on the device since its last answer (counted). `for`: the
   * account the device expects; another one signed in meanwhile is refused (409 settings_account).
   */
  .get('/settings', async (c) => {
    const uid = c.var.user!.id;
    const now = Date.now();
    const expect = c.req.query('for');
    if (expect !== undefined && expect !== uid) fail(409, 'settings_account', 'another account is signed in');
    try {
      const row = await readRow(c.env.DB, uid);
      if (needsSyncMark(row, now)) c.executionCtx.waitUntil(markSynced(c.env.DB, uid, now).run().catch(() => undefined));
      const fails = clientFails(Number(c.req.query('fails')) || 0);
      if (fails) c.executionCtx.waitUntil(countSettings(c.env.DB, { ss_client_fail: fails }, now));
      return c.json(toDto(toState(row)));
    } catch (e) {
      await countSettings(c.env.DB, { ss_load_fail: 1 }, now);
      throw e;
    }
  })
  /**
   * Saves the settings and favourite tables a device changed: the newest change wins one at a time, and `kept` names what
   * a newer change made elsewhere kept. 409 settings_reset, with the account's settings in details, when an administrator
   * reset them since the device's epoch; 409 settings_busy when other saves kept landing in between.
   */
  .put('/settings', async (c) => {
    const uid = c.var.user!.id;
    try {
      await rateLimit(c, `settings:${uid}`, 60, 60_000);
      const input = await parseBody(c, SettingsSaveSchema);
      if (input.user !== uid) fail(409, 'settings_account', 'another account is signed in');
      const r = await saveSettings(c.env.DB, uid, input);
      if (r.mark) c.executionCtx.waitUntil(markSynced(c.env.DB, uid, Date.now()).run().catch(() => undefined));
      const fails = clientFails(input.fails);
      await countSettings(c.env.DB, fails ? { ...r.metrics, ss_client_fail: fails } : r.metrics);
      return c.json({ settings: r.settings, kept: r.kept } satisfies SettingsSaveResult);
    } catch (e) {
      await countSettings(c.env.DB, { [saveFailure(e)]: 1 });
      throw e;
    }
  })
  /**
   * An error the member's page ran into (lib/webErrors.ts in the web app): only counted, as `web_error` on the admin
   * dashboard. Nothing about it is stored; the page reports a few at most.
   */
  .post('/web-error', async (c) => {
    await rateLimit(c, `web-error:${c.var.user!.id}`, 10, 60 * 60_000);
    countOps(c, 'web_error');
    return c.body(null, 204);
  });
