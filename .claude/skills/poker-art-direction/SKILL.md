---
name: poker-art-direction
description: JC-ROYAL's own art direction and UI rules for the poker client (table, cards, chips, seat HUD, action bar, lobby, shell and every web page). Use before changing any visual, layout, motion, sound cue or interaction in apps/web, packages/ui or the Academy, and before reviewing such a change. Overrides the generic design skills (impeccable, ui-ux-pro-max, frontend-design, web-design-guidelines) wherever they disagree.
---

# JC-ROYAL art direction (3.0)

JC-ROYAL is a play-money Texas Hold'em client. The table is the product; every other screen leads to it.

The look is a **premium digital poker client**, not a casino simulation: smooth matte surfaces, one soft light, crisp
type, and information laid out so a player reads the hand at a glance. Gold is a signal, not a material or a border.

3.0 replaces 2.0's "material" direction (felt grain, leather rails, metal trims), which read as noise and tired the eye.
Layout may change when it serves reading the game: layout.ts is a tool, not a frozen artefact.

## Precedence

1. This skill and its references (`docs/design/ROYAL3_ART_DIRECTION.md`, `ROYAL3_DESIGN_SYSTEM.md` say the same at length).
2. The repo's tests:
   - `apps/web/test/color-vision.test.ts` pins the action and suit colours, their contrast, and how ActionBar and Seat read them.
   - `apps/web/test/layout*.test.ts` pins the table plan.
   - `tests/e2e/*` pins test ids, tap reach and overlap.
   - Change what a test pins only by keeping what it means.
3. Generic skills (`impeccable`, `ui-ux-pro-max`, `frontend-design`, Vercel's Web Interface Guidelines): use their
   checklists, not their palettes or fonts. JC-ROYAL keeps Pretendard, Cinzel, JetBrains Mono and its own tokens.

## Hard rules

**Keep:**
- the brand: logo, Cinzel wordmark, the champagne gold
- Lucide icons (`packages/ui/src/icons.tsx`)
- the PlayingCard component and its classic face, and the four-colour deck
- the chip drawings
- the four table themes (royal, emerald, crimson, sapphire)
- every SFX/BGM cue and animation
- settings, colour-vision modes, reduced motion
- component props and test ids

**Never change:**
- server or engine logic, game rules, API, DB schema, protocol
- card and chip flight paths' meaning (CueLayer)
- staging timings (`packages/types/src/pace.ts`, `staging.ts`)

**Geometry:**
- Seat geometry may change for readability.
- When it does, `layout.ts` `DIMS` and the classes in `Seat.tsx` `SIZE` change together.
- Every anchor (cards, bets, pot, dealer button, reveal spots, banners) follows from the plan, never from a hard-coded px.

**No texture:**
- No repeating image, noise, grain, `feTurbulence`, `background-blend-mode`, or mask/filter used for texture.
- A surface is a solid colour or one soft gradient.

**No decoration for its own sake:**
- no glassmorphism or backdrop blur
- no neon, no glow
- no gradient text
- no leather, wood or metal imitation
- no decorative icons
- no stat-card grids
- no nested cards (a filled box inside a bordered box)
- no pills except small tags and toggles
- no "AI SaaS dashboard" hero banners

**Gold** marks only:
- the logo and wordmark
- the one primary CTA on a screen
- the selected state
- my seat
- the acting seat
- wins
- VIP marks
- the raise button

**Information before decoration:**
- Amounts are tabular.
- The pot and the bet to call read first.
- The acting seat is obvious without colour: border, timer bar and label.

**Touch first:**
- 44px targets for anything tappable, 48px for the action row
- safe areas, `dvh`
- no hover-only affordances

**Performance:**
- Animate transform and opacity.
- No permanent `will-change`.
- No `filter` or `backdrop-filter` on anything drawn every frame.
- No per-frame React state for timers: a CSS animation draws the turn timer.

**Assets:**
- Self-made or licensed only, recorded in `docs/design/ASSET_INVENTORY.md`.
- Never extract or trace graphics from commercial poker clients (PokerStars, GGPoker, WPT Global, WSOP, ACR). They are references for UX only.

**Claims:**
- Show trust badges only for what is real (`apps/web/src/components/TrustBadges.tsx`).
- No "Provably Fair".

## Workflow

1. Read the reference for the area you are changing (below).
2. Change tokens first (`packages/ui/src/styles.css`), components second. Never hard-code a colour the tokens have.
3. Look at the result in a real browser:
   - Start `node tests/e2e/server.mjs`.
   - Run `node tests/visual/capture-royal3.mjs <label>` against it.
   - See `references/regression-checklist.md`.
   - A static read of the CSS is not a check.
4. Measure before claiming speed: `node tests/visual/perf-royal3.mjs <label>`, run the same way before and after.
5. Run the regression checklist before calling it done.

## References

- `references/design-system.md`: tokens, surfaces, gold budget, components, shell.
- `references/table-layout.md`: table shape, felt, rail, seats (HUD), board, pot; what layout.ts owns.
- `references/game-assets.md`: cards, chips, avatars; asset rules.
- `references/typography.md`: fonts, sizes, numerals, Korean text.
- `references/motion-guidelines.md`: what moves, how long, reduced motion, sound pairing, performance.
- `references/interaction-guidelines.md`: action bar, sizing, guards, hotkeys, lobby flows, navigation.
- `references/accessibility.md`: contrast, colour vision, targets, screen readers.
- `references/regression-checklist.md`: what to run and look at before shipping.
