# JC-ROYAL 3.0 design system

The tokens live in `packages/ui/src/styles.css` (`@theme`, the theme blocks and `@layer components`) and the
components in `packages/ui/src/components/primitives.tsx`. This page lists what 3.0 relies on and what changed. The
reasoning is in `ROYAL3_ART_DIRECTION.md`.

## Colour

| Token | Value | Use |
|---|---|---|
| `ink-950` … `ink-100` | `#050506` … `#e4e1d8` | Neutral surfaces (950 frame, 900 page, 800 panel, 850 field) and text (300 secondary, 400 tertiary) |
| `ivory` | `#f4efe3` | Primary text and every amount on the table |
| `gold-300/400/500` | `#eedcae` / `#dcc283` / `#c8aa6e` | Signal only: active nav bar, my seat, the actor, a win, the primary action, the balance |
| `line` / `line-strong` | white 8% / 15% | Hairlines: panel edges, row dividers / field and secondary-button edges |
| `success`, `danger`, `warning`, `info` | unchanged | State, always paired with a word or icon |
| Action colours `--act-*` | unchanged | Fold, check/call, bet/raise, all-in; per colour-vision mode, pinned by tests |

## Table themes

Each theme sets the same variables. 3.0 values (royal shown; emerald, crimson and sapphire follow the same pattern
with their own hue):

| Variable | Royal 3.0 | Rule |
|---|---|---|
| `--t-felt` | `radial-gradient(ellipse at 50% 40%, #17654b, #125640 55%, #0f4a37)` | Matte, three close stops, no texture |
| `--t-felt-line` | `rgba(238,220,174,.11)` | The betting line and the empty card slots |
| `--t-rail` | `linear-gradient(180deg, #24252a, #17181b)` | Neutral dark band; two stops (shareDraw reads it as a gradient) |
| `--t-rail-inner` | `#0b0c0e` | The gap between rail and cloth |
| `--t-bg` | `radial-gradient(ellipse at 50% -20%, #17181b, #0e0f11 55%, #0a0a0c)` | The room |
| `--t-seat` | `#121317` | Seat plate; the actor's is this mixed 7% toward white |

Removed variables and classes: `--felt-tex`, `--t-trim`, `.jc-felt-cloth`, `.jc-rail-trim`, `FELT_TEXTURE`.

Table surface classes: `.jc-rail` (one top hairline, one drop shadow) and `.jc-felt-edge` (one inner 1 px line). No
`filter`, `backdrop-filter`, `mix-blend-mode` or `mask` on any table surface.

## Shape and depth

| Token | Value | Use |
|---|---|---|
| `--radius-card` | 12 px | Panels and dialogs |
| `rounded-lg` | 8 px | Buttons, rows' hover, the dock's buttons |
| `rounded-[10px]` / `rounded-lg` | 10 / 8 px | Seat plate, normal / dense |
| `--shadow-panel` | inset top line + one soft drop | Anything on the page |
| `--shadow-float` | inset top line + a deeper drop | Menus, dialogs, the action dock |

Two shadow levels only. No glow except the existing win ring.

## Layout

| Breakpoint | Frame |
|---|---|
| < 640 px | Header (logo, status) + bottom tab bar: six tabs, icon over a one-line label (11–13 px, `clamp`), safe-area inset, under 60 px tall |
| 640–1279 px | Header with the scrolling section strip |
| ≥ 1280 px (`80rem`, `WIDE` in AppShell) | 14 rem side navigation (`side-nav-rail`, `side-nav`) + header as a status bar (`header-section`); main area full width with 24 px gutters |

Lobby list (`.jc-room`, a CSS grid):

| Breakpoint | Areas |
|---|---|
| < 1024 px | `name seats star` / `tags` / `facts` (blinds, buy-in) / `hint` / `go` |
| ≥ 1024 px | `star name blinds buyin seats go` over `star tags …`, with a column heading row (`jc-room-head`, aria-hidden: each row still names its facts for screen readers) |

Table geometry: `apps/web/src/game/layout.ts`. 3.0 changed only how far the cloth reaches toward the seats
(`FELT_REACH_X = 1`, `FELT_REACH_Y = 0.98`, were 0.9 and 0.86). Seat anchors, `DIMS`, `RAIL`, `RAIL_IN` and the card
and chip paths are unchanged.

## Components

| Component | 3.0 |
|---|---|
| `Panel` / `.jc-panel` | Flat ink-800, hairline, `--shadow-panel`. Inside: rows and dividers |
| `Stat` | Gains the class `jc-stat`. In the web app, inside a panel it is a label over a number with no box (`apps/web/src/index.css`); the admin console keeps its tiles |
| `Empty` | Gains `jc-empty`. Inside a panel in the web app: a line of text, no dashed box |
| `Badge` | Unchanged primitive; the lobby rows no longer use it (tags are words in a tone with an icon) |
| `ChipStack` | Amount in ivory on a dark tag (was gold on a pill); optional `caption` for the pot (POT over the figure) |
| `TimerBar` (`Seat.tsx`) | The turn clock as a 3 px bar: one transform animation (`.jc-timer`, `jc-timer-run`) and its colour as `data-phase` (1 amber from half time, 2 red for the last quarter), set at most twice a turn; `dock` variant along the action dock's top edge (`dock-timer`) |
| Seat status | A dark tag under the plate when it has text; sitting out and offline carry an icon |
| Presence choice | No border round the group; the chosen option a light fill plus the filled radio mark (no gold ring) |

## Icons

Lucide only, re-exported from `packages/ui/src/icons.tsx`. 3.0 adds `CircleUserIcon`, `GraduationCapIcon`,
`MessagesSquareIcon` and `SpadeIcon` for the navigation, and `PauseIcon` / `WifiOffIcon` (already there) on seats.
Nothing was replaced.

## Motion

Unchanged timings. The turn clock moved from a 250 ms React interval to a CSS `transform: scaleX` animation. Animated
properties stay `transform` and `opacity`; no permanent `will-change` was added.
