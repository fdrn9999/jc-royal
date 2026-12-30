import { describe, expect, it } from 'vitest';
import { addBubble, bubblePlace, bubbleText, CHAT_BUBBLE_CHARS, CHAT_BUBBLE_MS, dropBubble, seatBubbles, type ChatBubble } from '../src/game/chatBubbles';

/** Table chat as speech bubbles: one per player, once per line, by the writer's seat, and never for a hidden player. */
const line = (id: string, userId: string, text: string) => ({ id, userId, text });
const NONE: ReadonlySet<string> = new Set();
const SEATS = [
  { seatIndex: 0, userId: 'a' },
  { seatIndex: 1, userId: null },
  { seatIndex: 2, userId: 'b' },
];

describe('chat bubbles', () => {
  it('stays four seconds', () => {
    expect(CHAT_BUBBLE_MS).toBe(4_000);
  });

  it('is one line of text, cut with an ellipsis', () => {
    expect(bubbleText('  hello \n\n there  ')).toBe('hello there');
    const long = bubbleText('가'.repeat(200));
    expect(Array.from(long)).toHaveLength(CHAT_BUBBLE_CHARS);
    expect(long.endsWith('…')).toBe(true);
    // An emoji is one character, never cut in half.
    expect(bubbleText('😀'.repeat(200)).endsWith('😀…')).toBe(true);
    // Markup is only ever text.
    expect(bubbleText('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
  });

  it('a new line takes the place of the same player’s earlier one', () => {
    let q: ChatBubble[] = [];
    q = addBubble(q, line('1', 'a', 'one'), NONE);
    q = addBubble(q, line('2', 'b', 'two'), NONE);
    q = addBubble(q, line('3', 'a', 'three'), NONE);
    expect(q.map((x) => x.id)).toEqual(['2', '3']);
  });

  it('a line delivered twice, or already shown, shows once; an empty one never', () => {
    const q = addBubble([], line('1', 'a', 'one'), NONE);
    expect(addBubble(q, line('1', 'a', 'one'), NONE)).toBe(q);
    expect(addBubble([], line('1', 'a', 'one'), new Set(['1']))).toEqual([]);
    expect(addBubble(q, line('2', 'b', '   '), NONE)).toBe(q);
  });

  it('drops by id, and only its own', () => {
    const q = addBubble(addBubble([], line('1', 'a', 'one'), NONE), line('2', 'a', 'two'), NONE);
    // The first line's timer finds its bubble already replaced: the newer one stays.
    expect(dropBubble(q, '1')).toBe(q);
    expect(dropBubble(q, '2')).toEqual([]);
  });

  it('is drawn by the writer’s seat: not with the setting off, not for a hidden player, not for a spectator', () => {
    const q = [
      { id: '1', userId: 'a', text: 'one' },
      { id: '2', userId: 'b', text: 'two' },
      { id: '3', userId: 'watcher', text: 'three' },
    ];
    expect([...seatBubbles(q, true, NONE, SEATS).keys()]).toEqual([0, 2]);
    expect(seatBubbles(q, false, NONE, SEATS).size).toBe(0);
    expect([...seatBubbles(q, true, new Set(['a']), SEATS).keys()]).toEqual([2]);
    // The writer stood up: the bubble goes with them.
    expect([...seatBubbles(q, true, NONE, [{ seatIndex: 2, userId: 'b' }]).keys()]).toEqual([2]);
  });
});

describe('where a bubble lies', () => {
  const TABLE = { w: 390, h: 560 };
  const at = (x: number, y = 300, text = 1, table = TABLE) => bubblePlace({ x, y }, table, text);

  it('over the seat, under one along the top', () => {
    expect(at(195, 300).at).toBe('over-mid');
    expect(at(195, 60).at).toBe('under-mid');
  });

  it("from the seat's start or end at a side of the table, never past the table's own", () => {
    expect(at(60)).toEqual({ at: 'over-start', from: 'max(50% - 60px, min(0px, 50% + 330px - 9.5rem))' });
    expect(at(330)).toEqual({ at: 'over-end', from: 'max(50% - 60px, min(0px, 50% + 330px - 9.5rem))' });
  });

  it('by its middle only where its longest line fits on both sides, at the size its text is drawn', () => {
    expect(at(110).at).toBe('over-mid');
    expect(at(110, 300, 1.5).at).toBe('over-start');
    expect(at(280, 300, 1.5).at).toBe('over-end');
    expect(at(195, 300, 2).at).toBe('over-mid');
    expect(at(100, 300, 1.5, { w: 320, h: 480 }).at).toBe('over-start');
  });
});
