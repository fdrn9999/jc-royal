// The page's realtime socket (src/lib/realtime.ts): the hub keeps no events for a socket that is not there yet, so what
// changed before an opening (after the screens' first read, or while it was down) arrives as nothing. Every opening, the
// first one too, has the screens read what they show once more. The check of what a socket sends loads with the first one.
import { RealtimeEventSchema } from '@jc/types';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRealtimeResync, realtimeUp, startRealtime, stopRealtime } from '../src/lib/realtime';

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  sent: string[] = [];
  send(frame: string) {
    this.sent.push(frame);
  }
  close() {}
  hello() {
    this.readyState = FakeSocket.OPEN;
    this.onmessage?.({ data: JSON.stringify({ t: 'hello', v: 1 }) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.({ code: 1006 });
  }
  pong() {
    this.onmessage?.({ data: '{"t":"pong"}' });
  }
  event(e: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify({ t: 'event', e: { occurredAt: 1, ...e } }) });
  }
}

const latest = () => FakeSocket.all[FakeSocket.all.length - 1]!;
let off: () => void = () => {};

/** Waits on the real clock (the tests' own is stopped) for something that code still loading brings about. */
const realTimeout = setTimeout;
const wait = (ms: number) => new Promise((r) => realTimeout(r, ms));
async function until(what: () => boolean) {
  for (let i = 0; i < 1_000 && !what(); i++) await wait(5);
  expect(what()).toBe(true);
}

const page = () => {
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  vi.stubGlobal('window', new EventTarget());
};

// The check is there once a first socket was up; the tests below begin with it, as every socket of a page but the first.
beforeAll(async () => {
  page();
  startRealtime('first', () => {});
  latest().hello();
  await until(realtimeUp);
  stopRealtime();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.useFakeTimers();
  page();
});

afterEach(() => {
  off();
  stopRealtime();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('realtime socket openings', () => {
  it('the first opening reads again: a change between the first read and the hello is not missed', () => {
    const read = vi.fn();
    off = onRealtimeResync(read);
    startRealtime('A', () => {});
    expect(read).not.toHaveBeenCalled();
    latest().hello();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a socket that never opened, then one that does, reads again once', () => {
    const read = vi.fn();
    off = onRealtimeResync(read);
    startRealtime('B', () => {});
    latest().drop();
    vi.advanceTimersByTime(1_000);
    latest().drop();
    vi.advanceTimersByTime(2_000);
    expect(FakeSocket.all).toHaveLength(3);
    expect(read).not.toHaveBeenCalled();
    latest().hello();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('each opening again reads once more', () => {
    const read = vi.fn();
    off = onRealtimeResync(read);
    startRealtime('C', () => {});
    latest().hello();
    latest().drop();
    vi.advanceTimersByTime(1_000);
    latest().hello();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe('a sign-in that is gone, and a socket that died while the page slept', () => {
  it('a socket refused before it opens has the account read (an expired sign-in shows only as 1006), at most once a minute', () => {
    const check = vi.fn();
    startRealtime('D', check);
    latest().drop();
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    latest().drop();
    vi.advanceTimersByTime(2_000);
    latest().drop();
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    latest().drop();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('a socket that was open and closes is not a sign-in question', () => {
    const check = vi.fn();
    startRealtime('E', check);
    latest().hello();
    latest().drop();
    expect(check).not.toHaveBeenCalled();
  });

  it('back on the page with the socket thought open: a ping at once, and without an answer a new socket within the wait', () => {
    startRealtime('F', () => {});
    latest().hello();
    const first = latest();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(first.sent).toContain('{"t":"ping"}');
    vi.advanceTimersByTime(10_000);
    expect(realtimeUp()).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.all).toHaveLength(2);
    // The dead one is let go: nothing it says later counts.
    first.drop();
    latest().hello();
    expect(realtimeUp()).toBe(true);
  });

  it('back on the page with a live socket: the pong keeps it', () => {
    startRealtime('G', () => {});
    latest().hello();
    window.dispatchEvent(new Event('online'));
    latest().pong();
    vi.advanceTimersByTime(30_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(realtimeUp()).toBe(true);
  });
});

describe('the first socket, while the check of what it sends still loads', () => {
  type Check = { RealtimeEventSchema: typeof RealtimeEventSchema };
  let load: () => Promise<Check>;
  let loads = 0;
  const loaded: Check = { RealtimeEventSchema };
  let reported = 0;
  let rt: typeof import('../src/lib/realtime');
  let got: string[] = [];
  const dm = (eventId: string) => ({ type: 'social.dm.created', scope: 'user', eventId, payload: { peerId: 'p', seq: 1 } });

  // A page of its own each time: nothing loaded yet.
  beforeEach(async () => {
    vi.resetModules();
    loads = 0;
    reported = 0;
    got = [];
    vi.doMock('../src/lib/realtimeCheck', () => {
      loads++;
      return load();
    });
    vi.stubGlobal('fetch', (url: string) => {
      if (url === '/api/me/web-error') reported++;
      return Promise.resolve(new Response());
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    rt = await import('../src/lib/realtime');
    rt.onRealtime('social.dm.created', (e) => got.push(e.eventId));
    rt.onRealtime('member.vip.changed', (e) => got.push(e.eventId));
    rt.onRealtimeResync(() => got.push('read again'));
  });
  afterEach(() => {
    rt.stopRealtime();
    vi.doUnmock('../src/lib/realtimeCheck');
    vi.restoreAllMocks();
  });

  /** A check that arrives on `arrive()`. */
  const held = () => {
    let arrive = () => {};
    const there = new Promise<Check>((r) => (arrive = () => r(loaded)));
    load = () => there;
    return () => arrive();
  };

  it('opens at once; what arrives waits, and is taken whole and in order when the check is there', async () => {
    const arrive = held();
    rt.startRealtime('A', () => {});
    expect(FakeSocket.all).toHaveLength(1);
    latest().hello();
    latest().event(dm('e1'));
    latest().event({ type: 'member.vip.changed', scope: 'service', eventId: 'e2', resourceId: 'm', revision: 1, payload: { vip: 'gold' } });
    latest().event(dm('e3'));
    await until(() => loads === 1);
    // Not up yet for the screens: they go on polling as without a socket.
    expect(rt.realtimeUp()).toBe(false);
    expect(got).toEqual([]);
    arrive();
    await until(rt.realtimeUp);
    expect(got).toEqual(['read again', 'e1', 'e2', 'e3']);
    // From here on at once, and still checked.
    latest().event(dm('e4'));
    latest().event({ ...dm('e5'), payload: { peerId: 'p', seq: 'x' } });
    expect(got).toEqual(['read again', 'e1', 'e2', 'e3', 'e4']);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('a check that does not load is reported once and costs no socket: events are taken by their outline, and the next socket asks for the check again', async () => {
    const signedOut = vi.fn();
    load = () => Promise.reject(new Error('gone'));
    rt.startRealtime('A', signedOut);
    latest().hello();
    latest().event(dm('e1'));
    await until(rt.realtimeUp);
    expect(got).toEqual(['read again', 'e1']);
    latest().event(dm('e2'));
    latest().event(dm('e2'));
    for (const odd of [null, 'e3', { ...dm('e3'), eventId: undefined }, { ...dm('e3'), type: 1 }, { ...dm('e3'), type: 'of.a.newer.server' }]) latest().event(odd);
    expect(got).toEqual(['read again', 'e1', 'e2']);
    expect(rt.realtimeUp()).toBe(true);
    expect(FakeSocket.all).toHaveLength(1);
    expect(reported).toBe(1);
    expect(signedOut).not.toHaveBeenCalled();

    load = () => Promise.resolve(loaded);
    latest().drop();
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.all).toHaveLength(2);
    latest().hello();
    await until(() => loads === 2);
    await vi.dynamicImportSettled();
    latest().event({ ...dm('e4'), payload: { peerId: 'p', seq: 'x' } });
    latest().event(dm('e5'));
    expect(got).toEqual(['read again', 'e1', 'e2', 'read again', 'e5']);
  });

  it('a check that failed before the socket opened leaves the socket to open', async () => {
    const signedOut = vi.fn();
    load = () => Promise.reject(new Error('gone'));
    rt.startRealtime('A', signedOut);
    await until(() => reported === 1);
    expect(signedOut).not.toHaveBeenCalled();
    latest().hello();
    latest().event(dm('e1'));
    expect(rt.realtimeUp()).toBe(true);
    expect(got).toEqual(['read again', 'e1']);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('signed out, or another member signed in, while it loads: nothing the first socket brought is taken', async () => {
    const arrive = held();
    rt.startRealtime('A', () => {});
    latest().hello();
    latest().event(dm('of A'));
    rt.stopRealtime();
    rt.startRealtime('B', () => {});
    latest().hello();
    latest().event(dm('of B'));
    arrive();
    await until(rt.realtimeUp);
    expect(got).toEqual(['read again', 'of B']);
  });

  it('a socket that closes while it loads: what it brought is taken, but it is not up', async () => {
    const arrive = held();
    rt.startRealtime('A', () => {});
    latest().hello();
    latest().event(dm('e1'));
    latest().drop();
    arrive();
    await until(() => got.length > 0);
    expect(got).toEqual(['e1']);
    expect(rt.realtimeUp()).toBe(false);
    vi.advanceTimersByTime(1_000);
    latest().hello();
    expect(rt.realtimeUp()).toBe(true);
    expect(got).toEqual(['e1', 'read again']);
  });
});
