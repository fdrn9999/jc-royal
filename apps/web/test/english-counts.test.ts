import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The translator fills numbers in and knows no plural forms. So an English text whose number can be 1 has to read
 * right with any number ("Tries left: 1"). Excused: a number that is never 1, or that counts nothing.
 */
const EXCUSED: Record<string, string> = {
  'Challenges.tsx points': 'an abbreviation: the points a challenge gives',
  'Inbox.tsx ago.days': 'one day ago is "yesterday"',
  'Inbox.tsx k.dmN': 'one message has a text of its own',
  'PlayStats.tsx small': 'a fixed sample size',
  'PlayStats.tsx smallBb100': 'a fixed sample size',
  'PlayStats.tsx posBb100Note': 'a fixed sample size',
  'SeatHud.tsx small': 'a fixed sample size',
  'playSessions.ts hands': 'one hand has a text of its own',
  'playSessions.ts sampled': 'shown only for a long session, drawn with many points',
  'Referral.tsx termsHands': 'the number of hands the site asks for',
  'ReferralField.tsx rewardHands': 'the number of hands the site asks for',
  'tournament-text.ts levelCountN': 'a tournament has many blind levels',
  'tournament-text.ts start.operator': 'a tournament needs two players',
  'tournament-text.ts start.host': 'a tournament needs two players',
  'i18n-en.ts invite.waitingHere': 'a place in a line, not a count',
  'i18n-en.ts me.trendDays': 'one of the offered periods',
  'i18n-en.ts room.seatsN': 'two, six or nine',
  'i18n-en.ts room.rules': 'a fixed limit',
  'i18n-en.ts presence.last.days': 'one day ago is "yesterday"',
};

const src = fileURLToPath(new URL('../src', import.meta.url));
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f));

/** Every text of a dictionary that has a counted plural: "{n} hands", "{n} more hands". */
const counted = files.flatMap((f) =>
  readFileSync(join(src, f), 'utf8')
    .split('\n')
    .flatMap((line) => {
      const m = /^\s*(?:'([^']+)'|(\w+)): (['"])(.*)\3,\s*$/.exec(line);
      return m && /\{n\}(?: [a-z]+){0,2} [a-z]+s\b/.test(m[4]!) ? [{ key: `${relative('.', f).split(sep).pop()} ${m[1] ?? m[2]}`, text: m[4]! }] : [];
    }),
);

describe('English texts with a number', () => {
  it('are found by this test', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(counted.map((c) => c.key)).toContain('Inbox.tsx k.dmN');
  });

  it('read right when the number is 1', () => {
    expect(counted.filter((c) => !(c.key in EXCUSED)).map((c) => `${c.key}: ${c.text}`)).toEqual([]);
  });

  it('are excused only while they exist', () => {
    const found = new Set(counted.map((c) => c.key));
    expect(Object.keys(EXCUSED).filter((k) => !found.has(k))).toEqual([]);
  });
});
