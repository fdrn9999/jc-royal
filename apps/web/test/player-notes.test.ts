// The member's own player notes on the client (src/lib/playerNotes.ts): the marks the seats show follow every save at
// once, never show another account's, and a memo not saved yet is kept while its card is closed.
import { MEMBER_HEADER, NOTE_COLORS } from '@jc/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, setAccountListener } from '../src/lib/api';
import { draftOf, inTurn, keepDraft, loadMarks, marksOf, noteChanged, notesApi, onNoteChanged, readInTurn, readSettled, saveInTurn } from '../src/lib/playerNotes';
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
/** A request about one note, answered by hand; its answer is told as the editor and the list do. */
function request(me: string, id: string, to: ReturnType<typeof note>) {
  let go = () => {};
  const done = inTurn(me, id, () => new Promise<void>((r) => (go = r))).then(() => noteChanged(me, id, to));
  return { done, answer: () => (go(), done) };
}
const save = (me: string, id: string, to: ReturnType<typeof note>) => request(me, id, to).answer();

/** Requests answered by hand, and what went out so far. */
const asks = () => {
  const sent: string[] = [];
  const answers = new Map<string, { resolve: (v: string) => void; reject: (e: Error) => void }>();
  const ask = (name: string) => () => {
    sent.push(name);
    return new Promise<string>((resolve, reject) => answers.set(name, { resolve, reject }));
  };
  return { sent, ask, answers };
};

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
    await save(me, 'a', note('green', null));
    // Read by the server before the save: not shown, read again.
    asked[0]!.resolve([{ id: 'a', color: 'red' }, { id: 'c', color: 'purple' }]);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect([...marksOf(me)]).toEqual([['a', 'green']]);
    asked[1]!.resolve([{ id: 'a', color: 'green' }, { id: 'c', color: 'purple' }]);
    await load;
    expect(new Map(marksOf(me))).toEqual(new Map([['a', 'green'], ['c', 'purple']]));
  });

  it('shows what a read asked after a save says, also while an older read is still under way', async () => {
    const me = member();
    const older = loadMarks(me);
    await save(me, 'a', note('green', null));
    const newer = loadMarks(me);
    // Another device gave it another colour after the save here.
    asked[1]!.resolve([{ id: 'a', color: 'blue' }]);
    await newer;
    expect([...marksOf(me)]).toEqual([['a', 'blue']]);
    asked[0]!.resolve([{ id: 'a', color: 'red' }]);
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    asked[2]!.resolve([{ id: 'a', color: 'blue' }]);
    await older;
    expect([...marksOf(me)]).toEqual([['a', 'blue']]);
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

  it('that changes it waits for the card being read: an older answer would undo it on the page', async () => {
    const me = member();
    const { sent, ask, answers } = asks();
    const card = readInTurn(me, 'ann', ask('card'));
    void inTurn(me, 'ann', ask('save'));
    expect(sent).toEqual(['card']); // at once
    answers.get('card')!.resolve('as it was');
    expect(await card).toBe('as it was');
    await settled();
    expect(sent).toEqual(['card', 'save']);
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
    await save(me, 'a', note(null, null));
    answers[0]!('with the note that is gone');
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    await save(other, 'a', note(null, null));
    answers[1]!('without it');
    expect(await list).toBe('without it');
    expect(answers).toHaveLength(2);
  });

  it('waits for the requests about notes under way: which of the two answers is newer could not be told', async () => {
    const [me, other] = [member(), member()];
    const answers: ((v: string) => void)[] = [];
    const read = () => new Promise<string>((r) => answers.push(r));
    const settled = () => new Promise((go) => setTimeout(go));
    void request(other, 'a', note('red', null)); // another member's: nothing to wait for
    const first = request(me, 'a', note(null, null));
    const second = request(me, 'b', note('red', null));
    const list = readSettled(me, read);
    await settled();
    expect(answers).toHaveLength(0);
    await first.answer();
    await settled();
    expect(answers).toHaveLength(0);
    await second.answer();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    // One that goes out while the list is read is waited for as well, and the list read again after it.
    const third = request(me, 'a', note('blue', null));
    answers[0]!('from before or after it');
    await settled();
    expect(answers).toHaveLength(1);
    await third.answer();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!('from after it');
    expect(await list).toBe('from after it');
  });

  it('is read after a request that was refused, too', async () => {
    const me = member();
    const refused = inTurn(me, 'a', () => Promise.reject(new Error('refused')));
    const list = readSettled(me, () => Promise.resolve('the list'));
    await expect(refused).rejects.toThrow('refused');
    expect(await list).toBe('the list');
  });

  it('ends with the request that fails', async () => {
    await expect(readSettled(member(), () => Promise.reject(new Error('offline')))).rejects.toThrow('offline');
  });
});

describe('a request that stays without an answer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('holds a list up for five seconds, and the next one not again', async () => {
    const me = member();
    const { sent, ask, answers } = asks();
    void request(me, 'ann', note('red', null));
    const list = readSettled(me, ask('list'));
    await pass(4_999);
    expect(sent).toEqual([]);
    await pass(1);
    expect(sent).toEqual(['list']);
    answers.get('list')!.resolve('page one');
    expect(await list).toBe('page one');
    const more = readSettled(me, ask('more'));
    await pass(0);
    expect(sent).toEqual(['list', 'more']);
    answers.get('more')!.resolve('page two');
    expect(await more).toBe('page two');
  });

  it('has the list read again when it is answered on the way after all', async () => {
    const me = member();
    const { sent, ask, answers } = asks();
    const late = request(me, 'ann', note('red', null));
    const list = readSettled(me, ask('list'));
    await pass(5_000);
    await late.answer();
    answers.get('list')!.resolve('from before or after it');
    await pass(0);
    expect(sent).toEqual(['list', 'list']);
    answers.get('list')!.resolve('from after it');
    expect(await list).toBe('from after it');
  });

  it('does not keep the marks from the seats, and marks its own once it is answered', async () => {
    const me = member();
    const late = request(me, 'ann', note('red', null));
    const load = loadMarks(me);
    await pass(5_000);
    expect(asked).toHaveLength(1);
    asked[0]!.resolve([{ id: 'bob', color: 'blue' }]);
    await load;
    expect([...marksOf(me)]).toEqual([['bob', 'blue']]);
    await late.answer();
    expect([...marksOf(me)]).toEqual([['bob', 'blue'], ['ann', 'red']]);
  });

  it('holds a card of the same player up for five seconds', async () => {
    const me = member();
    const { sent, ask, answers } = asks();
    void inTurn(me, 'ann', ask('save'));
    const card = readInTurn(me, 'ann', ask('card'));
    await pass(4_999);
    expect(sent).toEqual(['save']);
    await pass(1);
    expect(sent).toEqual(['save', 'card']);
    answers.get('card')!.resolve('as it was');
    expect(await card).toBe('as it was');
  });

  it('is not waited for again by a card opened later, nor by a list opened after that card', async () => {
    const me = member();
    const { sent, ask, answers } = asks();
    void inTurn(me, 'ann', ask('save'));
    await pass(20_000);
    const card = readInTurn(me, 'ann', ask('card'));
    await pass(0);
    expect(sent).toEqual(['save', 'card']);
    answers.get('card')!.resolve('as it was');
    expect(await card).toBe('as it was');
    void readSettled(me, ask('list'));
    await pass(0);
    expect(sent).toEqual(['save', 'card', 'list']);
  });

  it('has the card read again when it is answered on the way after all', async () => {
    const me = member();
    const { sent, ask, answers } = asks();
    void inTurn(me, 'ann', ask('save'));
    const card = readInTurn(me, 'ann', ask('card'));
    await pass(5_000);
    answers.get('save')!.resolve('saved');
    await pass(0);
    answers.get('card')!.resolve('from before or after it');
    await pass(0);
    expect(sent).toEqual(['save', 'card', 'card']);
    answers.get('card')!.resolve('from after it');
    expect(await card).toBe('from after it');
  });

  it('is waited for by the next save however long it takes: the two may not change places', async () => {
    const me = member();
    const { sent, ask, answers } = asks();
    void inTurn(me, 'ann', ask('save'));
    const card = readInTurn(me, 'ann', ask('card'));
    void inTurn(me, 'ann', ask('next save'));
    await pass(5_000);
    answers.get('card')!.resolve('as it was');
    await card;
    await pass(60_000);
    expect(sent).toEqual(['save', 'card']);
    answers.get('save')!.resolve('saved');
    await pass(0);
    expect(sent).toEqual(['save', 'card', 'next save']);
  });
});

describe('a save answered late', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  /** A save of ann's note that stays without an answer for five seconds: what is opened now is read without it. */
  async function late() {
    const me = member();
    const { sent, ask, answers } = asks();
    const saved = saveInTurn(me, 'ann', ask('save'), ask('again'));
    saved.catch(() => {});
    await pass(5_000);
    /** Something read by a page, and shown there. */
    const shown = async (read: Promise<string>, name: string) => {
      await pass(0);
      answers.get(name)!.resolve('shown');
      await read;
    };
    return { me, sent, ask, answers, saved, shown };
  }

  it('is all there is to tell while nobody read the note meanwhile', async () => {
    const { me, sent, ask, answers, saved, shown } = await late();
    await shown(readInTurn(me, 'bob', ask('card of bob')), 'card of bob');
    answers.get('save')!.resolve('saved');
    expect(await saved).toEqual({ answer: 'saved', newer: null });
    expect(sent).toEqual(['save', 'card of bob']);
  });

  it.each(['card', 'list'])('has the note read once more when a %s showed it meanwhile: that one may be the newer', async (page) => {
    const { me, sent, ask, answers, saved, shown } = await late();
    await shown(page === 'card' ? readInTurn(me, 'ann', ask(page)) : readSettled(me, ask(page)), page);
    answers.get('save')!.resolve('saved');
    await pass(0);
    expect(sent).toEqual(['save', page, 'again']);
    answers.get('again')!.resolve('as it is');
    expect(await saved).toEqual({ answer: 'saved', newer: 'as it is' });
  });

  it('has it read again when it is shown once more on the way', async () => {
    const { me, sent, ask, answers, saved, shown } = await late();
    await shown(readInTurn(me, 'ann', ask('card')), 'card');
    answers.get('save')!.resolve('saved');
    await pass(0);
    const first = answers.get('again')!;
    await shown(readInTurn(me, 'ann', ask('next card')), 'next card');
    first.resolve('from before the next card');
    await pass(0);
    expect(sent).toEqual(['save', 'card', 'again', 'next card', 'again']);
    answers.get('again')!.resolve('as it is');
    expect(await saved).toEqual({ answer: 'saved', newer: 'as it is' });
  });

  const conflict = () => new ApiError(409, 'note_conflict', 'changed', { note: 'as it was' });
  it('tells of a conflict with the note as it is, not as it was', async () => {
    const { me, sent, ask, answers, saved, shown } = await late();
    await shown(readInTurn(me, 'ann', ask('card')), 'card');
    answers.get('save')!.reject(conflict());
    await pass(0);
    expect(sent).toEqual(['save', 'card', 'again']);
    answers.get('again')!.resolve('as it is');
    await expect(saved).rejects.toMatchObject({ status: 409, code: 'note_conflict', details: { note: 'as it is' } });
  });

  it('that failed is told as it is: a conflict nobody read past, or anything else', async () => {
    const one = await late();
    one.answers.get('save')!.reject(conflict());
    await expect(one.saved).rejects.toMatchObject({ code: 'note_conflict', details: { note: 'as it was' } });
    const two = await late();
    await two.shown(readInTurn(two.me, 'ann', two.ask('card')), 'card');
    two.answers.get('save')!.reject(new ApiError(409, 'note_limit', 'full'));
    await expect(two.saved).rejects.toMatchObject({ code: 'note_limit' });
    expect([one.sent, two.sent]).toEqual([['save'], ['save', 'card']]);
  });

  it('is not told in place of a note that could not be read', async () => {
    const { me, ask, answers, saved, shown } = await late();
    await shown(readInTurn(me, 'ann', ask('card')), 'card');
    answers.get('save')!.resolve('saved');
    await pass(0);
    answers.get('again')!.reject(new Error('offline'));
    await expect(saved).rejects.toThrow('offline');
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
