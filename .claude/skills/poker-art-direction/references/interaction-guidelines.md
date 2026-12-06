# Interaction

## Action bar (`apps/web/src/game/ActionBar.tsx`)

- Order and place never change between turns: Fold, Check/Call, Bet/Raise (or All-in when that is all that is left).
- Colours from `--act-*-from/to/fg` only, as `linear-gradient(180deg,var(--act-k-from),var(--act-k-to))` (the
  colour-vision test reads this string).
- Sizing: presets (min, ½ pot, pot, max), slider, steppers, typed amount, BB/chip display follows the account's unit.
  Min/max clamp, the error state on an amount that cannot be sent, the pending spinner on the pressed button.
- Guards stay: press-again confirm for fold-when-free and all-in (`actionSafety.ts`), the hotkeys (F, C, R, Enter).
- 48px action row, 40–44px sizing controls.

## Lobby

- Quick Play keeps its rules (seats, blinds, beginner first). Filters are toggles, the room list is dense and
  scannable, each row's join is reachable without opening anything.
- Never show invented data (players, traffic, jackpots). Empty states say what to do next.

## Navigation

- Desktop: slim header with the main sections, wallet, inbox, notifications, presence, language, settings.
- Phone: bottom tab bar with safe-area padding; the header keeps wallet and alerts.
