import { PLAYER_NOTES_MAX } from '@jc/types';
import { beforeAll, describe, expect, it } from 'vitest';
import { deletePlayerNote, listPlayerNotes, playerMarks, readPlayerNote, savePlayerNote } from './playerNotes';
import { d1Of, loadSqlite, migratedDb, type SqliteDb } from './test-sqlite';

beforeAll(loadSqlite);

const NOW = Date.parse('2026-12-29T03:00:00Z');
const EMPTY = { color: null, memo: null, rev: 0, updatedAt: null };

/** Two members who write notes (me, other), players to write about, a table bot, a suspended and a withdrawn member. */
function world() {
  const db = migratedDb();
  for (const u of ['me', 'other', 'ann', 'bob', 'cat']) db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES (?1, ?1 || '@test.dev', ?1, 'x')`).run(u);
  db.exec(`INSERT INTO users (id, email, nickname, password_hash, is_bot) VALUES ('bot', 'bot@test.dev', 'bot', 'x', 1);
    INSERT INTO users (id, email, nickname, password_hash, status) VALUES ('sus', 'sus@test.dev', 'sus', 'x', 'suspended'), ('gone', 'gone@test.dev', 'gone', 'x', 'deleted');`);
  return { db, d1: d1Of(db) };
}
const rows = (db: SqliteDb) => db.prepare('SELECT user_id, subject_id, color, memo FROM player_notes ORDER BY user_id, subject_id').all().map((r) => ({ ...r }));

describe('a note about a player', () => {
  it('is empty before anything was written', async () => {
    const { d1 } = world();
    expect(await readPlayerNote(d1, 'me', 'ann')).toEqual(EMPTY);
  });

  it('keeps a colour and a memo, each changed without the other', async () => {
    const { d1 } = world();
    expect(await savePlayerNote(d1, 'me', 'ann', { color: 'red' }, NOW)).toEqual({ ok: true, note: { color: 'red', memo: null, rev: 0, updatedAt: NOW } });
    const memo = await savePlayerNote(d1, 'me', 'ann', { memo: '  3벳에 자주 접음 ', rev: 0 }, NOW + 1);
    expect(memo).toMatchObject({ ok: true, note: { color: 'red', memo: '3벳에 자주 접음', updatedAt: NOW + 1 } });
    if (!memo.ok) return;
    expect(memo.note.rev).toBeGreaterThan(0);
    expect(await savePlayerNote(d1, 'me', 'ann', { color: 'blue' }, NOW + 2)).toEqual({ ok: true, note: { ...memo.note, color: 'blue', updatedAt: NOW + 2 } });
    expect(await readPlayerNote(d1, 'me', 'ann')).toEqual({ ...memo.note, color: 'blue', updatedAt: NOW + 2 });
  });

  it('refuses a memo written over an older one and answers with the saved note, colour included', async () => {
    const { d1 } = world();
    const first = await savePlayerNote(d1, 'me', 'ann', { memo: 'a', rev: 0 }, NOW);
    if (!first.ok) throw new Error('not saved');
    const second = await savePlayerNote(d1, 'me', 'ann', { memo: 'b', rev: first.note.rev }, NOW + 1);
    if (!second.ok) throw new Error('not saved');
    for (const rev of [0, first.note.rev]) {
      expect(await savePlayerNote(d1, 'me', 'ann', { memo: 'c', color: 'green', rev }, NOW + 2)).toEqual({ ok: false, code: 'note_conflict', note: second.note });
    }
    expect(await readPlayerNote(d1, 'me', 'ann')).toEqual(second.note);
  });

  it('gives every memo another revision, within one millisecond and with a clock that went back', async () => {
    const { d1 } = world();
    const revs: number[] = [];
    let rev = 0;
    for (const at of [NOW, NOW, NOW - 60_000]) {
      const r = await savePlayerNote(d1, 'me', 'ann', { memo: `m${revs.length}`, rev }, at);
      if (!r.ok) throw new Error(r.code);
      revs.push((rev = r.note.rev));
    }
    expect(new Set(revs).size).toBe(3);
  });

  it('is deleted, row and all, once both are empty, and an editor still open on it writes over nothing newer', async () => {
    const { db, d1 } = world();
    const old = await savePlayerNote(d1, 'me', 'ann', { color: 'red', memo: 'old', rev: 0 }, NOW);
    if (!old.ok) throw new Error('not saved');
    expect(await savePlayerNote(d1, 'me', 'ann', { color: null }, NOW + 1)).toMatchObject({ ok: true, note: { color: null, memo: 'old' } });
    expect(await savePlayerNote(d1, 'me', 'ann', { memo: '   ', rev: old.note.rev }, NOW + 2)).toEqual({ ok: true, note: EMPTY });
    expect(rows(db)).toEqual([]);
    // The other tab, still on the deleted memo: told that it is gone, before and after a new one was written.
    expect(await savePlayerNote(d1, 'me', 'ann', { memo: 'late', rev: old.note.rev }, NOW + 3)).toEqual({ ok: false, code: 'note_conflict', note: EMPTY });
    const again = await savePlayerNote(d1, 'me', 'ann', { memo: 'new', rev: 0 }, NOW + 4);
    if (!again.ok) throw new Error('not saved');
    expect(again.note.rev).not.toBe(old.note.rev);
    expect(await savePlayerNote(d1, 'me', 'ann', { memo: 'late', rev: old.note.rev }, NOW + 5)).toEqual({ ok: false, code: 'note_conflict', note: again.note });
  });

  it('never gives a deleted memo’s revision again, also when all of it happens within one millisecond', async () => {
    const { d1 } = world();
    const seen = new Set<number>();
    for (const gone of ['cleared', 'deleted', 'cleared', 'deleted']) {
      const old = await savePlayerNote(d1, 'me', 'ann', { memo: 'old', rev: 0 }, NOW);
      if (!old.ok) throw new Error(old.code);
      expect(Number.isSafeInteger(old.note.rev) && old.note.rev > 0).toBe(true);
      expect(seen).not.toContain(old.note.rev);
      seen.add(old.note.rev);
      if (gone === 'cleared') await savePlayerNote(d1, 'me', 'ann', { memo: '', rev: old.note.rev }, NOW);
      else await deletePlayerNote(d1, 'me', 'ann');
      const again = await savePlayerNote(d1, 'me', 'ann', { memo: 'new', rev: 0 }, NOW);
      if (!again.ok) throw new Error(again.code);
      // The editor still open on the first memo does not write over the second one.
      expect(await savePlayerNote(d1, 'me', 'ann', { memo: 'late', rev: old.note.rev }, NOW)).toEqual({ ok: false, code: 'note_conflict', note: again.note });
      seen.add(again.note.rev);
      await deletePlayerNote(d1, 'me', 'ann');
    }
  });

  it('takes clearing a note that is not there as done', async () => {
    const { db, d1 } = world();
    expect(await savePlayerNote(d1, 'me', 'ann', { color: null }, NOW)).toEqual({ ok: true, note: EMPTY });
    expect(await savePlayerNote(d1, 'me', 'ann', { memo: '', rev: 0 }, NOW)).toEqual({ ok: true, note: EMPTY });
    expect(await savePlayerNote(d1, 'me', 'ann', { memo: '', rev: NOW - 5 }, NOW)).toEqual({ ok: true, note: EMPTY });
    expect(rows(db)).toEqual([]);
  });

  it('is about another member: not about me, a table bot, a withdrawn member or nobody; a suspended one is fine', async () => {
    const { db, d1 } = world();
    for (const id of ['me', 'bot', 'gone', 'nobody', '']) {
      expect(await savePlayerNote(d1, 'me', id, { color: 'red', memo: 'x', rev: 0 }, NOW), id).toEqual({ ok: false, code: 'player_not_found' });
    }
    expect(rows(db)).toEqual([]);
    expect(await savePlayerNote(d1, 'me', 'sus', { color: 'red' }, NOW)).toMatchObject({ ok: true });
  });

  it('is not written by a member who has withdrawn meanwhile', async () => {
    const { db, d1 } = world();
    expect(await savePlayerNote(d1, 'gone', 'ann', { memo: 'x', rev: 0 }, NOW)).toMatchObject({ ok: false });
    expect(rows(db)).toEqual([]);
  });

  it('belongs to its writer: nobody else reads, changes, lists or deletes it', async () => {
    const { db, d1 } = world();
    await savePlayerNote(d1, 'me', 'ann', { color: 'red', memo: 'mine', rev: 0 }, NOW);
    for (const who of ['other', 'ann']) {
      expect(await readPlayerNote(d1, who, 'ann')).toEqual(EMPTY);
      expect(await playerMarks(d1, who)).toEqual([]);
      expect((await listPlayerNotes(d1, who, { limit: 20 })).rows).toEqual([]);
      await deletePlayerNote(d1, who, 'ann');
    }
    await savePlayerNote(d1, 'other', 'ann', { color: 'blue', memo: 'theirs', rev: 0 }, NOW);
    expect(rows(db)).toEqual([
      { user_id: 'me', subject_id: 'ann', color: 'red', memo: 'mine' },
      { user_id: 'other', subject_id: 'ann', color: 'blue', memo: 'theirs' },
    ]);
    await deletePlayerNote(d1, 'me', 'ann');
    expect(rows(db)).toEqual([{ user_id: 'other', subject_id: 'ann', color: 'blue', memo: 'theirs' }]);
  });

  it('stops at the most a member may keep; the ones there still change, and one deleted makes room', async () => {
    const { db, d1 } = world();
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${PLAYER_NOTES_MAX})
      INSERT INTO player_notes (user_id, subject_id, color, rev, created_at, updated_at) SELECT 'me', 'p' || i, 'red', 0, i, i FROM n`);
    db.exec(`UPDATE player_notes SET subject_id = 'bob' WHERE subject_id = 'p1'`);
    expect(await savePlayerNote(d1, 'me', 'ann', { color: 'red' }, NOW)).toEqual({ ok: false, code: 'note_limit' });
    expect(await savePlayerNote(d1, 'me', 'ann', { color: null }, NOW)).toEqual({ ok: true, note: EMPTY });
    expect(await savePlayerNote(d1, 'me', 'nobody', { color: 'red' }, NOW)).toEqual({ ok: false, code: 'player_not_found' });
    expect(await savePlayerNote(d1, 'me', 'bob', { memo: 'still', rev: 0 }, NOW)).toMatchObject({ ok: true, note: { color: 'red', memo: 'still' } });
    expect(await savePlayerNote(d1, 'other', 'ann', { color: 'red' }, NOW)).toMatchObject({ ok: true });
    await deletePlayerNote(d1, 'me', 'bob');
    expect(await savePlayerNote(d1, 'me', 'ann', { color: 'red' }, NOW)).toMatchObject({ ok: true });
  });
});

describe('the notes of a member', () => {
  const some = async () => {
    const w = world();
    w.db.exec(`UPDATE users SET nickname = '강남스타' WHERE id = 'bob'`);
    await savePlayerNote(w.d1, 'me', 'ann', { color: 'red', memo: '리버에서 100% 블러프', rev: 0 }, NOW);
    await savePlayerNote(w.d1, 'me', 'bob', { memo: 'Tight, folds_to 3bets', rev: 0 }, NOW + 1);
    await savePlayerNote(w.d1, 'me', 'cat', { color: 'green' }, NOW + 2);
    await savePlayerNote(w.d1, 'other', 'cat', { color: 'red', memo: 'Tight', rev: 0 }, NOW + 3);
    return w;
  };
  const ids = async (d1: D1Database, q: Partial<Parameters<typeof listPlayerNotes>[2]>) => (await listPlayerNotes(d1, 'me', { limit: 20, ...q })).rows.map((r) => r.id);

  it('marks: who has one, with its colour, and no text', async () => {
    const { d1 } = await some();
    expect((await playerMarks(d1, 'me')).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'ann', color: 'red' },
      { id: 'bob', color: null },
      { id: 'cat', color: 'green' },
    ]);
  });

  it('are listed newest change first with the name the player has now', async () => {
    const { db, d1 } = await some();
    db.exec(`UPDATE users SET nickname = 'renamed' WHERE id = 'cat'`);
    const { rows: list, more } = await listPlayerNotes(d1, 'me', { limit: 20 });
    expect(more).toBe(false);
    expect(list.map((r) => [r.id, r.nickname])).toEqual([['cat', 'renamed'], ['bob', '강남스타'], ['ann', 'ann']]);
    expect(list[2]!.note).toMatchObject({ color: 'red', memo: '리버에서 100% 블러프', updatedAt: NOW });
  });

  it('are found by a part of the name or the memo, as typed, and by colour', async () => {
    const { d1 } = await some();
    expect(await ids(d1, { q: '남스' })).toEqual(['bob']);
    expect(await ids(d1, { q: 'tight' })).toEqual(['bob']);
    expect(await ids(d1, { q: '리버에서 100% 블' })).toEqual(['ann']);
    expect(await ids(d1, { q: '%' })).toEqual(['ann']);
    expect(await ids(d1, { q: '_' })).toEqual(['bob']);
    expect(await ids(d1, { color: 'green' })).toEqual(['cat']);
    expect(await ids(d1, { color: 'red', q: 'tight' })).toEqual([]);
    // A long Korean text: a LIKE pattern of it would be refused by D1.
    expect(await ids(d1, { q: '가'.repeat(40) })).toEqual([]);
  });

  it('are read page by page, none twice or left out where several changed at one time', async () => {
    const { db, d1 } = world();
    for (let i = 0; i < 7; i++) {
      db.prepare(`INSERT INTO users (id, email, nickname, password_hash) VALUES (?1, ?1 || '@test.dev', ?1, 'x')`).run(`p${i}`);
      await savePlayerNote(d1, 'me', `p${i}`, { color: 'red' }, NOW + (i < 5 ? 0 : 1));
    }
    const seen: string[] = [];
    let at: { before: number; beforeId: string } | undefined;
    for (let page = 0; page < 4; page++) {
      const r = await listPlayerNotes(d1, 'me', { limit: 3, ...at });
      seen.push(...r.rows.map((x) => x.id));
      const last = r.rows.at(-1)!;
      at = { before: last.note.updatedAt!, beforeId: last.id };
      if (!r.more) break;
    }
    expect(seen).toEqual(['p6', 'p5', 'p4', 'p3', 'p2', 'p1', 'p0']);
  });
});
