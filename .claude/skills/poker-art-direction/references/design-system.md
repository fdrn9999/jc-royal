# Design system

Source of truth: `packages/ui/src/styles.css` (`@theme` tokens, `[data-theme]` table themes, `:root` action/suit/chip
vars) and `packages/ui/src/components/primitives.tsx`. Human-readable summary: `docs/design/DESIGN_SYSTEM.md`.
Never add a second token system; extend these.

## Surfaces (web UI)

| Role | Token | Use |
|---|---|---|
| Page | `ink-900` | body, app background |
| Surface | `ink-800` / `.jc-panel` | panels, list containers |
| Raised | `ink-700` | menus, dialogs, hover rows |
| Inset | `ink-850` | inputs, wells |
| Line | `--color-line` (white 8%) | panel borders, dividers, row separators |
| Line strong | `--color-line-strong` (white 14%) | inputs, secondary buttons |

One shadow level for panels (`--shadow-panel`), one for floating layers (`--shadow-float`). No glow shadows in web UI.

## Gold budget

Gold tokens: `gold-300` text-on-dark, `gold-400` accents and focus, `gold-500` CTA fill, `gold-600/700` pressed and
edges. Champagne, not yellow: `gold-500` is `#c8aa6e`.

Per screen, gold may mark: the logo, one primary CTA, the selected tab/filter, my seat, wins, VIP marks. Everything else
(panel borders, headings, secondary buttons, filter chips, icons) is neutral ivory/ink.

## Components

- `Button` variants: `gold` (primary CTA, solid, no glow), `outline` (neutral line, secondary), `subtle`, `ghost`,
  `danger`. One `gold` per view where possible.
- `Panel` / `.jc-panel`: flat surface, line border, 12px radius, ivory title. Inside a panel use rows and dividers,
  not more boxes.
- `Badge`: small tags only.
- `Tabs`: neutral pills, selected = raised surface + gold text.
- Headings: ivory, semibold, no gradient. `.jc-gold-text` is a solid gold colour kept for the wordmark and win amounts.

## Radius

Controls 8px (`rounded-lg`), panels 12px (`--radius-card`), dialogs 16px, pills only for tags/toggles/avatars.
Seat plates 12–14px (game graphic, see table-layout.md).
