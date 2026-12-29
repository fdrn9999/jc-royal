# Interaction

## Action bar (`apps/web/src/game/ActionBar.tsx`)

**Order and place never change between turns:**
- Fold, Check/Call, Bet/Raise
- or All-in, when that is all that is left

**My turn is unmistakable:**
- The dock lifts to the raised surface.
- A gold top edge and the turn's time bar run along it.
- When it is not my turn, the pre-actions sit there instead, quieter.

**Colours:**
- Use the `--act-*-from/to/fg` vars only, as `linear-gradient(180deg,var(--act-k-from),var(--act-k-to))`.
- The colour-vision test reads this string.

**Amounts never move the layout:**
- tabular numerals
- buttons with a fixed minimum width
- the amount on its own line in the button

**Sizing:**
- presets (min, ½ pot, pot, max)
- slider
- steppers
- typed amount
- BB or chip display, following the account's unit
- min/max clamp
- an error state on an amount that cannot be sent
- the pending spinner on the pressed button

**Guards stay:**
- press-again confirm for a fold when checking is free and for all-in (`actionSafety.ts`); the second press counts from
  350 ms after the first, so a double click asks and does not act
- one action per turn
- the hotkeys (F, C, R, Enter)

**Target sizes:**
- action row 48px on phone, 44px on desktop
- sizing controls 40–44px
- placed in the thumb's reach: the bottom of the screen, full width on phone

## Lobby

- **Quick Play** keeps its rules (seats, blinds, beginner first).
- **Filters** are toggles.
- **The room list** is dense rows; each row's join is reachable without opening anything.
- **Never show invented data:** no made-up players, traffic or jackpots.
- **Empty states** say what to do next.

## Navigation

See the shell in `design-system.md`.
- Desktop: side nav plus top status bar.
- Tablet: a header strip.
- Phone: the bottom tab bar (icons and labels).

Every section is one tap from every page. The current section says so by more than colour (a bar).
