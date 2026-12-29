// For unit tests only (never imported by the worker): a TableRoom on an in-memory Durable Object and the D1 of
// test-sqlite.ts, so a test decides when D1 answers and when the alarm fires. Import it before './room' is loaded.
import { vi } from 'vitest';
import type { ClientMessage, ServerMessage, TableView } from '@jc/types';
import { d1Of, migratedDb, type SqliteDb } from '../../api/src/lib/test-sqlite';
import type { MttCall } from './mtt';
import type { Env } from './room';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: DurableObjectState,
      readonly env: unknown,
    ) {}
  },
}));

/** A hibernatable socket as the room sees it: what it was sent is kept, newest last. */
class FakeSocket {
  readyState = 1;
  sent: ServerMessage[] = [];
  closed: { code: number; reason: string } | null = null;
  /** Whether the room took it as a connection (a refused one it only accepts, to say why it closes it). */
  taken = false;
  private attached: unknown = null;
  constructor(public tags: string[]) {}
  accept() {}
  send(data: string) {
    this.sent.push(JSON.parse(data) as ServerMessage);
  }
  close(code: number, reason: string) {
    this.readyState = 3;
    this.closed = { code, reason };
  }
  serializeAttachment(v: unknown) {
    this.attached = structuredClone(v);
  }
  deserializeAttachment() {
    return structuredClone(this.attached);
  }
}

class FakeStorage {
  readonly map = new Map<string, unknown>();
  alarm: number | null = null;
  puts = 0;
  async get(key: string) {
    return structuredClone(this.map.get(key));
  }
  async put(a: string | Record<string, unknown>, b?: unknown) {
    this.puts++;
    for (const [k, v] of typeof a === 'string' ? [[a, b] as const] : Object.entries(a)) this.map.set(k, structuredClone(v));
  }
  async delete(key: string) {
    return this.map.delete(key);
  }
  async list({ prefix }: { prefix: string }) {
    return new Map([...this.map].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)]));
  }
  async getAlarm() {
    return this.alarm;
  }
  async setAlarm(at: number) {
    this.alarm = at;
  }
  async deleteAlarm() {
    this.alarm = null;
  }
}

/** The two ends of a handshake: the room keeps the second, the harness looks at it (`RoomHarness.handshake`). */
class FakePair {
  static last: FakeSocket | null = null;
  readonly 0 = new FakeSocket([]);
  readonly 1 = (FakePair.last = new FakeSocket([]));
}

/** An upgrade is a response with status 101, which Node does not make. */
class UpgradeResponse extends Response {
  constructor(body?: BodyInit | null, init?: ResponseInit) {
    super(body, init?.status === 101 ? { ...init, status: 200 } : init);
  }
}

/** A player's connection: `send` resolves once the room has dealt with the message. */
export class Player {
  readonly ws: FakeSocket;
  constructor(
    private readonly h: RoomHarness,
    readonly userId: string,
    /** The sign-in it was opened with (the api's handshake verified it just now). */
    readonly session: string,
  ) {
    this.ws = new FakeSocket([userId]);
    const now = Date.now();
    this.ws.serializeAttachment({ userId, nickname: userId, avatarUrl: null, role: 'user', codeHash: null, sessionId: session, authAt: now, connId: `c-${userId}`, connectedAt: now });
    h.sockets.push(this.ws);
  }
  get state(): TableView {
    const m = this.ws.sent.findLast((x) => x.t === 'state');
    if (!m) throw new Error('no state yet');
    return (m as Extract<ServerMessage, { t: 'state' }>).state;
  }
  async send(msg: ClientMessage): Promise<ServerMessage | undefined> {
    const n = this.ws.sent.length;
    await this.h.room.webSocketMessage(this.ws as unknown as WebSocket, JSON.stringify(msg));
    const id = 'reqId' in msg ? msg.reqId : 'intentId' in msg ? msg.intentId : undefined;
    return this.ws.sent.slice(n).find((m) => (m.t === 'ack' || m.t === 'error') && m.reqId === id);
  }
  act(type: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin', amount?: number) {
    const hand = this.state.hand!;
    return this.send({ t: 'action', intentId: `act-${hand.id.slice(0, 8)}-${hand.seq}`, handId: hand.id, seq: hand.seq, type, ...(amount === undefined ? {} : { amount }) });
  }
}

export interface TableOptions {
  maxSeats?: number;
  turnSeconds?: number;
  minBuyIn?: number;
  maxBuyIn?: number;
}

export class RoomHarness {
  readonly db: SqliteDb = migratedDb();
  readonly storage = new FakeStorage();
  readonly sockets: FakeSocket[] = [];
  room!: InstanceType<(typeof import('./room'))['TableRoom']>;
  /** Set: every D1 call waits for it before it runs (a rejection is the call's failure). */
  d1Gate: Promise<void> | null = null;
  /** Set: D1 carries its writes out, and the answer is lost on the way back. */
  d1Deaf = false;
  /** Set: a D1 call with a statement it says yes to fails, and nothing of the call is carried out. */
  d1Refuses: ((sql: string, params: unknown[]) => boolean) | null = null;
  d1Calls = 0;
  /** Answers a tournament table's call (JSON) instead of its coordinator (null: there is none to reach). Taken on by `wake`. */
  coordinator: ((call: MttCall) => Promise<unknown>) | null = null;
  private readonly d1: D1Database;

  constructor(o: TableOptions = {}) {
    this.db.exec(`INSERT INTO tables (id, name, max_seats, small_blind, big_blind, min_buy_in, max_buy_in, turn_seconds)
      VALUES ('t-1', 't', ${o.maxSeats ?? 6}, 5, 10, ${o.minBuyIn ?? 100}, ${o.maxBuyIn ?? 1000}, ${o.turnSeconds ?? 20})`);
    const real = d1Of(this.db) as unknown as Record<string, (...a: unknown[]) => unknown>;
    type Statement = { sql: string; params: unknown[] };
    const gated = async <T>(stmts: Statement[], fn: () => T): Promise<Awaited<T>> => {
      this.d1Calls++;
      if (this.d1Gate) await this.d1Gate;
      if (stmts.some((s) => this.d1Refuses?.(s.sql, s.params))) throw new Error('D1 refused');
      return await fn();
    };
    const answered = async <T>(p: Promise<T>): Promise<T> => {
      const r = await p;
      if (this.d1Deaf) throw new Error('D1 connection lost');
      return r;
    };
    type Real = Statement & Record<'bind' | 'all' | 'first' | 'run', (...a: unknown[]) => unknown>;
    const wrap = (s: Real): unknown => ({
      raw: s,
      bind: (...a: unknown[]) => wrap(s.bind(...a) as Real),
      all: () => gated([s], () => s.all()),
      first: () => gated([s], () => s.first()),
      run: () => answered(gated([s], () => s.run())),
    });
    this.d1 = {
      prepare: (sql: string) => wrap(real.prepare!(sql) as Real),
      batch: (stmts: { raw: Real }[]) => answered(gated(stmts.map((s) => s.raw), () => real.batch!(stmts.map((s) => s.raw)))),
    } as unknown as D1Database;
  }

  /** The room as a Durable Object woken now: nothing in memory, the storage as it is. */
  async wake(): Promise<void> {
    const { TableRoom } = await import('./room');
    let ready: Promise<unknown> = Promise.resolve();
    const ctx = {
      storage: this.storage,
      setWebSocketAutoResponse: () => undefined,
      blockConcurrencyWhile: (fn: () => Promise<unknown>) => (ready = fn()),
      getWebSockets: (tag?: string) => this.sockets.filter((s) => s.readyState === 1 && (tag === undefined || s.tags.includes(tag))),
      acceptWebSocket: (ws: unknown, tags: string[]) => this.sockets.push(Object.assign(ws as FakeSocket, { tags, taken: true })),
      waitUntil: (p: Promise<unknown>) => void p.catch(() => undefined),
    } as unknown as DurableObjectState;
    const stub = { fetch: async () => Response.json({ ok: true }) };
    const REALTIME = { idFromName: (n: string) => n, get: () => stub } as unknown as DurableObjectNamespace;
    const mtt = { fetch: async (_url: string, init: RequestInit) => Response.json(await this.coordinator!(JSON.parse(String(init.body)) as MttCall)) };
    const TOURNAMENTS = { idFromName: (n: string) => n, get: () => mtt } as unknown as DurableObjectNamespace;
    const env: Env = { DB: this.d1, INTERNAL_SECRET: 'secret', ENVIRONMENT: 'test', REALTIME, ...(this.coordinator ? { TOURNAMENTS } : {}) };
    this.room = new TableRoom(ctx, env);
    await ready;
    if (!this.storage.map.has('tableId')) await this.internal('status');
  }

  async internal(action: string, query = ''): Promise<Response> {
    return this.room.fetch(new Request(`https://room/internal/t-1/${action}${query}`, { headers: { 'x-jc-internal': 'secret' } }));
  }

  /** A member's handshake as the api hands it on: who it is, and the browser's own headers. */
  async handshake(identity: { userId: string; sessionId?: string }, headers: Record<string, string> = {}): Promise<{ status: number; ws: FakeSocket }> {
    FakePair.last = null;
    const full = { nickname: identity.userId, avatarUrl: null, role: 'user', codeHash: null, authAt: Date.now(), ...identity };
    const r = await this.room.fetch(
      new Request('https://room/ws/t-1', { headers: { ...headers, 'x-jc-internal': 'secret', 'x-jc-identity': encodeURIComponent(JSON.stringify(full)), upgrade: 'websocket' } }),
    );
    return { status: r.status, ws: FakePair.last! };
  }

  /** A member, signed in, with a connection to the room. */
  member(userId: string, balance = 10_000): Player {
    const session = `s-${userId}`;
    this.db.exec(`INSERT INTO users (id, email, password_hash, nickname, balance) VALUES ('${userId}', '${userId}@x.dev', 'x', '${userId}', ${balance});
      INSERT INTO chip_ledger (id, user_id, type, amount, balance_after, idempotency_key) VALUES ('g-${userId}', '${userId}', 'signup_grant', ${balance}, ${balance}, 'signup:${userId}');
      INSERT INTO sessions (id, user_id, token_hash, kind, expires_at) VALUES ('${session}', '${userId}', 'hash-${session}', 'user', ${Date.now() + 86_400_000});`);
    return new Player(this, userId, session);
  }

  async seat(userId: string, seatIndex: number, buyIn = 500): Promise<Player> {
    const p = this.member(userId);
    const r = await p.send({ t: 'sit', seatIndex, buyIn, reqId: `sit-request-${userId}` });
    if (r?.t !== 'ack') throw new Error(`not seated: ${JSON.stringify(r)}`);
    return p;
  }

  /** The clock reaches the alarm, and the alarm runs. */
  async alarm(at = this.storage.alarm!): Promise<void> {
    if (at > Date.now()) vi.setSystemTime(at);
    this.storage.alarm = null;
    await this.room.alarm();
  }

  balance(userId: string): number {
    return Number(this.db.prepare('SELECT balance FROM users WHERE id = ?').all(userId)[0]!.balance);
  }
}

/** Lets everything that only waits for promises run. */
export const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};

/** The room in the tests keeps its own time: only `Date` is faked, so promises and timers behave as ever. */
export function roomClock() {
  vi.stubGlobal('WebSocketRequestResponsePair', class {});
  vi.stubGlobal('WebSocketPair', FakePair);
  vi.stubGlobal('Response', UpgradeResponse);
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 30, 12) });
}
