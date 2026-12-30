// The client every request goes through (src/lib/api.ts): a read nothing comes back for is given up as an error the
// pages already show, one that is still coming is not, the caller's own cancel stays a cancel, and a write is never
// given up by the page (it may have reached the server).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/lib/api';

const SILENCE = 30_000;
/** The requests sent, each waiting for the test to answer it; like fetch, one ends with its signal's reason. */
let sent: { init: RequestInit; answer: (r: Response) => void; lose: () => void }[];

beforeEach(() => {
  sent = [];
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    (_: string, init: RequestInit) =>
      new Promise<Response>((answer, fail) => {
        const cut = () => fail(init.signal!.reason);
        if (init.signal?.aborted) return cut();
        init.signal?.addEventListener('abort', cut);
        sent.push({ init, answer, lose: () => fail(new TypeError('Failed to fetch')) });
      }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** How a request ended, or that it has not yet. */
function follow(p: Promise<unknown>) {
  const s: { state: 'waiting' | 'answered' | 'failed'; value?: unknown; error?: unknown } = { state: 'waiting' };
  p.then(
    (value) => Object.assign(s, { state: 'answered', value }),
    (error: unknown) => Object.assign(s, { state: 'failed', error }),
  );
  return s;
}

/** An answer to the last request whose body comes piece by piece, cut off with the request like fetch's own. */
function arriving() {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const { init, answer } = sent.at(-1)!;
  init.signal?.addEventListener('abort', () => body.error(init.signal!.reason));
  answer(new Response(new ReadableStream<Uint8Array>({ start: (c) => void (body = c) })));
  return { piece: (p: Uint8Array) => body.enqueue(p), end: () => body.close() };
}

const bytes = (s: string) => new TextEncoder().encode(s);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('a read nothing comes back for', () => {
  it('is given up after 30 s of silence, as a failure and not as a refusal or a cancel', async () => {
    const r = follow(api('/api/x'));
    await pass(SILENCE - 1);
    expect(r.state).toBe('waiting');
    await pass(1);
    expect(r.state).toBe('failed');
    expect(r.error).not.toBeInstanceOf(ApiError);
    expect((r.error as Error).name).toBe('TimeoutError');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is given up when its answer stops half way', async () => {
    const r = follow(api('/api/x'));
    await pass(20_000);
    const body = arriving();
    body.piece(bytes('{"hands":'));
    await pass(SILENCE - 1);
    expect(r.state).toBe('waiting');
    await pass(1);
    expect(r.state).toBe('failed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is given up when its caller could cancel it too, without canceling anything of the caller', async () => {
    const own = new AbortController();
    const r = follow(api('/api/x', { signal: own.signal }));
    await pass(SILENCE);
    expect(r.state).toBe('failed');
    expect(own.signal.aborted).toBe(false);
  });
});

describe('a read that is not lost', () => {
  it('is not cut off while a long answer keeps coming on a slow line', async () => {
    const r = follow(api('/api/me/hands/export?format=json'));
    await pass(20_000);
    const body = arriving();
    const whole = bytes(JSON.stringify({ text: '느린 연결에서 받은 파일' }));
    // In pieces of 5 bytes, which cut the three-byte letters: over three minutes in all.
    for (let i = 0; i < whole.length; i += 5) {
      body.piece(whole.slice(i, i + 5));
      await pass(SILENCE - 1_000);
      expect(r.state).toBe('waiting');
    }
    body.end();
    await pass(0);
    expect(r).toMatchObject({ state: 'answered', value: { text: '느린 연결에서 받은 파일' } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no timer behind: answered, refused or with the connection lost', async () => {
    const ok = follow(api('/api/x'));
    sent[0]!.answer(new Response('{"a":1}'));
    await pass(0);
    expect(ok).toMatchObject({ state: 'answered', value: { a: 1 } });
    expect(vi.getTimerCount()).toBe(0);

    const refused = follow(api('/api/x'));
    sent[1]!.answer(new Response('{"error":{"code":"rate_limited","message":"slow down"}}', { status: 429 }));
    await pass(0);
    expect(refused.error).toMatchObject({ status: 429, code: 'rate_limited' });
    expect(vi.getTimerCount()).toBe(0);

    const lost = follow(api('/api/x'));
    sent[2]!.lose();
    await pass(0);
    expect(lost.error).toBeInstanceOf(TypeError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends as a cancel when its caller cancels it, before the answer or half way through it', async () => {
    const early = new AbortController();
    const a = follow(api('/api/x', { signal: early.signal }));
    await pass(1_000);
    early.abort();
    await pass(0);
    expect((a.error as Error).name).toBe('AbortError');

    const late = new AbortController();
    const b = follow(api('/api/x', { signal: late.signal }));
    await pass(1_000);
    arriving().piece(bytes('{"a":'));
    await pass(1_000);
    late.abort();
    await pass(0);
    expect((b.error as Error).name).toBe('AbortError');

    // Canceled before it was asked for.
    const c = follow(api('/api/x', { signal: early.signal }));
    await pass(0);
    expect((c.error as Error).name).toBe('AbortError');
    expect(sent).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps no hold on a signal its caller goes on using', async () => {
    const own = new AbortController();
    const added = vi.spyOn(own.signal, 'addEventListener');
    const removed = vi.spyOn(own.signal, 'removeEventListener');
    const r = follow(api('/api/x', { signal: own.signal }));
    sent[0]!.answer(new Response('{}'));
    await pass(0);
    expect(r.state).toBe('answered');
    expect(removed.mock.calls).toEqual(added.mock.calls);
  });
});

describe('a write', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s waits for its answer however long it takes', async (method) => {
    const own = new AbortController();
    const r = follow(api('/api/x', { method, body: {}, signal: own.signal }));
    expect(vi.getTimerCount()).toBe(0);
    await pass(10 * 60_000);
    expect(r.state).toBe('waiting');
    sent[0]!.answer(new Response('{"ok":true}'));
    await pass(0);
    expect(r).toMatchObject({ state: 'answered', value: { ok: true } });
  });

  it('with a body and no method named is one too', async () => {
    const r = follow(api('/api/x', { body: { n: 1 } }));
    await pass(10 * 60_000);
    expect(r.state).toBe('waiting');
  });
});
