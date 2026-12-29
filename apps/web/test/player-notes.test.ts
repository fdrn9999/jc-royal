// The member's own player notes on the client (src/lib/playerNotes.ts): the marks the seats show follow every save at
// once, never show another account's, and a memo not saved yet is kept while its card is closed.
import { MEMBER_HEADER, NOTE_COLORS } from '@jc/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccountListener } from '../src/lib/api';
import { draftOf, inTurn, keepDraft, loadMarks, marksOf, noteChanged, notesApi, onNoteChanged, readSettled } from '../src/lib/playerNotes';
import { NOTE_SHAPES } from '../src/lib/noteShapes';

/** Answers of the marks endpoint, given by hand and in any order. */
let asked: { resolve: (marks: { id: string; color: string | null }[]) => void; reject: () => void }[] = [];
const answer = (marks: { id: string; color: string | null }[]) => new Response(JSON.stringify({ marks }), { status: 200 });

beforeEach(() => {
  asked = [];
  vi.stubGlobal('fetch', (path: string) => {
    expect(path).toBe('/api/me/player-notes/marks');
    return new Promise<Response>((resolve, reject) => {
      asked.push({ resolve: (m) => resolve(answer(m)), reject: () => reject(new TypeError('offline')) });
    });
  });
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
const member = () => `member-${++n}`;
const note = (color: (typeof NOTE_COLORS)[number] | null, memo: string | null) => ({ color, memo, rev: 1, updatedAt: 1 });

describe('the marks on the seats', () => {
  it('shows what the server has, for the member who asked only', async () => {
    const me = member();
    const load = loadMarks(me);
    asked[0]!.resolve([{ id: 'a', color: 'red' }, { id: 'b', color: null }]);
    await load;
    expect([...marksOf(me)]).toEqual([['a', 'red'], ['b', null]]);
    expect(marksOf(member()).size).toBe(0);
    expect(marksOf(undefined).size).toBe(0);
  });

  it('follows a save at once: another colour, a memo alone, and a note that is gone', async () => {
    const me = member();
    const load = loadMarks(me);
    asked[0]!.resolve([{ id: 'a', color: 'red' }]);
    await load;
    noteChanged(me, 'a', note('blue', 'x'));
    noteChanged(me, 'b', note(null, 'only text'));
    expect([...marksOf(me)]).toEqual([['a', 'blue'], ['b', null]]);
    noteChanged(me, 'a', note(null, null));
    expect([...marksOf(me)]).toEqual([['b', null]]);
  });

  it('keeps the same object while nothing changed, so no seat is drawn again', async () => {
    const me = member();
    const load = loadMarks(me);
    asked[0]!.resolve([{ id: 'a', color: 'red' }]);
    await load;
    const before = marksOf(me);
    noteChanged(me, 'a', note('red', 'a longer memo'));
    expect(marksOf(me)).toBe(before);
    const again = loadMarks(me);
    asked[1]!.resolve([{ id: 'a', color: 'red' }]);
    await again;
    expect(marksOf(me)).toBe(before);
  });

  it('keeps a save made while the marks were being read', async () => {
    const me = member();
    const load = loadMarks(me);
    noteChanged(me, 'a', note('green', null));
    noteChanged(me, 'b', note(null, null));
    // Read by the server before the two saves.
    asked[0]!.resolve([{ id: 'a', color: 'red' }, { id: 'b', color: 'yellow' }, { id: 'c', color: 'purple' }]);
    await load;
    expect(new Map(marksOf(me))).toEqual(new Map([['a', 'green'], ['c', 'purple']]));
  });

  it('drops an answer that comes after another member signed in, and an older one after a newer', async () => {
    const first = member();
    const second = member();
    const slow = loadMarks(first);
    const next = loadMarks(second);
    asked[1]!.resolve([{ id: 'x', color: 'blue' }]);
    await next;
    asked[0]!.resolve([{ id: 'a', color: 'red' }]);
    await slow;
    expect([...marksOf(second)]).toEqual([['x', 'blue']]);
    expect(marksOf(first).size).toBe(0);

    const older = loadMarks(second);
    const newer = loadMarks(second);
    asked[3]!.resolve([{ id: 'x', color: 'green' }]);
    await newer;
    asked[2]!.resolve([{ id: 'x', color: 'blue' }]);
    await older;
    expect([...marksOf(second)]).toEqual([['x', 'green']]);
  });

  it('leaves the marks of the member signed in now alone when a save of the member before is answered late', async () => {
    const before = member();
    const now = member();
    const old = loadMarks(before);
    asked[0]!.resolve([]);
    await old;
    const load = loadMarks(now);
    asked[1]!.resolve([{ id: 'x', color: 'blue' }]);
    await load;
    noteChanged(before, 'a', note('red', null));
    expect([...marksOf(now)]).toEqual([['x', 'blue']]);
    expect(marksOf(before).size).toBe(0);

    // The same while the marks of the member signed in now are still being read.
    const again = loadMarks(now);
    noteChanged(before, 'a', note('red', null));
    asked[2]!.resolve([{ id: 'x', color: 'green' }]);
    await again;
    expect([...marksOf(now)]).toEqual([['x', 'green']]);
  });

  it('keeps the marks it has when a read fails, and says so to the caller', async () => {
    const me = member();
    const load = loadMarks(me);
    asked[0]!.resolve([{ id: 'a', color: 'red' }]);
    await load;
    const failed = loadMarks(me);
    asked[1]!.reject();
    await expect(failed).rejects.toThrow();
    expect([...marksOf(me)]).toEqual([['a', 'red']]);
  });
});

describe('a request about notes', () => {
  it('says for which member it is made, and has the account read again when somebody else is signed in by then', async () => {
    const sent: [string, RequestInit | undefined][] = [];
    let status = 200;
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      sent.push([path, init]);
      return Promise.resolve(new Response(JSON.stringify(status === 200 ? { ok: true } : { error: { code: 'account_changed', message: 'x' } }), { status }));
    });
    const changed = vi.fn();
    setAccountListener(changed);

    await notesApi('ann-1', '/bob', { method: 'DELETE' });
    await notesApi('ann-1', '/bob', { method: 'PUT', body: { color: null } });
    expect(sent.map(([path, init]) => [path, init?.method, new Headers(init?.headers).get(MEMBER_HEADER)])).toEqual([
      ['/api/me/player-notes/bob', 'DELETE', 'ann-1'],
      ['/api/me/player-notes/bob', 'PUT', 'ann-1'],
    ]);
    expect(new Headers(sent[1]![1]?.headers).get('Content-Type')).toBe('application/json');
    expect(changed).not.toHaveBeenCalled();

    status = 409;
    await expect(notesApi('ann-1', '/marks')).rejects.toMatchObject({ code: 'account_changed' });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe('requests about one note', () => {
  /** A request that is answered by hand. */
  const asks = () => {
    const sent: string[] = [];
    const answers = new Map<string, { resolve: (v: string) => void; reject: (e: Error) => void }>();
    const ask = (name: string) => () => {
      sent.push(name);
      return new Promise<string>((resolve, reject) => answers.set(name, { resolve, reject }));
    };
    return { sent, ask, answers };
  };
  const settled = () => new Promise((go) => setTimeout(go));

  it('go out one after the other, in the order they were asked, also after a refused one', async () => {
    const me = member();
    const { sent, ask, answers } = asks();
    const save = inTurn(me, 'ann', ask('save'));
    const remove = inTurn(me, 'ann', ask('delete'));
    const read = inTurn(me, 'ann', ask('read'));
    expect(sent).toEqual(['save']); // the first one goes out at once
    answers.get('save')!.reject(new Error('refused'));
    await expect(save).rejects.toThrow('refused');
    await settled();
    expect(sent).toEqual(['save', 'delete']);
    answers.get('delete')!.resolve('gone');
    expect(await remove).toBe('gone');
    await settled();
    expect(sent).toEqual(['save', 'delete', 'read']);
    answers.get('read')!.resolve('empty');
    expect(await read).toBe('empty');
    await settled();
    void inTurn(me, 'ann', ask('next'));
    expect(sent.at(-1)).toBe('next'); // nothing is waited for any more
  });

  it('do not wait for another player’s note, or another member’s', () => {
    const [me, you] = [member(), member()];
    const { sent, ask } = asks();
    void inTurn(me, 'ann', ask('mine'));
    void inTurn(me, 'bob', ask('about bob'));
    void inTurn(you, 'ann', ask('yours'));
    expect(sent).toEqual(['mine', 'about bob', 'yours']);
  });
});

describe('a note that changed', () => {
  it('is told to who listens for that member, whoever’s marks are read, until they stop', () => {
    const [me, other] = [member(), member()];
    const heard: unknown[] = [];
    const stop = onNoteChanged(me, (...what) => heard.push(what));
    noteChanged(me, 'a', note('red', 'x'), 4);
    noteChanged(other, 'a', note('blue', 'y'));
    stop();
    noteChanged(me, 'a', note(null, null));
    expect(heard).toEqual([['a', note('red', 'x'), 4]]);
  });

  it('brings the memo kept for it along before anybody hears of it', () => {
    const me = member();
    keepDraft(me, 'a', { text: 'x and more', rev: 4 });
    keepDraft(me, 'b', { text: 'y', rev: 4 });
    let then: unknown;
    const stop = onNoteChanged(me, () => (then = draftOf(me, 'a')));
    noteChanged(me, 'a', { ...note('red', 'x'), rev: 9 }, 4);
    stop();
    expect(then).toEqual({ text: 'x and more', rev: 9 });
    expect(draftOf(me, 'b')).toEqual({ text: 'y', rev: 4 });
  });
});

describe('a list of notes being read', () => {
  it('is read again when a note changed on the way, and only then', async () => {
    const [me, other] = [member(), member()];
    const answers: ((v: string) => void)[] = [];
    const read = () => new Promise<string>((r) => answers.push(r));
    const list = readSettled(me, read);
    noteChanged(me, 'a', note(null, null));
    answers[0]!('with the note that is gone');
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    noteChanged(other, 'a', note(null, null));
    answers[1]!('without it');
    expect(await list).toBe('without it');
    expect(answers).toHaveLength(2);
  });

  it('ends with the request that fails', async () => {
    await expect(readSettled(member(), () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
  });
});

describe('a memo not saved yet', () => {
  it('is kept per member and player until it is saved or thrown away', () => {
    const me = member();
    const other = member();
    keepDraft(me, 'a', { text: 'half a thought', rev: 3 });
    expect(draftOf(me, 'a')).toEqual({ text: 'half a thought', rev: 3 });
    expect(draftOf(me, 'b')).toBeNull();
    expect(draftOf(other, 'a')).toBeNull();
    keepDraft(me, 'a', null);
    expect(draftOf(me, 'a')).toBeNull();
  });
});

describe('the colours', () => {
  it('each have a shape of their own, so none is told by colour alone', () => {
    const shapes = NOTE_COLORS.map((c) => NOTE_SHAPES[c]);
    expect(shapes.every(Boolean)).toBe(true);
    expect(new Set(shapes).size).toBe(NOTE_COLORS.length);
  });
});
