# JC-ROYAL 3.0 redesign report

What changed in the 3.0 client redesign, why, what was kept on purpose, and how it was checked. The reasoning is in
`ROYAL3_ART_DIRECTION.md`, the tokens in `ROYAL3_DESIGN_SYSTEM.md`, the measurements in `ROYAL3_PERFORMANCE_REPORT.md`.

Branch `feat/royal-3-client-redesign`, from `main` at `a0b8665` (after JC-ROYAL 2.0, PR #74).

## Scope

In scope: the presentation layer of the player client (`apps/web`, `packages/ui`) and the project skill
`.claude/skills/poker-art-direction/`.

Out of scope and untouched: the engine, server authority, the API, D1 and its schema, the game worker, the protocol,
staging timings (`packages/types`), the admin console, and production data.

## What was wrong (pre-analysis)

| Kind | Problem | Where |
|---|---|---|
| Style | The felt grain tile (2.0) read as sensor noise on high-DPR phones and shimmered as the table scaled; the blend modes, mask and vignette around it existed only to carry it | `.jc-felt-cloth`, `felt-texture.webp` |
| Style | A bright metal bead round every table, gold borders on ordinary containers, a pill per fact in the lobby | `.jc-rail-trim`, `Lobby.tsx` |
| Style | `backdrop-filter: blur()` on ten surfaces and the modal backdrop: a glass look, and the most expensive paint on phones | `ActionBar`, `PreActions`, `TimeBank`, `Reactions`, `TournamentHud`, `EmojiPicker`, `BeginnerAids`, `Table.tsx`, Academy headers, modal |
| Information architecture | From 1280 px the client was still a website: a strip of links in the header, no fixed frame | `AppShell.tsx` |
| Information architecture | The lobby was a grid of cards, so blinds, buy-in and seats could not be compared down a column | `Lobby.tsx` |
| Information architecture | Boxes inside panels (figure tiles, dashed empty boxes, bordered notes) | `Me.tsx`, `Referral.tsx`, `Presence.tsx`, `Stat`, `Empty` |
| Layout | The cloth stopped short of the seats (`0.9`/`0.86` of the seats' reach), so the seats floated off the table | `layout.ts` |
| Layout | A dark tray under the board: a box on the felt | `TableScene.tsx` |
| Interaction | The turn clock was a thin conic ring round the avatar, re-rendered four times a second per seat; on my turn it was away from the buttons | `Seat.tsx` |
| Interaction | The acting seat differed from the others mostly by a border at 80% gold | `Seat.tsx` |

The 2.0 design documents were treated as input, not law: the 2.0 "materials" direction (felt, leather, brass) is
superseded where it conflicts (see the note at the top of `ART_DIRECTION.md`).

## Skills

| Skill | State | Use in 3.0 |
|---|---|---|
| `poker-art-direction` (project) | Rewritten for 3.0: no texture, no glass, gold as signal, layout may change with its anchors, performance rules | Governs every change below |
| `impeccable`, `ui-ux-pro-max` | Locked in `skills-lock.json` (source repo and commit); local copies not committed. Impeccable's native launcher was not run | Checklists only (contrast, targets, states); their palettes and fonts not used |
| `frontend-design` (plugin) | Installed plugin | Checklist only |
| Web Interface Guidelines (Vercel) | Not installed; nothing new was added to the repo | Its rules (focus, targets, reduced motion, no layout shift) are in the project skill's checklist |

No skill, dependency or asset was added.

## What changed

### Table (`TableScene.tsx`, `layout.ts`, `styles.css`, `shareDraw.ts`)

- The felt texture is gone in all four themes: the tile, its generator (`tools/make-felt-texture.mjs`), `FELT_TEXTURE`,
  `--felt-tex`, `.jc-felt-cloth` and the blend, mask and vignette layers. Not hidden by opacity: removed from the DOM,
  the CSS and the package.
- The cloth is one matte colour with a soft radial light (three close stops per theme). The rail is a neutral dark band
  with one top hairline and one shadow; the brass bead (`.jc-rail-trim`, `--t-trim`) is removed.
- The four themes stay (royal, emerald, crimson, sapphire), redrawn on the same pattern.
- The cloth reaches the seats' middles (`FELT_REACH_X = 1`, `FELT_REACH_Y = 0.98`). Seat anchors, `DIMS`, `RAIL`,
  `RAIL_IN` and every card and chip path are unchanged, so CueLayer lands where it did.
- No board tray; empty board places are a hairline in the felt's line colour (`data-slot="empty"`).
- The share image (`shareDraw.ts`) uses the new theme colours.

### Seat HUD (`Seat.tsx`)

- The acting seat: full gold edge, the plate lifted 7% toward white, and the turn clock as a 3 px bar along the plate's
  bottom edge (gold, then amber from half time, red in the last quarter): one CSS transform animation (`.jc-timer`),
  its colour an attribute changed at most twice a turn, no React tick. `data-tour=timer` and `turn-timer` stay on it.
  The ring it replaces read the server clock every 250 ms; the bar reads it when drawn and is drawn again when the
  server-clock measure changes (`useClockSkew` in `lib/service.ts`), so a table opened before the first measure still
  shows the room's time.
- My seat between turns: a quieter gold edge (45%).
- Status under the plate on a dark tag; all-in as a letter-spaced word in its colour (no pill); sitting out and offline
  with a pause or wifi-off icon beside the word, the face at 45%.

### Cards and chips (`packages/ui/src/poker/cards.tsx`, `TableScene.tsx`)

- Card faces, backs, the 4-colour deck and the chip art are unchanged.
- Chip amounts are ivory figures on a dark tag (were gold on a pill). The pot has a caption (POT over the figure) in a
  bolder tag than a bet's, so the middle reads first. Side pots: ivory on a darker tag.

### Action interface (`ActionBar.tsx`, `PreActions.tsx`, `TimeBank.tsx`)

- The dock is a raised ink-800 surface with a gold edge along its top, and the same turn clock runs on that edge
  (`dock-timer`), so on my turn the clock is beside the buttons.
- Buttons keep their action colours (pinned by the colour-vision tests), on 8 px radii, 13 px labels in the compact row.
- Pre-actions and the time bank: solid surfaces, no blur.
- Legal-action logic, min-raise, the slider, presets, direct input, double-action and misclick guards and the hotkeys
  are untouched.

### Client frame and pages (`AppShell.tsx`, `Lobby.tsx`, `Me.tsx`, `Referral.tsx`, `Presence.tsx`, `primitives.tsx`, `index.css`)

- From 1280 px: a 14 rem side navigation (logo and six sections with Lucide icons) and the header as a status bar
  (section name, balance, inbox, notifications, presence, language, settings, logout). 640–1279 px: the header strip.
  Below 640 px: the bottom tab bar, now with an icon over each one-line label.
- Lobby: one ruled list instead of a card grid. From 1024 px the rows line up under a column heading (favourite, table,
  blinds, buy-in, players with seat marks, the way in); on a phone each row is a compact block. Facts are words in a
  tone with a small icon. My seat or waitlist place is a gold bar at the row's left. Every test id, badge, hint and
  button is kept. A row's way in (sit, join the waitlist) is a neutral button: a column of gold buttons outshouted quick
  join, the screen's one primary action. Gold stays on "continue" and "view my place", the rows that are mine.
- Pages: inside a panel, figures are a label over a number (`.jc-stat`), empty states a line of text (`.jc-empty`),
  notes a ruled line (Referral), the presence choice a light fill. Scoped to the web app in `index.css`, so the admin
  console keeps its look.
- Blur removed from the shell, the table header, the Academy table headers and every floating bar.

### First download (`Lobby.tsx`, `Rooms.tsx`, `Choice.tsx`, `QuickPlay.tsx`, `PlayStats.tsx`)

The side navigation, its icons and the lobby list put the entry bundle at 668 KB, over the 666 KB guard. Instead of
raising the guard, the room dialogs left the entry: `Choice` (the option row quick join and the stats filters use)
moved verbatim to its own module, so nothing in the entry imports `Rooms.tsx` any more, and the lobby loads its
create dialog with `lazyPart`, the pattern the share, strategy, install and notification parts already use. The
dialog is still mounted with the lobby (its chunk is fetched right after the page, and its form keeps its values
between openings as before); only the first download no longer carries it. If its code will not load (a dropped
connection, a deploy since the page opened), the create button opens a dialog that says so with a retry, as the share
dialog does, instead of nothing. Entry: 662 KB, from 664 KB on `main`.

### Icons (`packages/ui/src/icons.tsx`)

Lucide stays the only icon set. Added re-exports: `CircleUserIcon`, `GraduationCapIcon`, `MessagesSquareIcon`,
`SpadeIcon`. Nothing replaced.

### Text (`i18n.tsx`, `i18n-en.ts`, `academy/data/holdem.ts`)

Two lobby keys (`lobby.col.table`, `lobby.kind`); the Academy tour's timer step now describes the bar instead of the
ring.

## Kept on purpose

- Every feature: auto-reconnect, spectating, private card protection, auto rebuy and top-up, seat move and stand up,
  showdown and rabbit hunt, emoji and chat bubbles, the time bank, tournaments, the Academy, a11y and the colour-vision
  modes, trust badges.
- Every sound and the BGM, CueLayer and its order and timings: dealing, chip bet and collect, the showdown cinematic,
  the win highlight, normal win, BIG POT WIN, the count-up and the fanfare, the check knock, the action and ALL-IN
  voices.
- Card and chip art, the logo and wordmark, the four themes, Lucide, Pretendard and Cinzel.
- Trust claims are unchanged from `main` (no new badge was added). The OpenSSF Best Practices badge the client shows
  as passing was checked against `https://www.bestpractices.dev/projects/17462.json` on 2026-12-08: `badge_level`
  `passing`, 100%. "Provably Fair" is not claimed: `/trust` says it is not offered yet.

## Tests changed

| Test | Change | Meaning kept |
|---|---|---|
| `tests/e2e/header-widths.spec.ts` | From 1280 px it checks the side nav (six links, whole labels, inside the window) instead of the header strip | Every section link reachable, no wrapped label, nothing outside the window, at every width |
| `tests/e2e/lobby.spec.ts` (size and blind filters) | Each remaining row's players cell must end `/6` and its blinds cell read `3 / 6` (new `lobby-seats` and `lobby-blinds` test ids), instead of one regex over the row's whole text that also required the players to come before the blinds | Every table left after the filters is a 6-seat table at 3/6; now checked per field, so stricter |
| `tests/e2e/table-layout.ts` | The rabbit button's exemption over empty board places keys on `data-slot="empty"` instead of the removed `border-dashed` class | The button may lie only over empty places, never over a card (that is still checked separately) |

Added:

| Test | What it checks |
|---|---|
| `tests/e2e/turn-clock.spec.ts` (new), with the `e2e-clock` bot table seeded in `tests/e2e/server.mjs` | A device 45 s ahead opens a table before the server clock is measured: both turn bars (seat and dock) start from the device's clock (red, 45 s gone), and when the measure lands they start again from the room's time (gold, seconds in) |
| `tests/e2e/rooms.spec.ts` (one test added) | With the create dialog's code refused, the create button opens a dialog that says so with a retry; the retry brings the form back |
| `apps/web/test/turn-bar.test.ts` (new) | The bar's colour by share of the turn: gold below half, amber from half, red from three quarters. Its start: as far into the turn as it is, full when the deadline is past, and waiting full while the deadline is more than a turn away (a device clock behind the server's), so it never runs out before the deadline |

No test was deleted or skipped, and no assertion was loosened.

## Verification

On the final code of the branch, on one Windows 11 laptop:

| Check | Result |
|---|---|
| `pnpm typecheck` | passes in every package |
| `pnpm test` | admin 89, api 273, poker-engine 172, web 918, game-worker 164: all pass |
| `pnpm build` | passes |
| `pnpm check:bundle` | entry 662 KB, guard 666 KB (not raised) |
| `pnpm test:integration` | 565 of 566 pass. The one failure stopped at its seed step: the local D1 command (`wrangler d1 execute --local`) exited after a failed fetch and a libuv assertion. Run alone it failed once more at the migration step (`bad port`), then passed; the whole file (`bots.test.ts`, 13 tests) then passed, and the test passes alone on `main` too. The integration tests load none of the files this branch changes (`tests/integration`, `tests/support`, `apps/api`, `apps/game-worker` and the engine are unchanged) |
| `pnpm test:e2e`: `turn-clock`, `time-bank-mobile`, `action-dock`, `action-mobile`, `reconnect`, `table-stable` | 14 of 14 pass |

While the work went on, the e2e specs that cover what changed were run in groups on the branch: the table specs (36
tests) and the frame and page specs (69 tests) first found four failures and one; each was fixed (the tests that
changed are listed above, none loosened) and its specs run again green, and the specs touched by the review fixes (lobby, rooms,
turn-clock: 11 tests; the timer and dock specs: 21 tests) all passed. The whole suite (both browser projects) was not
run on this laptop; it runs in the pull request's CI.

The pull request's first CI run failed one test, `academy.spec.ts` "real table: … beginner mode shows the current
hand": at 1440×900 on a beginner's turn, the street's note (`stage-note`) was missing. The dock clock's first version
had added 2 px to the action bar's top padding; a beginner's band is of one height, so the notes above the bar had
2 px less, and `useNotesFit` stepped down once more, past the street's note (about 104 px needed, 102 px left). It
failed the same way on this laptop and passed on `main`. The clock lies over the bar's edge (absolutely placed), so
the padding went back to `main`'s, the bar is as tall as on `main`, and the test passes; no test was changed.

Screenshots: `node tests/visual/capture-royal3.mjs <label>` against `node tests/e2e/server.mjs` (local, seeded, never
production), written to `tests/visual/out-royal3/<label>/` (git-ignored): the guest pages, the lobby, the phone pages,
and the 6-seat, 9-seat and heads-up tables at 360×640 to 1920×1080, `main` and this branch side by side. Each pair was
looked at; the script also records, on every screen it shoots, horizontal overflow, layout shift, controls cut off at
the bottom of the screen, and controls under 24 px on their short side (WCAG 2.2's minimum target size).

Accessibility is checked by the existing e2e specs (text size and tap reach on the table at every viewport, roles and
labels the tests select by, keyboard actions in `action-keys.spec.ts`) and by the capture script's tap-target count.
No automated audit (axe) and no screen reader pass were run.

Performance: `ROYAL3_PERFORMANCE_REPORT.md`.

Review: two Codex reviews. The first (the whole change) found two medium issues, both fixed: turn bars already running
stayed on the device's clock when the server clock was measured after they started (now restarted on each measure;
`turn-clock.spec.ts`), and the create button did nothing when the create dialog's code failed to load (now a dialog
that says so with a retry; `rooms.spec.ts`). The second (the timer fixes) found three: a bar ending before the deadline
on a device whose clock is behind the server's (fixed: `timerGone`, unit-tested), the perf script not waiting for the
fold confirmation (fixed), and a possible flake in `turn-clock.spec.ts` from the held measure's round trip (not taken:
the page measures again 5 s later, inside the test's 15 s poll; the reason is in the test).

## Not verified, and remaining

- Real low-end Android hardware, iOS Safari and Firefox: checked only in Chromium device emulation.
- Sound: the effects, the music and CueLayer's timing were not changed, and their e2e specs (`table-sounds`, `bgm`,
  `sound-mute`) run in CI; nobody listened to them on this branch.
- Small targets that `main` already had at the same size: the bot level button on a bot's seat (15–17 px high), the remember-me, bookmarked and unread-only checkboxes (13–20 px), and the inline links on the trust page
  (20 px high).
- Screen readers and an automated accessibility audit (axe) were not run.
- Hole-card to board ratio, seat spacing and the 9-max seat sizes were reviewed and left as they were (`DIMS`
  unchanged): the table e2e checks (overlap, text size, tap reach at every viewport) pass with them.
