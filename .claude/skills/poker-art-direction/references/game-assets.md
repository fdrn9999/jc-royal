# Game assets

## Rules

- Self-made (generated in this repo by a script or by hand) or licensed with a licence that allows redistribution in
  a web app. Record every file in `docs/design/ASSET_INVENTORY.md`: path, what it is, how it was made, licence, size.
- Never copy, trace or extract art from GGPoker, PokerStars, WPT Global, ACR or any other client.
- Prefer CSS for anything that is shape and light (chips, rails, card faces). Use raster only for texture.
- WebP, small tiles (≤ 32 KB each), served from `packages/ui/assets` and imported through `@jc/ui` so Vite hashes them.

## Folders

`packages/ui/assets/` holds the shipped ones (logo, felt texture). New categories (tables, cards, chips, dealers,
avatars, effects, trophies, hud) go in subfolders when they exist; do not create empty ones.

## Cards (`packages/ui/src/poker/cards.tsx`, `.jc-card*`)

Keep the classic face: ivory stock (`#fffdf7 → #f3ecdc`, pinned by the colour-vision test), Cinzel rank, suit glyph,
four-colour deck option, the gold-lattice back with the logo. Allowed: shadows (contact + soft drop), the highlight
(crisp gold ring + lift, no wide glow), the fold dim, hole vs board size. A new face style is an option next to
classic, never a replacement.

## Chips (`ChipStack`, `.jc-chip`)

Clay chip: base colour per tier (`--chip-tN-base/face`), six edge spots, an inlay ring, an edge for thickness, a
contact shadow. The amount is always written next to the stack; the chip drawing never rounds or hides it.

## Textures

`felt-texture.webp`: 128×128 tile of alpha specks with a faint 45° twill (about 21 KB), made by
`tools/make-felt-texture.mjs` from a seeded random source (canvas in Chrome, no photo, no third-party art). Owned by
the project. Transparent between the specks, so one tile serves all four themes; it repeats within the tile, so it
tiles without seams. Rerun the script to regenerate it; do not hand-edit the WebP.
