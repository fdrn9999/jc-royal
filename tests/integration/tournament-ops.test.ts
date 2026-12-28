// What the minute cron does for tournaments (docs/TOURNAMENT.md "시작", "복구 필요 표시"), through the real worker: a full
// tournament whose start failed is started by the next run that can, once, whoever else starts it at the same moment;
// each that needs an operator has a persistent alert of its own per recovery code, the codes of the console's "needs
// recovery" list, until it no longer does; an alert says nothing of a private one but its id; and a resume counts as
// stuck only while the room has not confirmed it.
//
// Its own worker and state, not the shared one: a run goes by every tournament there is, so it would start the other
// files' full ones under them and raise alerts for what they leave behind.
import { resolve } from 'node:path';
import type { AdminTournamentRow, OpsAlertsResponse, OpsEventsResponse, TournamentRecoveryCode, TournamentStructure, TournamentTemplateDto } from '@jc/types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, PASSWORD, signupBody, uniq, WEB_ORIGIN } from '../support/client';
import { d1 as d1At } from '../support/d1';
import { promoteSql } from '../support/grants';
import { prepareState, root, startWorker, type RunningWorker } from '../support/worker';
import { isMyTurn, TableSocket } from '../support/ws';

const ADMIN_ORIGIN = 'http://localhost:5174';
const MIN = 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Two players with 200 chips each. Long turns: nothing here waits for a player to run out of time. */
const HEADS_UP: TournamentStructure = {
  name: 'heads-up',
  capacity: 2,
  minPlayers: 2,
  startStack: 200,
  levels: [
    { sb: 10, bb: 20 },
    { sb: 20, bb: 40 },
  ],
  levelMinutes: 1,
  turnSeconds: 60,
  timeBank: { enabled: true, initialMs: 30_000, maxMs: 60_000, unitMs: 10_000, refillHands: 10, refillMs: 5_000 },
  minHands: 0,
  requireVerified: false,
  autoStart: true,
};

let own: RunningWorker | undefined;
let where: { base: string; state: string };
/** A super admin (only one makes templates), signed in to the console. */
let admin: Client;
let tpl: TournamentTemplateDto;
const sockets: TableSocket[] = [];

beforeAll(async () => {
  const state = resolve(root, 'tests/.state/tournament-ops');
  await prepareState(state, [{ id: 'it-tnops-0', maxSeats: 6, sb: 5, bb: 10, min: 100, max: 1000 }]);
  own = await startWorker(8825, state);
  where = { base: own.url, state };
  admin = await staff((id) => `UPDATE users SET role = 'super_admin' WHERE id = '${id}'`);
  expect((await admin.post('/api/admin/auth/reauth', { password: PASSWORD })).status).toBe(200);
  const r = await admin.post('/api/admin/tournament-templates', { ...HEADS_UP, reason: 'tournament ops test' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  tpl = r.body.template;
}, 240_000);

afterAll(async () => {
  for (const s of sockets.splice(0)) s.close();
  await own?.stop();
});

const d1 = <T = Record<string, unknown>>(sql: string) => d1At<T>(sql, where.state);
const errCode = (r: { body: any }) => r.body?.error?.code as string | undefined;

type Member = Awaited<ReturnType<typeof newUser>>;
async function newUser() {
  const client = new Client(WEB_ORIGIN, where.base);
  const email = `${uniq('e')}@test.dev`;
  const r = await client.post('/api/auth/register', await signupBody(client, { email, nickname: uniq('p').slice(0, 14) }));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { client, me: r.body as { id: string; nickname: string }, email };
}
const pair = () => Promise.all([newUser(), newUser()]);

/** A member promoted by `sql` (given their id), signed in to the console. */
async function staff(sql: (id: string) => string) {
  const u = await newUser();
  await d1(sql(u.me.id));
  const c = new Client(ADMIN_ORIGIN, where.base);
  expect((await c.post('/api/admin/auth/login', { email: u.email, password: PASSWORD })).status).toBe(200);
  return c;
}

/** Runs the minute cron (local wrangler dev runs them only on request): the check for alerts, then the starts that did not happen. */
async function minute() {
  const r = await fetch(`${where.base}/cdn-cgi/local/scheduled?cron=${encodeURIComponent('* * * * *')}`);
  expect(r.status, await r.text()).toBe(200);
}

const openAlerts = async (c = admin) => {
  const r = await c.get<OpsAlertsResponse>('/api/admin/monitor/alerts?state=open');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.items.filter((a) => a.code === 'tournament_issue');
};
const alertsOf = async (id: string, c = admin) => (await openAlerts(c)).filter((a) => a.detail.tournament === id);
const eventsOf = async (alertId: string) => (await admin.get<OpsEventsResponse>(`/api/admin/monitor/events?alert=${alertId}`)).body.items.map((e) => e.kind);

async function open(): Promise<AdminTournamentRow> {
  const r = await admin.post('/api/admin/tournaments', { templateId: tpl.id, templateVersion: tpl.version, name: uniq('T') });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.tournament;
}
const row = async (id: string) => (await admin.get(`/api/admin/tournaments/${id}`)).body.tournament as AdminTournamentRow;
const register = (m: Member, id: string) => m.client.post(`/api/tournaments/${id}/register`);
const sit = async (m: Member, id: string) => {
  const ws = await TableSocket.open(m.client, `sng-${id}`, { base: where.base });
  sockets.push(ws);
  return ws;
};
/** The chips in front of each player at a tournament's table, once a hand is dealt. */
const dealtStacks = async (ws: TableSocket) => (await ws.waitState((s) => !!s.hand, 20_000, 'the first deal')).seats.filter((s) => s.userId).map((s) => s.stack + s.streetBet);

/** D1 refuses the start of this tournament (its table cannot be made) until startUp. */
const startDown = (id: string) => `CREATE TRIGGER down_${id} BEFORE INSERT ON tables WHEN NEW.id = 'sng-${id}' BEGIN SELECT RAISE(ABORT, 'start down'); END`;
const startUp = (id: string) => `DROP TRIGGER down_${id}`;
/** The tournament was last changed this much earlier, as if its last seat had been taken then. */
const earlier = (id: string, ms: number) => `UPDATE tournaments SET updated_at = updated_at - ${ms} WHERE id = '${id}'`;

/** Each of these started exactly once: one version on, one table, its members in seats of their own with the starting chips, and told. */
async function expectOneStart(...started: { t: AdminTournamentRow; members: Member[] }[]) {
  const rows = await d1<{ id: string; status: string; version: number; tables: string; players: string; told: string }>(
    `SELECT t.id, t.status, t.version, (SELECT json_group_array(x.id) FROM tables x WHERE x.id LIKE '%' || t.id || '%') AS tables,
       (SELECT json_group_array(json_object('id', e.user_id, 'status', e.status, 'seat', e.seat_index, 'stack', e.stack)) FROM tournament_entries e WHERE e.tournament_id = t.id) AS players,
       (SELECT json_group_array(m.user_id) FROM messages m WHERE m.id LIKE 'tn:' || t.id || ':started:%') AS told
     FROM tournaments t WHERE t.id IN (${started.map(({ t }) => `'${t.id}'`).join(', ')})`,
  );
  for (const { t, members } of started) {
    const r = rows.find((x) => x.id === t.id)!;
    const ids = members.map((m) => m.me.id).sort();
    expect({ status: r.status, version: r.version, tables: JSON.parse(r.tables) }).toEqual({ status: 'running', version: t.version + 1, tables: [`sng-${t.id}`] });
    const players = (JSON.parse(r.players) as { id: string; status: string; seat: number; stack: number }[]).sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(players.map(({ id, status, stack }) => ({ id, status, stack }))).toEqual(ids.map((id) => ({ id, status: 'playing', stack: 200 })));
    expect(new Set(players.map((p) => p.seat)).size).toBe(players.length);
    expect((JSON.parse(r.told) as string[]).sort()).toEqual(ids);
  }
}

describe('an automatic start that failed', () => {
  it('has an alert while it waits, and is made by the first run that can', async () => {
    const t = await open();
    const [a, b] = await pair();
    await d1(startDown(t.id));
    expect((await register(a, t.id)).body).toMatchObject({ ok: true, started: false });
    // The last seat is taken all the same, and its member is told that nothing started.
    const last = await register(b, t.id);
    expect(last.status, JSON.stringify(last.body)).toBe(200);
    expect(last.body).toEqual({ ok: true, already: false, started: false, tableId: null });

    // Three minutes on (it counts as stuck after two), and the start still fails.
    await d1(earlier(t.id, 3 * MIN));
    await minute();
    expect(await row(t.id)).toMatchObject({ status: 'registering', version: t.version, registered: 2, recovery: ['start_stuck'] });
    const [alert, ...more] = await alertsOf(t.id);
    expect(more).toEqual([]);
    expect(alert).toMatchObject({ severity: 'error', tableId: null, detail: { issue: 'start_stuck', tournament: t.id }, handling: 'new', seen: 1 });
    expect(own!.log()).toContain(`automatic tournament start failed ${t.id}`);

    // The run looks before it starts, so it sees the alert's state once more, and the next one ends it.
    await d1(startUp(t.id));
    await minute();
    await expectOneStart({ t, members: [a, b] });
    expect((await alertsOf(t.id)).map((x) => [x.id, x.seen])).toEqual([[alert!.id, 2]]);
    const [wa, wb] = await Promise.all([sit(a, t.id), sit(b, t.id)]);
    for (const ws of [wa, wb]) expect(await dealtStacks(ws)).toEqual([200, 200]);

    await minute();
    expect(await alertsOf(t.id)).toEqual([]);
    expect(await eventsOf(alert!.id)).toEqual(['alert_resolved', 'alert_opened']);
    await expectOneStart({ t, members: [a, b] });
  }, 180_000);

  it('is made once when runs of the cron and operators start it at the same moment', async () => {
    const full: { t: AdminTournamentRow; members: Member[] }[] = [];
    for (let i = 0; i < 4; i++) full.push({ t: await open(), members: await pair() });
    // Both seats taken a minute ago, by registrations cut off before they could start it.
    const at = Date.now() - MIN;
    await d1(
      full
        .flatMap(({ t, members }) => [
          `INSERT INTO tournament_entries (tournament_id, user_id, status, registered_at, updated_at) VALUES ${members.map((m) => `('${t.id}', '${m.me.id}', 'registered', ${at}, ${at})`).join(', ')}`,
          `UPDATE tournaments SET roster = roster + 2, updated_at = ${at} WHERE id = '${t.id}'`,
        ])
        .join('; '),
    );

    // Two operators each, a little later for every tournament, so that some of them meet a run in the middle of its starts.
    const press = (t: AdminTournamentRow) => admin.post(`/api/admin/tournaments/${t.id}/start`, { baseVersion: t.version, reason: 'tournament ops test' });
    const [answers] = await Promise.all([
      Promise.all(full.map(async ({ t }, i) => (await sleep(60 * i), Promise.all([press(t), press(t)])))),
      minute(),
      minute(),
      minute(),
    ]);
    await expectOneStart(...full);
    for (const both of answers) {
      const refused = both.filter((r) => r.status !== 200);
      expect(refused.length).toBeGreaterThanOrEqual(1);
      for (const r of refused) expect([r.status, ['tournament_started', 'tournament_conflict'].includes(errCode(r)!)], JSON.stringify(r.body)).toEqual([409, true]);
    }
    // Each table has the two of them, with the chips of one start.
    for (const ws of await Promise.all(full.map(({ t, members }) => sit(members[0]!, t.id)))) expect(await dealtStacks(ws)).toEqual([200, 200]);
  }, 180_000);
});

describe('an automatic start that failed for six hours', () => {
  it('is left to an operator, even with a new join code, until somebody registers again', async () => {
    const [host, guest] = await pair();
    const made = await host.client.post('/api/tournaments/private', { templateId: tpl.id, name: uniq('Night ') });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { id, code } = made.body as { id: string; code: string };
    const join = async (by: string) => (await guest.client.post('/api/tournaments/join', { code: by })).body;
    await d1(startDown(id));
    expect(await join(code)).toMatchObject({ ok: true, already: false, started: false });

    // Seven hours on it could be started again, and its host has just had a new code made.
    await d1(`${startUp(id)}; UPDATE tournament_entries SET registered_at = registered_at - ${7 * 60 * MIN} WHERE tournament_id = '${id}'`);
    const renewed = await host.client.post(`/api/tournaments/${id}/code`);
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
    await d1(earlier(id, MIN));
    await minute();
    expect(await row(id)).toMatchObject({ status: 'registering', registered: 2 });

    // The guest leaves and registers again, and that start fails too: the next run makes it, long as the host has waited.
    await d1(startDown(id));
    expect((await guest.client.post(`/api/tournaments/${id}/unregister`)).status).toBe(200);
    expect(await join(renewed.body.code)).toMatchObject({ ok: true, already: false, started: false });
    await d1(`${startUp(id)}; ${earlier(id, MIN)}`);
    const t = await row(id);
    await minute();
    await expectOneStart({ t, members: [host, guest] });
  }, 180_000);
});

describe('the alerts of tournaments that need an operator', () => {
  it('are the codes of the "needs recovery" list, one alert each, and end when the tournaments no longer need one', async () => {
    const now = Date.now();
    const members = await pair();
    const value = (v: string | number | null) => (v === null ? 'NULL' : typeof v === 'number' ? v : `'${v}'`);
    const insert = (table: string, r: Record<string, string | number | null>) => `INSERT INTO ${table} (${Object.keys(r).join(', ')}) VALUES (${Object.values(r).map(value).join(', ')})`;
    /** A tournament and its table as D1 has them: running since half an hour ago and seen just now, unless `over` says otherwise. */
    const seed = (id: string, over: Record<string, string | number | null> = {}, table = 'open') => {
      const { name: _, ...s } = HEADS_UP;
      const t = {
        id, name: id, status: 'running', capacity: s.capacity, min_players: s.minPlayers, start_stack: s.startStack, levels: JSON.stringify(s.levels), level_ms: MIN, turn_seconds: s.turnSeconds,
        tb_enabled: 1, tb_initial_ms: 30_000, tb_max_ms: 60_000, tb_unit_ms: 10_000, tb_refill_hands: 10, tb_refill_ms: 5_000, min_hands: 0, require_verified: 0, auto_start: 1, roster: 2,
        started_at: now - 30 * MIN, room_seen_at: now, updated_at: now - 3 * MIN, table_id: `sng-${id}`, ...over,
      };
      const seats = { max_seats: 6, small_blind: 10, big_blind: 20, min_buy_in: 200, max_buy_in: 200, turn_seconds: s.turnSeconds, room_type: 'tournament', status: table };
      return [insert('tournaments', t), ...(t.table_id ? [insert('tables', { id: t.table_id, name: id, ...seats })] : [])];
    };
    const before = { status: 'registering', started_at: null, room_seen_at: null, table_id: null };
    const need: Record<string, TournamentRecoveryCode> = {
      opssilent000: 'room_silent',
      opspausing00: 'pause_stuck',
      opsresumed00: 'resume_stuck',
      opsstalled00: 'stalled',
      opsleftopen0: 'table_open',
      opsstarting0: 'start_stuck',
    };
    await d1(
      [
        ...seed('opssilent000', { room_seen_at: now - 16 * MIN }),
        ...seed('opspausing00', { pause_requested: 1, pause_changed_at: now - 11 * MIN }),
        ...seed('opsresumed00', { pause_changed_at: now - 3 * MIN, paused_at: now - 5 * MIN }),
        ...seed('opsstalled00', { paused_at: now - 20 * MIN }),
        ...seed('opsleftopen0', { status: 'finished', finished_at: now - 12 * MIN }, 'closing'),
        ...seed('opsstarting0', before),
        startDown('opsstarting0'),
        ...members.map((m) => insert('tournament_entries', { tournament_id: 'opsstarting0', user_id: m.me.id, status: 'registered', registered_at: now - 3 * MIN })),
        // In play, paused by its room, resumed (its hand is on), waiting for players, and over.
        ...seed('opsplaying00'),
        ...seed('opspaused000', { pause_requested: 1, pause_changed_at: now - 11 * MIN, paused_at: now - 10 * MIN }),
        ...seed('opsresuming0', { pause_changed_at: now - 11 * MIN }),
        ...seed('opswaiting00', { ...before, roster: 0 }),
        ...seed('opsended0000', { status: 'finished', finished_at: now - 12 * MIN }, 'closed'),
      ].join('; '),
    );

    // A clock that stands is reported the second time it is seen.
    await minute();
    await minute();
    const expected = Object.entries(need).sort();
    expect((await openAlerts()).map((a) => [a.detail.tournament, a.detail.issue]).sort()).toEqual(expected);
    const list = (await admin.get('/api/admin/tournaments?recovery=1&limit=100')).body as { tournaments: AdminTournamentRow[]; counts: { recovery: number } };
    expect(list.tournaments.flatMap((t) => t.recovery.map((code) => [t.id, code])).sort()).toEqual(expected);
    expect(list.counts.recovery).toBe(expected.length);

    const ids = Object.keys(need).map((id) => `'${id}'`).join(', ');
    await d1(`UPDATE tournaments SET status = 'aborted', aborted_at = ${now} WHERE id IN (${ids}); UPDATE tables SET status = 'closed' WHERE id IN (SELECT table_id FROM tournaments WHERE id IN (${ids}))`);
    await minute();
    expect(await openAlerts()).toEqual([]);
  }, 180_000);

  it('name a private one by its id alone, and lead nobody to it who could not see it', async () => {
    const [host, guest] = await pair();
    const name = uniq('Night ');
    const made = await host.client.post('/api/tournaments/private', { templateId: tpl.id, name });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { id, code } = made.body as { id: string; code: string };
    // Full, but not started: its code still counts.
    await d1(startDown(id));
    const joined = await guest.client.post('/api/tournaments/join', { code });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    expect(joined.body).toEqual({ ok: true, id, already: false, started: false, tableId: null });
    const [kept] = await d1<{ hash: string }>(`${earlier(id, 3 * MIN)} RETURNING join_code_hash AS hash`);
    expect(kept!.hash).toBeTruthy();

    await minute();
    const [alert] = await alertsOf(id);
    expect(alert).toMatchObject({ detail: { issue: 'start_stuck', tournament: id } });
    const incident = await admin.get(`/api/admin/monitor/alerts/${alert!.id}`);
    expect(incident.status).toBe(200);
    const events = (await admin.get('/api/admin/monitor/events')).body;
    const records = await d1(`SELECT * FROM ops_alerts`);
    const log = await d1(`SELECT * FROM ops_events`);
    const told = JSON.stringify([alert, incident.body, events, records, log]);
    expect(told).toContain(id);
    for (const secret of [name, code, kept!.hash, ...[host, guest].flatMap((m) => [m.me.id, m.me.nickname, m.email])]) expect(told).not.toContain(secret);
    for (const secret of [name, code, kept!.hash]) expect(own!.log()).not.toContain(secret);

    // An administrator on table duty has the alert, not the tournament.
    const tables = await staff((u) => promoteSql(`id = '${u}'`, ['dashboard', 'tables']));
    expect((await alertsOf(id, tables)).map((a) => a.id)).toEqual([alert!.id]);
    expect((await tables.get(`/api/admin/tournaments/${id}`)).status).toBe(403);
    await d1(startUp(id));
  }, 180_000);

  it('call a resume stuck only while its room has not confirmed it', async () => {
    const t = await open();
    const [a, b] = await pair();
    await register(a, t.id);
    expect((await register(b, t.id)).body).toMatchObject({ ok: true, started: true });
    // Both away: the hand is folded, no other is dealt and the clock stands.
    const seated = await Promise.all([sit(a, t.id), sit(b, t.id)]);
    await dealtStacks(seated[0]!);
    for (const ws of seated) expect(await ws.request({ t: 'sitOut' })).toMatchObject({ t: 'ack' });
    await seated.find((ws) => isMyTurn(ws.state!))?.act('fold');
    await seated[0]!.waitState((s) => s.tournament!.levelEndsAt === null && (!s.hand || s.hand.actorSeat === null), 30_000, 'the clock to stop');
    for (let i = 0; (await row(t.id)).clockStoppedAt === null; i++) {
      expect(i, 'D1 to have the stopped clock').toBeLessThan(40);
      await sleep(250);
    }

    const v = (await row(t.id)).version;
    const pause = await admin.post(`/api/admin/tournaments/${t.id}/pause`, { baseVersion: v });
    expect(pause.body, JSON.stringify(pause.body)).toMatchObject({ ok: true, roomConfirmed: true });
    const resume = await admin.post(`/api/admin/tournaments/${t.id}/resume`, { baseVersion: v + 1 });
    expect(resume.body, JSON.stringify(resume.body)).toMatchObject({ ok: true, roomConfirmed: true });
    // Three minutes on (it would count as stuck after two) the clock still stands, but not for want of the resume.
    await d1(`UPDATE tournaments SET pause_changed_at = pause_changed_at - ${3 * MIN}, paused_at = paused_at - ${3 * MIN} WHERE id = '${t.id}'`);
    await minute();
    expect(await row(t.id)).toMatchObject({ status: 'running', pauseRequested: false, recovery: [] });
    expect(await alertsOf(t.id)).toEqual([]);

    // As D1 has a resume whose room did not answer.
    await d1(`UPDATE tournaments SET pause_changed_at = ${Date.now() - 3 * MIN}, paused_at = ${Date.now() - 4 * MIN} WHERE id = '${t.id}'`);
    await minute();
    expect((await row(t.id)).recovery).toEqual(['resume_stuck']);
    expect((await alertsOf(t.id)).map((x) => [x.severity, x.detail.issue])).toEqual([['error', 'resume_stuck']]);
    const recover = await admin.post(`/api/admin/tournaments/${t.id}/recover`, {});
    expect(recover.status, JSON.stringify(recover.body)).toBe(200);
    expect((await row(t.id)).recovery).toEqual([]);
    await minute();
    expect(await alertsOf(t.id)).toEqual([]);
  }, 180_000);
});
