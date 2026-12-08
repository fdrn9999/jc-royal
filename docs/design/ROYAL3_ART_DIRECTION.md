# JC-ROYAL 3.0 art direction

**A premium digital poker client: a quiet, matte table that reads at a glance, and a launcher around it.** 2.0 gave
the table materials (a leather rail, a brass bead, a grain tile over the felt). The grain read as noise on a phone and
tired the eye over a session, and the rest of the client stayed a set of web pages. 3.0 takes the texture out, keeps the
shape and the assets, and rebuilds the hierarchy: what the player must read first is the brightest, largest and most
central thing on the screen, and nothing else competes with it.

The rules code must follow are in the project skill `.claude/skills/poker-art-direction/` (SKILL.md and `references/`),
rewritten for 3.0. This page records the reasoning. What changed, file by file, is in `ROYAL3_REDESIGN_REPORT.md`; the
tokens are in `ROYAL3_DESIGN_SYSTEM.md`; the measurements are in `ROYAL3_PERFORMANCE_REPORT.md`.

## References, not sources

PokerStars, GGPoker, WPT Global and WSOP were looked at for *how they behave*, never for how they look:

- the acting seat is found in under a second, from across the table;
- amounts are tabular and do not move the layout as they change;
- the player's own seat and controls are anchored at the bottom;
- the lobby is a list to compare, not a page of promotional cards;
- the app has a fixed frame (navigation, balance, status) and a working area.

No layout, artwork, icon, colour, sound or asset was copied, traced or extracted from any of them. JC-ROYAL keeps the
JC spade and Cinzel wordmark, the ivory card face with the gold-lattice back, the 4-colour deck, the clay chips, the four
named themes, Lucide icons and Pretendard.

## What 3.0 removes

| Removed | Why | Where it was |
|---|---|---|
| Felt grain tile (`felt-texture.webp`, 20.7 KB) and its generator (`tools/make-felt-texture.mjs`) | Speckle at 1–3 px reads as sensor noise on high-DPR phones and shimmers when the table scales | `.jc-felt-cloth`, `FELT_TEXTURE` |
| Blend modes, masks and the vignette layered over the cloth | They existed to carry the grain; without it they only cost paint | `.jc-felt-cloth` |
| Brass bead around the cloth (`.jc-rail-trim`, a metal gradient ring) | A thin bright ring around every table is the "gold border" the brief rules out | `TableScene.tsx`, themes |
| Board tray (a dark rounded box under the community cards) | A box on the felt; the cards are the object | `TableScene.tsx` |
| Dashed "not dealt yet" card slots | Dashes read as UI chrome on a cloth surface; a hairline in the felt's own line colour marks the place | `TableScene.tsx` |
| Conic timer ring round the avatar, re-rendered 4×/s | Thin, hard to read, a React state tick per seat | `Seat.tsx` |
| `backdrop-filter: blur()` everywhere it was used | Glass look, and the most expensive paint the client did on phones | 10 components and the modal backdrop |
| Header link strip from 1280 px | A launcher has a side navigation; a website has a strip | `AppShell.tsx` |
| Lobby card grid | Cards hide the comparison a lobby exists for | `Lobby.tsx` |
| Boxes inside panels (figure tiles, dashed empty boxes, bordered notes) | Box-in-box is the generic dashboard look | `index.css`, `Me.tsx`, `Referral.tsx`, `Presence.tsx` |

Nothing was hidden by lowering an opacity: each layer above is gone from the DOM and the CSS.

## The table

- **Cloth:** one matte colour per theme with a single soft radial light toward the middle (three close stops). No tile,
  no blend, no filter, no mask. A one-pixel inner line where it meets the rail.
- **Rail:** a near-black neutral band per theme with one hairline of light on its top edge and one drop shadow. The
  themes differ by their cloth (royal green, emerald, crimson, sapphire) and a tint in the rail and room, not by metal.
- **Shape:** the same racetrack ellipse. The cloth now reaches to the seats' middles (`FELT_REACH_X/Y` in `layout.ts`),
  so each seat sits on the rail as part of the table instead of floating off it. Seat anchors and all other geometry are
  unchanged, so CueLayer's chip and card paths still land where they did.
- **Middle:** the board without a tray; the pot as a captioned tag (POT over the figure, ivory on dark) above the
  collected chips, bolder than a bet's tag, so the middle reads first; side pots in ivory on a darker tag.
- **Room:** a dark neutral floor with a faint light above the table.

## The seat

One plate, one unit: avatar, name and stack on a solid plate; the status (last action, all-in, sitting out, offline)
on a dark tag directly under it; hole cards above; bet toward the middle.

| State | Treatment |
|---|---|
| To act | Full gold edge, plate lifted 7% toward white, and the turn clock as a 3 px bar along the plate's bottom edge (gold, amber from half time, red in the last quarter), run by one CSS animation |
| Me, not acting | A quieter gold edge (45%) so my seat is found without competing with the actor |
| Folded | Cards gone, plate dimmed (unchanged meaning) |
| All-in | The word in the all-in colour, letter-spaced, no pill |
| Sitting out / offline | Face at 45%, a pause or wifi-off icon plus the word, so it is not colour alone |
| Winner | The existing win treatment (ring, lift, count-up) unchanged |

## The action dock

A neutral dock with a gold hairline on top and the same turn clock along that edge, so the clock is where the eyes
are when it is my turn. Buttons keep their action colours (pinned by the colour-vision tests) on smaller radii. Nothing
in the dock changes size as amounts change (tabular figures, fixed slots).

## The client around the table

- **Frame:** from 1280 px a 14 rem side navigation (logo, six sections with icons) and a top status bar (section name,
  balance, inbox, notifications, presence, language, settings, logout). Below 1280 px the header keeps its strip; below
  640 px a bottom tab bar with icons over one-line labels.
- **Lobby:** one ruled list. On a phone each table is a compact row block (name, players and favourite on one line; what
  it is; blinds and buy-in; the way in). From 1024 px the same rows line up in columns under one heading: favourite,
  table, blinds, buy-in, players (with seat marks), the way in. Facts are words in their tone with a small icon, not a
  pill each. My own seat or place is a gold bar at the row's left, not a gold border round it.
- **Pages:** a panel is a flat surface with a hairline; inside it, figures are a label over a number and lists are rows
  with dividers. No box inside a box.
- **Gold:** the active navigation item's bar, my seat, the actor, a win, the primary call to action and the balance.
  Nowhere as a border on ordinary containers.

## Kept as it was

Card faces and backs, the 4-colour deck, chip art, the logo, all four themes, every sound and the BGM, CueLayer and its
timings (dealing, chip bet and collect, showdown cinematic, win highlight, BIG POT WIN, count-up, fanfare), rabbit hunt,
emoji and chat bubbles, and every feature, hotkey, guard and accessibility mode.
