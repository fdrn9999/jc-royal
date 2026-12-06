# Table layout

## Who owns what

- `apps/web/src/game/layout.ts` owns every position and size: seats, bets, board, pot, felt box (`plan.felt`), the
  density (full/compact/dense). `DIMS` there mirrors the classes in `Seat.tsx` `SIZE`. Change neither for looks.
- `TableScene.tsx` draws the rail, felt and board in the plan's boxes. Visual layers may be added inside the felt box
  (texture, light) as long as they take no taps (`pointer-events-none`) and no layout.
- Themes are CSS vars on `[data-theme]`: `--t-felt`, `--t-felt-line`, `--t-rail`, `--t-rail-inner`, `--t-rail-edge`,
  `--t-bg`, `--t-seat`, `--t-seat-border`, `--t-accent`, `--t-winner`, `--t-watermark-opacity`. A theme change is a
  var change; all four themes must be checked.

## Materials

- Felt: the theme's radial colour, a self-made cloth texture (`packages/ui/assets/felt-texture.webp`, tiled, alpha
  noise, no blend modes) and a top light/vignette. The betting line (`--t-felt-line`) stays faint. Watermark logo
  at the theme's opacity, under 0.08.
- Rail: padded leather or wood per theme, lit from above (lighter top edge, darker bottom), a thin metal trim
  (`--t-rail-inner`) between rail and felt. No bright gold ring.
- Floor (`--t-bg`): dark, neutral, a soft pool of light under the table so the table separates from the page.

## Seats (HUD)

States, all from existing props: empty / sit here, seated, acting (accent border + TimerRing), me (gold name, and
the `jc-turn` breathing ring on my turn), folded (55% opacity), all-in (tag), disconnected/offline, sitting out,
winner (`jc-winner`, big win `data-victory`), spectator (no plate, no cards). One plate style for all of them; state
shows through border, ring, opacity and the status line word, never colour alone.

Plate: solid surface (`--t-seat`), hairline border (`--t-seat-border`), 12–14px radius, avatar circle, name above a
tabular stack. No backdrop blur.

## Board and pot

Board well under the cards, empty slots dashed and faint. Pot above the board as a chip stack plus amount; side pots
in the status line. Rabbit hunt cards are dashed and dimmed, labelled, and only for the hand that asked (they clear
with the next deal). All-in run-outs follow staging; do not shorten its timings.
