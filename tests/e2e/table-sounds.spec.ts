import { expect, type Page } from '@playwright/test';
import { checkOrCall, setRange, signUp, sitWith, standUp, test } from './helpers';
import { fold, openRoom, shove, sitRebuy } from './showdown-helpers';
import { type Cue, type Heard, heard, hearSounds, recordCues, tally } from './sound-helpers';

/**
 * The table's action sounds in a real browser, against what the room told the page was done (its action cues): every
 * check its two knocks on the felt and then its word, every all-in its ALL-IN and its chips, each once, none cut short,
 * none heard again after a reload. What is checked is what the page starts on its AudioContext (sound-helpers): that a
 * person hears it is not something a test can tell.
 */

const ACTIONS = ['fold', 'check', 'call', 'bet', 'raise', 'allin'] as const;
/** What the table plays for itself, not for an action: never a sound a reloaded page owes for a hand it did not see. */
const SCENE = ['action_allin', 'chip_allin', 'showdown', 'win', 'win_awesome', 'knock', 'action_check', 'action_call', 'action_bet', 'action_raise'];

/** Every action cue heard once, by its own sound, in time with what goes with it. */
function expectHeard(label: string, h: Heard[], cues: Cue[]) {
  const ids = tally(h.map((x) => x.id));
  const cued = tally(cues.map((c) => c.type));
  console.log(`${label}: cued ${JSON.stringify(cued)} heard ${JSON.stringify(ids)}`);
  for (const type of ACTIONS) expect(ids[`action_${type}`] ?? 0, `${label}: action_${type} once per ${type}`).toBe(cued[type] ?? 0);
  // A check: two knocks 0.11 s apart, its word ~0.1 s after the first (staging CHECK_VOICE_AFTER).
  const knocks = h.filter((x) => x.id === 'knock');
  const words = h.filter((x) => x.id === 'action_check');
  expect(knocks.length, `${label}: two knocks per check`).toBe(2 * (cued.check ?? 0));
  words.forEach((w, i) => {
    const [k1, k2] = [knocks[2 * i]!, knocks[2 * i + 1]!];
    expect(k2.at - k1.at, `${label}: check ${i + 1}'s knocks apart`).toBeCloseTo(0.11, 1);
    expect(w.at - k1.at, `${label}: check ${i + 1}'s word after its knocks`).toBeGreaterThanOrEqual(0.05);
    expect(w.at - k1.at, `${label}: check ${i + 1}'s word with its knocks`).toBeLessThan(0.45);
  });
  // An all-in: its own chips after it (never a call's or a bet's), and nothing cuts the word short.
  const allins = h.filter((x) => x.id === 'action_allin');
  const chips = h.filter((x) => x.id === 'chip_allin');
  for (const [i, a] of allins.entries()) {
    expect(chips.some((c) => c.at - a.at > 0.1 && c.at - a.at < 0.6), `${label}: all-in ${i + 1}'s chips`).toBe(true);
  }
  const cut = h.filter((x) => x.cut !== undefined && (x.id.startsWith('action_') || x.id === 'knock' || x.id === 'chip_allin'));
  expect(cut, `${label}: no action's sound cut short`).toEqual([]);
}

async function effectsVolume(p: Page, v: number) {
  await p.getByRole('button', { name: /^(설정|Settings)$/ }).click();
  await setRange(p.getByRole('dialog').getByLabel(/^(효과음 볼륨|Effects volume)$/), v);
  await p.keyboard.press('Escape');
  await expect(p.getByRole('dialog')).toHaveCount(0);
}

test('체크: 매 체크(연속 체크 포함)마다 노크 두 번 뒤 체크 음성이 한 번씩, 콜은 콜 음성 한 번, 효과음 볼륨 0이면 아무것도 시작하지 않는다', async ({ browser }) => {
  test.setTimeout(300_000);
  const a = await signUp(browser);
  const b = await signUp(browser);
  for (const p of [a.page, b.page]) await p.addInitScript(hearSounds);
  const ra = recordCues(a.page);
  const rb = recordCues(b.page);
  const id = await openRoom(a.page);
  await sitWith(a.page, id, 500);
  await sitWith(b.page, id, 500);

  // A hand checked down: the small blind's call, then the big blind's check and two checks on each street after.
  await expect(async () => {
    if (!ra.settled.length) (await checkOrCall(a.page)) || (await checkOrCall(b.page));
    expect(ra.settled.length).toBeGreaterThanOrEqual(1);
  }).toPass({ timeout: 150_000 });
  await a.page.waitForTimeout(3000);
  const hand1 = ra.cues.filter((c) => c.hand === ra.settled[0]);
  expect(hand1.filter((c) => c.type === 'check').length, 'the big blind checks, then each street two checks').toBe(7);
  expect(hand1.filter((c) => c.type === 'call').length).toBe(1);
  expectHeard('A, checked down', await heard(a.page), ra.cues);
  expectHeard('B, checked down', await heard(b.page), rb.cues);

  // The effects at 0 on one page: it starts no table sound at all; the other page hears the next hand as before.
  await effectsVolume(a.page, 0);
  const before = (await heard(a.page)).length;
  const fromB = rb.cues.length;
  await expect(async () => {
    if (ra.settled.length < 2) (await checkOrCall(a.page)) || (await checkOrCall(b.page));
    expect(ra.settled.length).toBeGreaterThanOrEqual(2);
  }).toPass({ timeout: 150_000 });
  await a.page.waitForTimeout(3000);
  expect((await heard(a.page)).slice(before), 'A, effects at 0').toEqual([]);
  expect(rb.cues.length).toBeGreaterThan(fromB);
  expectHeard('B, both hands', await heard(b.page), rb.cues);

  await standUp(a.page);
  await standUp(b.page);
});

test('올인: 플롭 벳 올인·콜 올인·프리플롭 레이즈 올인마다 ALL-IN 음성과 올인 칩이 한 번씩, 런아웃·쇼다운에 끊기지 않고, 새로고침 뒤 다시 나지 않는다', async ({ browser }) => {
  test.setTimeout(360_000);
  const a = await signUp(browser);
  const b = await signUp(browser);
  for (const p of [a.page, b.page]) await p.addInitScript(hearSounds);
  const ra = recordCues(a.page);
  const rb = recordCues(b.page);
  const id = await openRoom(a.page);
  await sitRebuy(a.page, id, 500);
  await sitRebuy(b.page, id, 500);

  // Hand 1: called and checked to the flop, then all in there: the first to act bets it all, the other calls it all.
  await expect(async () => {
    if (!ra.settled.length) {
      if (ra.stage === 'preflop') (await checkOrCall(a.page)) || (await checkOrCall(b.page));
      else (await shove(a.page)) || (await shove(b.page));
    }
    expect(ra.settled.length).toBeGreaterThanOrEqual(1);
  }).toPass({ timeout: 150_000 });
  const hand1 = ra.cues.filter((c) => c.hand === ra.settled[0]);
  console.log('hand 1 cues:', JSON.stringify(hand1));
  expect(hand1.filter((c) => c.type === 'allin').length, 'a bet all in and a call all in, equal stacks').toBe(2);
  expect(hand1.filter((c) => c.type === 'bet' || c.type === 'raise').length, 'the bet all in is cued as the all-in').toBe(0);

  // B reloads while the hand's run-out and result may still be playing: nothing of it is heard again.
  await b.page.reload();
  await expect(b.page.locator('[data-testid=table] [data-testid^="seat-"][data-state]')).toHaveCount(2);
  const afterReload = rb.cues.length;
  await b.page.waitForTimeout(4000);
  const replayed = (await heard(b.page)).filter((x) => SCENE.includes(x.id));
  const owed = rb.cues.slice(afterReload);
  console.log('B after reload: heard', JSON.stringify(tally((await heard(b.page)).map((x) => x.id))), 'new cues', JSON.stringify(owed));
  // (Only what a hand begun since the reload asked for: none, unless one was dealt and acted on in these seconds.)
  expect(replayed.filter((x) => x.id === 'action_allin' || x.id === 'chip_allin' || x.id === 'showdown' || x.id.startsWith('win'))).toEqual([]);
  await a.page.waitForTimeout(2000);
  expectHeard('A, hand 1', await heard(a.page), ra.cues);

  // Hand 2 (the one busted bought in again): all in before the flop, a raise over the big blind, and its answer.
  await expect(async () => {
    if (ra.settled.length < 2) (await shove(a.page)) || (await shove(b.page));
    expect(ra.settled.length).toBeGreaterThanOrEqual(2);
  }).toPass({ timeout: 150_000 });
  await a.page.waitForTimeout(6000);
  const hand2 = ra.cues.filter((c) => c.hand === ra.settled[1]);
  console.log('hand 2 cues:', JSON.stringify(hand2));
  expect(hand2.filter((c) => c.type === 'allin').length, 'the raise all in at least').toBeGreaterThanOrEqual(1);
  expectHeard('A, both hands', await heard(a.page), ra.cues);
  expectHeard('B, since its reload', await heard(b.page), rb.cues.slice(afterReload));
  await a.page.screenshot({ path: 'test-results/table-sounds-allin.png' });

  for (const p of [a.page, b.page]) await standUp(p);
});

test('봇: 봇의 체크·콜·벳·레이즈·올인·폴드도 각각 한 번씩, 체크에는 노크가 함께 난다', async ({ browser }) => {
  test.setTimeout(300_000);
  const { page } = await signUp(browser);
  await page.addInitScript(hearSounds);
  const r = recordCues(page);
  await sitWith(page, 'e2e-sound-bot', 1000);
  await expect(page.locator('[data-testid=table] [data-testid^="seat-"][data-state]')).toHaveCount(2, { timeout: 90_000 });
  await expect(async () => {
    if (r.settled.length < 3) (await checkOrCall(page)) || (await fold(page));
    expect(r.settled.length).toBeGreaterThanOrEqual(3);
  }).toPass({ timeout: 240_000 });
  await page.waitForTimeout(4000);
  const bot = r.cues.filter((c) => c.seat !== r.mySeat);
  console.log('bot cues:', JSON.stringify(tally(bot.map((c) => c.type))));
  expect(bot.length, "the bot's moves").toBeGreaterThan(0);
  expectHeard('with a bot', await heard(page), r.cues);
  await standUp(page);
});
