# Game assets

## Rules

- Assets are self-made or licensed with a licence that allows redistribution in a web app.
  - "Self-made" means generated in this repo by a script, or drawn by hand.
  - Record every file in `docs/design/ASSET_INVENTORY.md`: path, what it is, how it was made, licence, size.
- Never copy, trace or extract art from GGPoker, PokerStars, WPT Global, WSOP, ACR or any other client.
- Draw shape and light in CSS (chips, rails, card faces).
- Use no raster textures: the felt is a solid colour.
  - The 2.0 felt tile (`felt-texture.webp`) and its generator were removed in 3.0.
- Raster images are for content only (avatars, the logo), as WebP, imported through `@jc/ui` so Vite hashes them.

## Folders

`packages/ui/assets/` holds the shipped assets (the logo). New categories go in subfolders when they exist; do not create empty ones. Candidate categories: tables, cards, chips, dealers, avatars, effects, trophies, hud.

## Cards (`packages/ui/src/poker/cards.tsx`, `.jc-card*`)

**Keep the classic face:**
- ivory stock (`#fffdf7 → #f3ecdc`), pinned by the colour-vision test
- Cinzel rank and suit glyph
- the four-colour deck option
- the gold-lattice back with the logo

**Allowed changes:**
- shadows (one contact shadow)
- the highlight (crisp ring plus lift, no wide glow)
- the fold dim
- hole and board card sizes (through DIMS)

A new face style is an option next to classic, never a replacement.

## Chips (`ChipStack`, `.jc-chip`)

**Keep the drawing:**
- base colour per tier (`--chip-tN-base/face`)
- edge spots
- inlay ring
- contact shadow

The amount is always written next to the stack, in a label that is easier to read than the chips; the chip drawing never rounds or hides it.
