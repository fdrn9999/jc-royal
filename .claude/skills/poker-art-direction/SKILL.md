---
name: poker-art-direction
description: JC-ROYAL's own art direction and UI rules for the poker client (table, cards, chips, seat HUD, action bar, lobby, shell and every web page). Use before changing any visual, layout, motion, sound cue or interaction in apps/web, packages/ui or the Academy, and before reviewing such a change. Overrides the generic design skills (impeccable, ui-ux-pro-max, frontend-design) wherever they disagree.
---

# JC-ROYAL art direction

JC-ROYAL is a play-money Texas Hold'em client. The table is the product; every other screen leads to it. The look
is **restrained luxury, game first**: a dark room, a lit table, real materials (felt, leather, brass, card stock,
clay chips), and a quiet interface around them that gets out of the way. Gold is a signal, not a background colour.

## Precedence

1. This skill and its references.
2. The repo's tests (`apps/web/test/color-vision.test.ts` pins the action and suit colours, their contrast and
   how ActionBar/Seat read them; `tests/e2e/*` pins test ids, tap reach and overlap).
3. Generic skills (`impeccable`, `ui-ux-pro-max`, `frontend-design`): use their checklists, not their palettes or
   fonts. JC-ROYAL keeps Pretendard, Cinzel, JetBrains Mono and its own tokens.

## Hard rules

- Keep: the brand (logo, Cinzel wordmark, the gold), Lucide icons (`packages/ui/src/icons.tsx`), the PlayingCard
  component and its classic face, the four table themes (royal, emerald, crimson, sapphire), every SFX/BGM cue and
  animation, settings, colour-vision modes, reduced motion, component props and test ids.
- Never change: server or engine logic, game rules, API, DB schema, seat geometry (`apps/web/src/game/layout.ts`
  DIMS and the classes in `Seat.tsx` SIZE that mirror it), card and chip paths (CueLayer), staging timings.
- No dashboard look: no stat-card grids as decoration, no icon-tile banner cards, no nested cards (a filled box inside
  a bordered card), no gradient text, no glassmorphism, no neon, no constant blinking. Pills only for small toggles
  and tags.
- Gold only for: logo/wordmark, the primary CTA on a screen, the selected state, my seat, wins, VIP marks, the raise.
- Game graphics (table, cards, chips, plates) may use light, gradients and material detail. Web UI around them may
  not: flat surfaces, hairline borders, one shadow level.
- Info before decoration: amounts are tabular, the pot and the bet to call read first, the acting seat is obvious
  without colour (ring + timer + label).
- Touch first: 44px targets for anything tappable (48px for the action row), safe areas, no hover-only affordances.
- Assets: self-made or licensed only, recorded in `docs/design/ASSET_INVENTORY.md` with source and licence. Never
  extract or trace graphics from commercial poker clients.
- Claims: trust badges only for what is real (`apps/web/src/components/TrustBadges.tsx`). No "Provably Fair".

## Workflow

1. Read the reference for the area you are changing (below).
2. Change tokens first (`packages/ui/src/styles.css`), components second; never hard-code a colour the tokens have.
3. Look at the result in a real browser: `node tests/visual/capture-royal2.mjs <label>` against `node tests/e2e/server.mjs`
   (see `references/regression-checklist.md`). A static read of the CSS is not a check.
4. Run the regression checklist before calling it done.

## References

- `references/design-system.md`: tokens, surfaces, gold budget, components.
- `references/table-layout.md`: felt, rail, seats, board, pot; what layout.ts owns.
- `references/game-assets.md`: cards, chips, textures, avatars; asset rules.
- `references/typography.md`: fonts, sizes, numerals, Korean text.
- `references/motion-guidelines.md`: what moves, how long, reduced motion, sound pairing.
- `references/interaction-guidelines.md`: action bar, sizing, guards, hotkeys, lobby flows.
- `references/accessibility.md`: contrast, colour vision, targets, screen readers.
- `references/regression-checklist.md`: what to run and look at before shipping.
