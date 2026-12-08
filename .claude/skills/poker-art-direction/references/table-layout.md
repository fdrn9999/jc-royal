# Table layout

## Who owns what

**`apps/web/src/game/layout.ts`** owns every position and size:
- seats, bets, board, pot, the felt box (`plan.felt`), the density (full/compact/dense)
- `DIMS` there mirrors the classes in `Seat.tsx` `SIZE`: change both together, and run the layout tests

The felt box is drawn only: no anchor depends on it. Growing it to sit the seats on the rail moves nothing else.

**Other readers of `plan.felt`:**
- `reveal.ts` `bannerRoom`, which treats it as an ellipse
- `TableScene.tsx` (logo size)

**`TableScene.tsx`** draws the rail, felt, line and board in the plan's boxes.

`tests/e2e/table-board.spec.ts` measures `[data-testid=felt]` and its **first child** as the betting line (an ellipse).
Keep the line element first inside the felt.

**Themes** are CSS vars on `[data-theme]`:
- `--t-felt`, `--t-felt-line`
- `--t-rail`, `--t-rail-inner`
- `--t-bg`
- `--t-seat`, `--t-seat-border`
- `--t-accent`, `--t-winner`
- `--t-watermark-opacity`

`shareDraw.ts` parses `--t-felt`, `--t-rail` and `--t-bg` as gradients: keep each a gradient with at least two colour stops, even when the stops are close. A theme change is a var change; check all four themes.

## Surfaces (3.0)

**Felt:**
- A smooth matte colour with one soft light toward the middle: a radial gradient of 2–3 close stops.
- No texture of any kind, no vignette ring, no blend modes.
- The betting line (`--t-felt-line`) is a faint hairline.
- The watermark logo sits at the theme's opacity, under 0.08.

**Rail:**
- A thin, flat dark band (`--t-rail`) with a one-pixel lighter inner edge (`--t-rail-inner`).
- No leather, wood, bead, metal trim, floor glow or multi-layer shadow.
- One soft drop shadow separates the table from the floor.

**Floor (`--t-bg`):** dark and neutral, a barely-there vertical gradient.

**Themes** differ by felt hue (royal teal-green, emerald green, crimson wine, sapphire navy) and accent. Rails stay neutral dark.

## Seats (HUD)

**One unit:** cards, plate and action tag, stacked, with no gap between plate and tag.
- Cards tuck behind the plate's top edge (`DIMS.overlap`).
- The plate holds:
  - the avatar (bots show the robot mark, people their picture or initials)
  - the name
  - the tabular stack
  - a turn timer bar along its bottom edge
- The tag hangs from the plate's bottom edge (`seat-status-N`). It says the last action, all-in, sitting out, offline, the hand's name or the win.

**States**, drawn the same way at every density:

| State | Look |
|---|---|
| empty / sit here | dashed circle, `sit-N` |
| held | hourglass |
| seated | neutral plate |
| acting | accent border and the timer bar running |
| me | gold name; larger cards; the `jc-turn` ring on my turn |
| folded | 55% opacity, cards dimmed |
| all-in | red tag |
| sitting out / offline | grey tag with its word |
| winner | `jc-winner`; big win `data-victory` |
| spectator | no plate |

State shows through border, bar, opacity and the tag's word, never colour alone.

**Action tag tones** (colour-vision tokens):
- fold: `--act-fold-text`
- check/call: `--act-call-text`
- bet/raise: `gold-300`
- all-in: `--act-allin-text`
- sitting out / offline: `ink-300`

**Plate:**
- solid `--t-seat`, hairline `--t-seat-border`
- 10–12px radius
- no backdrop blur, no glow at rest

## Board and pot

**Board:**
- No well box: five faint slot outlines on the felt (`border-dashed`, low alpha), cards dealt into them.
- Rabbit hunt cards are dashed and dimmed, labelled, and only for the hand that asked (they clear with the next deal).

**Pot:**
- Above the board: a chip stack and a clear amount label (the largest number on the felt after the board).
- Side pots are listed next to it as their own amounts (`side-pots`).

**All-in run-outs** follow staging; do not shorten its timings.
