# JC-ROYAL design system (2.0)

Concept: **Premium Poker Client** — a dark room, a lit table, quiet chrome. The table carries the material and light;
the web UI around it is flat, neutral and dense, and gold marks only what matters.

Code: `packages/ui/src/styles.css` (tokens, themes, game classes) and `packages/ui/src/components/primitives.tsx`.
Rules for changing it: `.claude/skills/poker-art-direction/` (project skill).

## Colour

### Surfaces and text (unchanged ink scale, roles made explicit)

| Token | Value | Role |
|---|---|---|
| `ink-950` | `#050506` | deepest (action dock, wells) |
| `ink-900` | `#0a0b0d` | page background |
| `ink-850` | `#0f1013` | inputs, inset rows |
| `ink-800` | `#14161a` | surface (`.jc-panel`) |
| `ink-700` | `#1c1f25` | raised (menus, selected tab, hover) |
| `ink-600`…`ink-400` | | borders of controls, disabled, muted icons |
| `ink-300` | `#8d929c` | secondary text (≥ 4.5:1 on ink-950…700, tested) |
| `ink-200` / `ink-100` / `ivory` | `#b9bcc3` / `#e4e1d8` / `#f4efe3` | labels / body / headings and numbers |
| `line` (new) | white 8% | panel edge, dividers, rows |
| `line-strong` (new) | white 15% | input edge, secondary button edge |

### Gold (retuned: champagne instead of yellow)

| Token | Before | After |
|---|---|---|
| `gold-300` | `#f3dd9b` | `#eedcae` text on dark |
| `gold-400` | `#e6c56b` | `#dcc283` accent, focus, wordmark |
| `gold-500` | `#d4af37` | `#c8aa6e` primary CTA fill |
| `gold-600` | `#b48e22` | `#a88b52` |
| `gold-700` | `#8a6b17` | `#7a6439` |

Gold budget: logo/wordmark, one primary CTA per view, the selected tab/filter, my seat, wins, VIP marks, the raise
button. Not for panel borders, headings, secondary buttons or icons.

### Status, action, suit, chip

Unchanged and pinned by `apps/web/test/color-vision.test.ts`: `success`, `danger`, `warning`, `info`, presence
colours, `--act-*` (fold/check/call/raise/all-in, raise retuned to the new gold), `--suit-*`, `--chip-t0…t8`, and
their colour-vision overrides (protan, deutan, tritan, high contrast).

## Type

Pretendard (UI), Cinzel (wordmark, card ranks, showdown titles), the `--font-mono` stack for table amounts (JetBrains Mono, loaded from Google Fonts with Cinzel; the system mono until it is there; Korean words in Pretendard). No uppercase or
letter-spacing on labels. Numbers tabular. See `.claude/skills/poker-art-direction/references/typography.md`.

## Shape and depth

- Radius: controls 8px, panels 12px (`--radius-card`, was 14px), dialogs 16px, pills only for tags and toggles.
- Shadow: `--shadow-panel` (on the page), `--shadow-float` (menus, dialogs, dock). No coloured glow in web UI.
- Panels are flat `ink-800` with a `line` edge (was a gradient with a gold edge). Inside a panel: rows and dividers.

## Components (primitives)

| Component | Change |
|---|---|
| `Button gold` | solid `gold-500`, lit top edge, no glow (was a gradient + gold glow) |
| `Button outline` | neutral `line-strong` edge, ivory text (was gold) |
| `Panel` title | ivory 15px semibold (was gold, tracked) |
| `Field` label | 12px medium `ink-200`, no uppercase/tracking |
| `Tabs` | selected: raised surface + gold text; others: `line` edge |
| `Modal` title | ivory semibold |
| `Stat`, `Empty` | `line` edges, readable `ink-300` labels |
| `.jc-gold-text` | solid `gold-400` (was gradient-clipped text) |
| `.jc-divider` | neutral line (was a gold gradient) |
| `.jc-range` | neutral track, solid gold thumb |

## Table (game graphics)

Materials and light belong to the table only. See `ART_DIRECTION.md` and the skill's `table-layout.md` and
`game-assets.md`.
