# JC-ROYAL art direction (2.0)

> **Superseded in part by JC-ROYAL 3.0.** The felt texture, the brass bead and the header-strip-only navigation below
> are gone; see `ROYAL3_ART_DIRECTION.md` and `ROYAL3_DESIGN_SYSTEM.md`. This page is kept as the record of 2.0.

**Restrained luxury, game first.** A dark room and a lit table made of real materials: felt, a leather rail, a brass
bead, card stock and clay chips. Around the table the interface is flat, neutral and dense, and it stays out of the way.
Gold is a signal, not a background colour.

The rules that code changes must follow live in the project skill `.claude/skills/poker-art-direction/` (SKILL.md and
`references/`). This page records the reasoning and what 2.0 actually changed.

## Inspiration, not imitation

The commercial clients named in the brief (GGPoker, PokerStars, WPT Global, ACR) were used only as a benchmark for
*qualities*:

- the table reads first;
- amounts are large and tabular;
- the acting seat is obvious;
- the action row never moves;
- the lobby is a dense list rather than a page of marketing cards.

No layout, artwork, icon, colour scheme or asset was copied, traced or extracted from them. JC-ROYAL keeps its own
identity:

- the JC spade logo and Cinzel wordmark;
- the classic ivory card face and gold-lattice back;
- the four named themes (royal, emerald, crimson, sapphire);
- Pretendard for Korean-first UI text.

## The table (game graphics: light and material allowed)

| Layer | 2.0 treatment | Where |
|---|---|---|
| Room | Theme `--t-bg`: a dark radial with a faint pool of light on the floor under the table (`--t-floor-light`) | `styles.css` themes |
| Rail | Was a flat bright-gold ring. Now a dark padded rail per theme (royal: black leather; emerald: walnut; crimson: oxblood; sapphire: navy). Its top edge catches light, its underside rolls into shadow, and it casts a drop shadow on the floor. | `--t-rail`, `.jc-rail` |
| Bead | A 1.5px line of the theme's metal between rail and cloth. **Removed in 3.0** (`ROYAL3_ART_DIRECTION.md`). | was `.jc-rail-trim`, `--t-trim` |
| Cloth | The theme's felt radial, a self-made grain tile, a soft light above the middle and a vignette toward the rail. **3.0 removed the grain tile, the vignette and the blend layer: the cloth is matte** (`ROYAL3_ART_DIRECTION.md`). | was `.jc-felt-cloth`, `felt-texture.webp` |
| Cards | Classic face unchanged (ivory stock, pinned by test). It gains a contact shadow plus a soft drop, a lighter gloss, a crisp 2px gold ring with a lift for winning cards (was a wide glow), and a gold-lattice back retuned to champagne. | `.jc-card*` |
| Chips | Flat discs became clay chips: six edge spots, an inlay ring, a two-step edge for thickness and a contact shadow, so a stack reads as a stack | `.jc-chip` |
| Seat plates | Solid rounded rectangle (was a translucent pill with backdrop blur). The stack is in ivory (was mint). The avatar is neutral, with the role ring kept. Only my seat, the actor and the winner use gold. | `Seat.tsx` |
| Action bar | The dock is neutral, with a gold top hairline (was a gold border, a glow and a blur). Buttons have a lit top edge plus one shadow. Raise is champagne. Presets are neutral, with gold only when selected. | `ActionBar.tsx` |

The geometry is untouched: `layout.ts` (DIMS, RAIL, RAIL_IN, the seat coordinates), the seat SIZE classes, the card
and chip paths, and the staging timings. Every layer above is paint only (no taps, no room).

## The web UI (flat, neutral, one shadow level)

- **Panels:**
  - flat `ink-800` with a hairline `line` edge (was a gradient with a gold edge);
  - inside a panel: rows and dividers, not filled tiles (lobby room facts, /me sessions and best hand, the refill
    figures, tournament facts and clock, referral counts, notification devices).
- **Headings:**
  - ivory, bold, no letter-spacing (was gradient-clipped gold text);
  - `.jc-gold-text` is now solid gold and kept for the wordmark only.
- **Header:**
  - 56px, opaque (no blur);
  - the active tab is ivory with a gold underline;
  - the balance pill is neutral, with the amount in gold.
- **Mobile tab bar:** opaque, with a safe-area inset.
- **Lobby:**
  - the Academy and tournament promos became one-line rows (two per row from `sm`), so on a 390px phone the filters
    show on the first screen;
  - room cards are flat panels with ruled facts.
- **Labels:** no `uppercase` or tracking on Korean micro labels; 12px `ink-300`/`ink-400`.

## Gold budget

These may use gold:

- logo and wordmark;
- one primary CTA per view;
- the selected tab, filter or preset;
- my seat (name and avatar initials);
- the acting-seat ring and turn pulse;
- wins (winner ring, highlighted cards, victory);
- VIP marks;
- the raise button and the dock's hairline.

Nothing else should.

## Not changed on purpose

- The four themes, the classic card face (and its four-colour option), the logo, the Lucide icons.
- Every SFX/BGM cue, every animation and staging timing, reduced motion, the colour-vision modes and their tested
  contrast pairs.
- Victory and BIG POT WIN colours, which are pinned by `victory.test.ts`.
- The admin console's look: it shares the tokens, so it picks up the retuned gold and flat panels, but none of its
  layouts were edited.
- The Academy's own layouts. They pick up the token changes (flat panels, champagne gold), but none of their
  components were edited.
