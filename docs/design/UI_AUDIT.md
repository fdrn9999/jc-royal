# UI audit — JC-ROYAL 2.0 baseline

Base: `main` at `2e7e394` (Merge #73). Method: the Impeccable `audit` and `critique` playbooks
(`.claude/skills/impeccable/reference/audit.md`, `craft-floor.md`), applied by hand. Its native launcher was **not** run,
see `UI_REDESIGN_REPORT.md` §2. Evidence: 51 screenshots from `node tests/visual/capture-royal2.mjs before` against the
e2e server (real workerd, the built web app, bot tables). They cover 10 viewports from 320×568 to 2560×1440, all four
table themes, four-colour deck, the raise panel, flop/turn/river/result, and 14 pages. The screenshots are not committed
(`tests/visual/out-royal2/` is ignored); rerun the script to regenerate them.

## Measured on the baseline (summary.json)

| Check | Result |
|---|---|
| Horizontal overflow, every captured screen | none |
| Visible tap targets under 24px (buttons, links, inputs, selects) | lobby 0. Table 2: the bot level-and-style line under each bot's name (`bot-level-N`), a text button 15–17px tall. It opens the same bot card as the seat's avatar button (`seat-pick-N`, which is 24px or larger), so WCAG 2.5.8's equivalent-control exception applies. It is left as is because its height is part of the seat plate that `layout.ts` measures. (An earlier draft of this table named the D/SB/BB badges. Those are spans, not counted; the capture now records each small target by test id.) |
| CLS (layout-shift sum, not user-caused) | lobby 0.004 desktop / 0.025 phone; table 0.032 desktop, 0.001 phone |
| Console errors | only `401` from the anonymous `/api/me` probe on guest pages (expected) |

## Scores (0–4)

| Dimension | Score | Why |
|---|---|---|
| Accessibility | 3 | Labelled controls, 44px game targets, colour-vision modes with tested pairs, reduced motion. Small 9–11px HUD text and `uppercase tracking-wider` micro labels lower it. |
| Performance | 3 | Glows already animate opacity only; layouts cached. `backdrop-blur` on every seat plate and on the action dock costs on phones for no visible gain over the opaque felt. |
| Theming | 2 | Four table themes and colour-vision tokens are solid, but the web UI reuses one saturated gold (`#d4af37`) for borders, headings, CTAs, tabs, inputs' focus, chips and the rail, so nothing stands out. |
| Responsive | 3 | No overflow at any size, table layout engine is thorough. Phone lobby spends the first screen on two promo cards; the room list starts below the fold. |
| Implementation integrity | 3 | Tokens exist (`@theme`, `--t-*`, `--act-*`, chip tiers), but component classes hard-code `#9fd8b6`, `#f0a0a2`, gold alpha mixes, and gradient strings. |

**Total 14/20 — Good; the issues are design-system consistency and art direction, not breakage.**

## Findings

### P1 — art direction (the "AI-generated site" feel)

1. **Gold everywhere.** `.jc-panel` has a gold border. So do `Panel` titles in gold, the gold button variant with a gold
   glow shadow, `.jc-gold-text` gradient headings ("테이블 로비"), gold filter pills, gold quick-play seat chips, a
   gold-glow action dock, the gold slider and the gold rail. With gold on every surface, it no longer marks the call to
   action, the selected state or the win. (`packages/ui/src/styles.css` `.jc-panel`, `.jc-gold-text`;
   `components/primitives.tsx` `variants.gold`, `Panel`.)
2. **Gradient text** on headings and the wordmark (`.jc-gold-text`, `background-clip: text`), which craft-floor bans.
3. **The table's rail is a flat bright-gold ring.** `--t-rail` is a 160° gradient through `#c9a227`. Up close it reads
   as a yellow stroke, not a padded rail. There is no leather or wood, no top light and no felt texture: the felt is a
   smooth radial gradient. Seats float on black with no floor or light under the table.
4. **Repeated rounded cards with an icon tile.** The lobby opens with two full-width banner cards (Academy, free
   tournament), each with an icon square, a title, a sub-line and a link. On a 390px phone they take 38% of the first
   screen before the lobby title.
5. **Nested cards.** Lobby room cards hold two inner filled boxes (blinds / buy-in). `/me` has a stat card row, then a
   panel with three inner filled boxes, then an inner bordered message box.
6. **Pills for everything.** Filter chips, tabs, seat plates, badges, the seat's all-in tag and the show-card buttons are
   all pills. Pills belong on small toggles only; the seat plate and the room tags read as SaaS chips.
7. **Action dock glows.** `border-gold-400/60` plus `shadow-[0_0_14px_rgba(230,197,107,0.22)]` and `backdrop-blur-md`
   around the buttons. The live state is already shown by the buttons themselves.

### P2 — information and hierarchy

8. **Seat HUD.** The stack is mint (`#9fd8b6`) in mono, the bot level line teal, the action line its own colour: three
   unrelated accents under a gold-bordered pill. The acting seat is marked only by a gold border (other players) or a
   breathing glow (me). Folded seats drop to 55% opacity, which is good.
9. **Lobby density.** On desktop, three room cards per row hold six facts. A commercial lobby lists 10+ rooms per screen
   with blinds, buy-in, players and status in fixed columns.
10. **Typography.** Micro labels use `uppercase tracking-wider` at 10px. In Korean the uppercase does nothing, and the
    tracking only spreads the glyphs. Panel titles use `tracking-[0.06em]` gold.

### P3 — polish

11. Chips are flat discs (a conic edge with no thickness), so a stack does not read as a stack.
12. Card highlight is a gold ring plus an 18px glow. A crisp ring with a short lift reads better at small sizes.
13. `.jc-divider` and `.jc-range` use gold gradients.

## What is already right (keep)

- Table layout engine (`layout.ts`): no overlaps or offscreen controls at any of the 10 viewports.
- Staging and cue system, opacity-only glows, reduced-motion handling, colour-vision modes and their tests.
- Lucide icon set, PlayingCard component and its four-colour deck, the four table themes, the time bank, rabbit hunt slot.
- Honest trust badges (OpenSSF passing is real: project 17462; no Provably Fair claim).
