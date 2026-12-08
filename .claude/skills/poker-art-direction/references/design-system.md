# Design system

## Source of truth

- `packages/ui/src/styles.css`:
  - `@theme` tokens
  - `[data-theme]` table themes
  - the `:root` action, suit and chip vars
- `packages/ui/src/components/primitives.tsx`: the shared components.

The long-form version is `docs/design/ROYAL3_DESIGN_SYSTEM.md`. Never add a second token system; extend these.

## Surfaces (web UI)

Flat planes separated by hairlines, not boxes with shadows.

| Role | Token | Use |
|---|---|---|
| Floor | `--t-bg` | behind everything |
| Chrome | `ink-950` | side nav, top bar, bottom nav |
| Surface | `ink-800` / `.jc-panel` | one panel per section |
| Raised | `ink-700` | menus, dialogs, hovered rows |
| Inset | `ink-850` | inputs |
| Line | `--color-line` (white 8%) | dividers, row separators, panel edges |
| Line strong | `--color-line-strong` (white 14%) | inputs, secondary buttons |

**Shadows:**
- Panels have no shadow; the line is enough.
- Floating layers (menus, dialogs, toasts) use `--shadow-float`.
- No glow anywhere in web UI.

**No nested panels.** Inside a panel, use:
- rows and dividers
- a label above a value
- a toolbar row

A filled box inside a bordered box is the thing to remove.

## Shell (`apps/web/src/components/AppShell.tsx`)

The client frame: the same places on every page, so the player always knows where they are.

**Desktop (≥1280px, `WIDE` in AppShell): side nav, top bar, main area.** (At 1024–1279px a 14rem rail would leave the
lobby's columns too narrow, so the header strip stays there.)
- The side nav (`<aside>`, sticky, not fixed) holds:
  - the logo
  - six sections, each a Lucide icon and a label (lobby, tournaments, academy, board, friends, my page), with the current one marked by a gold bar and the raised surface
  - the friends count
- The top bar (`<header>`) holds the status: wallet, inbox, notifications, presence, language, settings, logout.

**Tablet, small laptop and landscape phone (640–1279px):**
- The header carries the logo and the section strip (scrolls sideways when cut short, the current link kept whole), plus the status controls.

**Phone (<640px):**
- The header: logo, wallet, inbox, notifications, settings.
- The fixed bottom nav: six tabs, each an icon above a label, the current one marked by a bar on its top edge.
- Safe-area padding.

Only the bottom nav is `position: fixed`; tests find it that way.

## Lobby: a launcher

- **Order:** quick play first, then the room list. Promotions are one slim row, never a hero.
- **Room list rows:** dense rows in one list, not a card grid. Each row shows, without opening anything:
  - the name and kind (bots, beginner, private)
  - the blinds and the buy-in range
  - players and seats
  - availability
  - the join and watch actions
- **Filters** are toggles in one row, with search beside them.

## Gold budget

**Tokens:**
- `gold-300`: text on dark
- `gold-400`: accents and focus
- `gold-500` (`#c8aa6e`, champagne, not yellow): CTA fill
- `gold-600/700`: pressed states and edges

**Per screen, gold may mark:**
- the logo
- one primary CTA
- the selected nav item, tab or filter
- my seat
- the acting seat
- wins
- VIP marks

Everything else is neutral ivory and ink: borders, headings, secondary buttons, icons, filter chips.

## Components

**`Button` variants:**
- `gold`: the primary CTA, solid, no glow
- `outline`: secondary
- `subtle`
- `ghost`
- `danger`

**Others:**
- `Panel` / `.jc-panel`: flat surface, line border, 12px radius, ivory title.
- `Badge`: small tags only, never decoration.
- `Tabs`: selected = raised surface plus gold text.
- Headings: ivory, semibold, no gradient. `.jc-gold-text` is a solid gold kept for the wordmark and win amounts.
- Icons: Lucide through `packages/ui/src/icons.tsx`, only where they carry meaning (nav, icon buttons, status).

## Radius

| Element | Radius |
|---|---|
| Controls | 8px |
| Panels | 12px (`--radius-card`) |
| Dialogs | 16px |
| Seat plates | 10–12px (see table-layout.md) |
| Pills | tags, toggles and avatars only |
