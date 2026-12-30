import type { LegalOption, TableView } from '@jc/types';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ActionBar } from '../src/game/ActionBar';
import { captionFace, lineFace, wrapPoints } from '../src/game/amountFit';
import { HandEngine } from '@jc/poker-engine';
import { commitAction, potRaise } from '../src/game/actionSafety';
import { amounts, type Amounts } from '../src/lib/amount';
import { I18nProvider } from '../src/lib/i18n';

// The provider reads ?lang= from the address on its first render.
(globalThis as { window?: unknown }).window ??= { location: { search: '' } };
// The settings store has no server snapshot: a player with the defaults.
vi.mock('../src/lib/prefs', async (original) => ({ ...(await original<object>()), usePrefs: () => ({ confirmRisky: true, amountUnit: 'chips' }) }));

/** My turn at a deep table: a raise from 12,500 (or `min`) to everything I have. */
function turn(legal: LegalOption[], streetBet = 0): TableView {
  return {
    table: { bigBlind: 2_500 },
    you: { seatIndex: 0, legal },
    seats: [
      { seatIndex: 0, stack: 1_234_567, streetBet },
      { seatIndex: 1, stack: 900_000, streetBet: 5_000 },
    ],
    hand: { seq: 7, potTotal: 7_500 },
  } as unknown as TableView;
}
const raise: LegalOption[] = [{ type: 'fold' }, { type: 'call', amount: 5_000 }, { type: 'raise', min: 12_500, max: 1_234_567 }];

const markup = (column: boolean, legal = raise, unit?: Amounts, streetBet = 0) =>
  renderToStaticMarkup(h(I18nProvider, null, h(ActionBar, { state: turn(legal, streetBet), onAct: () => true, busy: false, column, amounts: unit })));
/** The text of the element with this test id (its tags dropped). */
const textOf = (html: string, id: string) => {
  const m = new RegExp(`<(\\w+)[^>]*data-testid="${id}"[^>]*>([\\s\\S]*?)</\\1>`).exec(html);
  return m?.[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
};

describe('the action bar', () => {
  it('writes the amount Bet/Raise bets on it in full, in the bar’s own row and in a short screen’s column', () => {
    for (const column of [false, true]) {
      const html = markup(column);
      expect(textOf(html, 'action-commit')).toBe('레이즈 12,500');
      expect(textOf(html, 'action-dock-amount')).toBe('12,500');
      expect(html).not.toMatch(/12\.5K/);
    }
  });

  it('in big blinds, writes the chips Bet/Raise bets after the rounded blinds, in the column too', () => {
    // 12,501 at a 2,500 blind reads 5 BB rounded: the chips say what is sent.
    const odd: LegalOption[] = [{ type: 'fold' }, { type: 'call', amount: 5_000 }, { type: 'raise', min: 12_501, max: 1_234_567 }];
    for (const column of [false, true]) expect(textOf(markup(column, odd, amounts('bb', 2_500)), 'action-commit')).toBe('레이즈 5 BB (12,501)');
  });

  it('sizes each line of Bet/Raise’s amount to the button’s width, never under 9px, wrapping only between thousands or at a space; in the column the blinds and the chips take a line each', () => {
    const odd: LegalOption[] = [{ type: 'fold' }, { type: 'call', amount: 5_000 }, { type: 'raise', min: 12_501, max: 1_234_567 }];
    const lines = (column: boolean) =>
      [...markup(column, odd, amounts('bb', 2_500)).matchAll(/<span class="text-center font-mono[^"]*" style="font-size:([^"]+)">(.*?)<\/span>/g)].map((m) => [m[2], m[1]]);
    expect(lines(true)).toEqual([
      ['5 BB', 'max(9px, min(11px, 40.00cqi))'],
      ['(12,<wbr/>501)', 'max(9px, min(11px, 20.00cqi))'],
    ]);
    expect(lines(false)).toEqual([['5 BB (12,<wbr/>501)', 'max(9px, min(14px, 12.31cqi))']]);
    expect(markup(true)).not.toMatch(/break-all|whitespace-nowrap font-mono/);
    // Sized to 96% of the width, the lines take no letter spacing (the button's would wrap them at a comma); in the
    // column, the button's sides are thinner than the other buttons'.
    for (const column of [false, true]) {
      const html = markup(column, odd, amounts('bb', 2_500));
      const spans = [...html.matchAll(/<span class="text-center font-mono[^"]*"/g)].map((m) => m[0]);
      expect(spans).toHaveLength(column ? 2 : 1);
      for (const cls of spans) expect(cls).toContain(' tracking-normal ');
    }
    const narrow = /<button[^>]*data-testid="action-commit"[^>]*>/.exec(markup(true))?.[0];
    expect(narrow).toMatch(/[\s"]px-0\.5[\s"]/);
    expect(narrow).not.toMatch(/[\s"]px-1[\s"]/);
  });

  // On Linux Chrome rounds a web font's letters to whole pixels (6.6px to 7), so a line set to fill the button would wrap.
  // The browser sets a button's own text back to `auto`, so the button takes it from the box around it.
  it('the lines sized to the button have their letters as wide as they are counted', () => {
    for (const column of [false, true]) {
      const html = markup(column);
      expect(html).toMatch(/<div class="@container [^"]*\[text-rendering:geometricPrecision\][^"]*"><button[^>]*data-testid="action-commit"/);
      expect(/<button[^>]*data-testid="action-commit"[^>]*>/.exec(html)?.[0]).toContain(' [text-rendering:inherit]');
    }
  });

  it('a deep stack’s amount keeps the 9px face at least, the button free to grow rather than cut it', () => {
    expect(lineFace('(400,000,000)', 11)).toBe('max(9px, min(11px, 12.31cqi))');
    expect(wrapPoints('(400,000,000)')).toEqual(['(400,', '000,', '000)']);
    expect(captionFace('3,332.33 BB from stack')).toBe('max(9px, min(11px, calc((100cqi - 6px) / 13.20)))');
    const html = markup(false, [{ type: 'fold' }, { type: 'call', amount: 5_000 }, { type: 'raise', min: 400_000_000, max: 400_000_000 }]);
    expect(textOf(html, 'action-commit')).toBe('레이즈 400,000,000');
    const commit = /<button[^>]*data-testid="action-commit"[^>]*>/.exec(html)?.[0] ?? '';
    expect(commit).toContain('min-h-12');
    expect(commit).not.toMatch(/[\s"]h-12[\s"]/);
  });

  it('under Bet/Raise in the bar’s row, writes what comes from the stack on one line sized to the button, not the chips again', () => {
    // A blind of 2,500 in: a raise to 12,500 takes 10,000 from the stack.
    const html = markup(false, raise, amounts('bb', 2_500), 2_500);
    expect(textOf(html, 'action-commit')).toBe('레이즈 5 BB (12,500)');
    expect(textOf(html, 'action-from-stack')).toBe('스택에서 4 BB');
    expect(html).toContain('style="font-size:max(9px, min(11px, calc((100cqi - 6px) / 7.00)))"');
    expect(html).not.toContain('data-testid="action-chips"');
  });

  it('with a big-blind amount the server would refuse, Bet/Raise says one is wanted and the chips of that amount read under it, not what comes from the stack', () => {
    // The amount starts at the least of the window; one the window does not hold stands for a typed one out of range
    // (typing is the E2E's), so Bet/Raise is disabled.
    const legal: LegalOption[] = [{ type: 'fold' }, { type: 'call', amount: 5_000 }, { type: 'raise', min: 12_500, max: 12_499 }];
    const html = markup(false, legal, amounts('bb', 2_500), 2_500);
    expect(textOf(html, 'action-commit')).toBe('레이즈 금액 설정 필요');
    expect(textOf(html, 'action-chips')).toBe('= 12,500');
    expect(html).not.toContain('data-testid="action-from-stack"');
    expect(html).toContain('style="font-size:max(9px, min(11px, calc((100cqi - 6px) / 4.80)))"');
    // In chips the field already reads in chips: nothing under the button.
    expect(markup(false, legal, undefined, 2_500)).not.toMatch(/data-testid="action-(chips|from-stack)"/);
    // In the column, with no line under Bet/Raise, the chips beside the closed sizing's name.
    const col = markup(true, legal, amounts('bb', 2_500), 2_500);
    expect(textOf(col, 'action-dock-amount')).toBe('금액 설정 필요');
    expect(textOf(col, 'action-chips')).toBe('= 12,500');
  });

  it('lets the line under Bet/Raise wrap between thousands rather than cut it, where it is too long at 9px', () => {
    const legal: LegalOption[] = [{ type: 'fold' }, { type: 'call', amount: 5_000 }, { type: 'raise', min: 12_500, max: 12_499 }];
    const refused = markup(false, legal, amounts('bb', 2_500), 2_500);
    expect(refused).toContain('data-testid="action-chips">= 12,<wbr/>500</span>');
    const deep = markup(false, [{ type: 'fold' }, { type: 'call', amount: 5_000 }, { type: 'raise', min: 8_332_500, max: 8_332_500 }], amounts('bb', 2_500), 2_500);
    expect(deep).toContain('data-testid="action-from-stack">스택에서 3,<wbr/>332 BB</span>');
    for (const html of [refused, deep]) {
      const foot = /<span class="pointer-events-none absolute inset-x-0\.5 bottom-0\.5[^"]*"/.exec(html)?.[0] ?? '';
      expect(foot).toContain('[overflow-wrap:anywhere]');
      expect(foot).not.toMatch(/whitespace-nowrap|overflow-hidden/);
      // One line of it and the gap under it (14px + 2px) kept clear at the button's foot before it is measured.
      expect(/<button[^>]*data-testid="action-commit"[^>]*>/.exec(html)?.[0]).toMatch(/[\s"]pb-4[\s"]/);
    }
  });

  it('where only a call or a fold is left (every opponent all in), shows those two and no sizing', () => {
    for (const column of [false, true]) {
      const html = markup(column, [{ type: 'fold' }, { type: 'call', amount: 5_000 }]);
      const buttons = [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => [...m[1]!.matchAll(/(?:^|>)([^<]+)/g)].map((t) => t[1]).join('').trim());
      expect(buttons).toEqual([expect.stringMatching(/^폴드/), expect.stringMatching(/^콜.*5,000/)]);
    }
  });

  it('gives the sizing toggle a tip saying it sets the amount, and its key, in place of a bare title', () => {
    const html = markup(false);
    const toggle = /<button[^>]*data-testid="action-dock-toggle"[^>]*>/.exec(html)?.[0] ?? '';
    expect(toggle).toContain('aria-expanded="false"');
    expect(toggle).toContain('aria-label="베팅 금액 설정 펼치기"');
    expect(toggle).not.toContain('title=');
    const tipId = /aria-describedby="([^"]+)"/.exec(toggle)?.[1];
    expect(tipId).toBeTruthy();
    const tip = new RegExp(`<span[^>]*id="${tipId}"[^>]*>`).exec(html)?.[0] ?? '';
    expect(tip).toContain('role="tooltip"');
    expect(textOf(html, 'action-dock-tip')).toBe('베팅 금액 조절R');
  });
});

describe('the minimum raise (the last full raise on top of the highest bet), from the engine to the bar', () => {
  /** Blinds 50/100, three seats: the first to act opens to 250 (2.5 BB); what the next player may do. */
  async function afterOpen() {
    const hand = HandEngine.start({
      handId: 'min-raise-ui',
      rules: { maxSeats: 6, smallBlind: 50, bigBlind: 100, turnMs: 20_000 },
      seats: [0, 1, 2].map((i) => ({ playerId: `p${i}`, seatIndex: i, stack: 10_000, displayName: `P${i}` })),
      buttonSeat: 0,
      now: 1_000,
    });
    const first = hand.actorId()!;
    expect(hand.legalOptions(first).find((o) => o.type === 'raise')).toMatchObject({ min: 200 });
    expect((await hand.act(first, { type: 'raise', amount: 250 }, 'open', 2_000)).ok).toBe(true);
    const legal = hand.legalOptions(hand.actorId()!);
    const state = { table: { bigBlind: 100 }, you: { seatIndex: 1, legal }, seats: [{ seatIndex: 1, stack: 9_950, streetBet: 50 }, { seatIndex: 0, stack: 9_750, streetBet: 250 }], hand: { seq: 3, potTotal: 400 } } as unknown as TableView;
    return { legal, state };
  }
  const html = (state: TableView, unit?: Amounts) => renderToStaticMarkup(h(I18nProvider, null, h(ActionBar, { state, onAct: () => true, busy: false, column: false, amounts: unit })));

  it('after an open to 2.5 BB (a raise of 1.5 BB) the bar starts at 4 BB (400), in chips and in big blinds', async () => {
    const { legal, state } = await afterOpen();
    expect(legal.find((o) => o.type === 'raise')).toMatchObject({ min: 400 });
    expect(textOf(html(state), 'action-commit')).toBe('레이즈 400');
    expect(textOf(html(state, amounts('bb', 100)), 'action-commit')).toBe('레이즈 4 BB (400)');
  });

  it('sizes the pot buttons by what it costs to call, a big blind posted all in for less included', () => {
    // Blinds 50/100, the big blind all in for 30: calling costs 100, and the pot raise is to 100 + (80 + 100).
    const legal: LegalOption[] = [{ type: 'fold' }, { type: 'call', amount: 100 }, { type: 'raise', min: 200, max: 10_000 }, { type: 'allin', amount: 10_000 }];
    expect(potRaise(legal, 0, 80, 1)).toBe(280);
    expect(potRaise(legal, 0, 80, 0.5)).toBe(190);
    // A bet of 100 into 200, 50 of it called already; an unopened pot; and the big blind's own option.
    expect(potRaise([{ type: 'fold' }, { type: 'call', amount: 50 }], 50, 350, 1)).toBe(500);
    expect(potRaise([{ type: 'check' }, { type: 'bet', min: 100, max: 5_000 }], 0, 300, 0.5)).toBe(150);
    expect(potRaise([{ type: 'check' }, { type: 'raise', min: 200, max: 5_000 }], 100, 300, 1)).toBe(400);
  });

  it('3.5 BB is not sent (the server would refuse it), 4 BB is', async () => {
    const { legal } = await afterOpen();
    for (const to of [251, 300, 350, 399]) expect(commitAction(legal, to)).toBeNull();
    expect(commitAction(legal, 400)).toEqual({ type: 'raise', amount: 400 });
    expect(commitAction(legal, 1_000)).toEqual({ type: 'raise', amount: 1_000 });
  });
});
