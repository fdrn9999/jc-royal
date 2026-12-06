# JC-ROYAL 2.0 — UI redesign report

Branch `feat/royal-2-client-ui`. Companion pages: `UI_AUDIT.md` (baseline findings), `DESIGN_SYSTEM.md`,
`ART_DIRECTION.md`, `ASSET_INVENTORY.md`. Rules for future changes: `.claude/skills/poker-art-direction/`.

Every number below was measured in this work. Nothing on this page was estimated. Where something was not checked, the
page says so.

## 1. Base

`main` at `2e7e394` (Merge pull request #73). The branch was cut from `origin/main` at that commit.

## 2. Skills and tools: what was installed, and what was not run

| Item | Result |
|---|---|
| `frontend-design` (claude-plugins-official) | Already installed at user scope (v1.1.1, `f8c5e7a`). Not installed a second time. |
| `ui-ux-pro-max` | Installed with `npx skills add nextlevelbuilder/ui-ux-pro-max-skill` into `.claude/skills/ui-ux-pro-max` (commit `10c9400`, MIT). Its scripts were reviewed: they import only `os`, and there are no hooks. The installer's security panel showed: Gen safe, Socket 1 alert, Snyk low risk. |
| `impeccable` | Installed with `npx skills add pbakaus/impeccable` into `.claude/skills/impeccable` (commit `2c8eadf`, v4.13.1, Apache-2.0). The installer's panel showed Snyk CRITICAL (3 issues) and Socket WARN (`gptAnomaly`). Its launcher downloads a native engine, so **the launcher was not run**. Its playbooks were read and applied by hand. |
| Playwright plugin | Enabled at project scope in `.claude/settings.json`; its MCP server needs a session restart. The repo's own Playwright (`tests/`) was used for every browser check instead. |
| `skills-lock.json` | Written by the skills CLI. It pins the two external skills, so they can be restored. Their folders (6.4 MB) are not committed, nor is `.claude/settings.json`. |

## 3. Failures and limits

- **Impeccable launcher:** not run, on purpose (see §2). The brief says not to allow external skills' auto-run scripts
  blindly.
- **Listening:** sound was verified at the event level only (which cue fires, how often, and whether it stops). No
  audio output was available here, so **no SFX or BGM was listened to by ear.**
- **Rendering:** frame rate (FPS) was not measured. GPU and paint profiling were not run.
- **Environment issues (fixed):**
  - The Windows console code page (cp949) broke Python's UTF-8 output; fixed with `PYTHONIOENCODING=utf-8`.
  - `wrangler dev` kept serving the previous build's `index-*.js` as `text/html` after a rebuild. The e2e server was
    restarted after every build.
- **The first "after" capture stopped:**
  - Symptom: it timed out waiting for the buy-in dialog's confirm button.
  - Test: the server wipes its D1/DO state on start, so a fresh server is a clean rerun. Restarted, the full capture
    passed (51/51).
  - Rejected: a regression from the last edit, which only changed four label classes in `Tournaments.tsx`.
  - Not proven: whether the cause was leftover state from the long-lived server (most likely) or a one-off timing
    miss.

## 4. Skills used

| Skill | How it was used |
|---|---|
| `poker-art-direction` (project skill, written in this change) | Rules for every visual change: gold budget, table materials, HUD, action bar, motion, a11y, and a regression checklist. `CLAUDE.md` points to it. Where it and the generic design skills disagree, it wins. |
| `impeccable` | `SKILL.md`, `reference/audit.md` and `reference/craft-floor.md` were followed by hand: the audit scoring and its bans (gradient text, glow, nested cards). |
| `frontend-design`, `ui-ux-pro-max` | Available. Their guidance was not used beyond what the project skill already covers. The `ui-ux-pro-max` search script was not run. |
| `codex:rescue` | An independent review of the diff (§15). |

## 5. Problems found (baseline audit)

The full list is in `UI_AUDIT.md`. Score: 14/20, "good, with design-system and art-direction issues".

| Main finding | Severity |
|---|---|
| One saturated gold on every surface: panel edges, headings, buttons, tabs, the rail, the dock | P1 |
| Gradient-clipped heading text | P1 |
| A flat bright-gold rail, a smooth felt and no light | P1 |
| Icon-tile promo cards, nested filled boxes, and pills everywhere | P1 |
| A glowing, blurred action dock | P1 |
| The seat HUD had three unrelated accents | P2 |
| The lobby was sparse | P2 |
| Uppercase and tracked Korean micro labels | P2 |
| Flat chips | P3 |
| A wide glow on winning cards | P3 |

## 6. Direction

**Restrained luxury, game first.** Material and light belong to the table only: felt, a leather rail, a brass bead,
card stock and clay chips. The web UI around it is flat and neutral, and gold signals only what matters.

Commercial clients were a benchmark for *qualities*, not a source. No layout, artwork, icon or asset was copied.
Details: `ART_DIRECTION.md`.

## 7. Changed files

- **Tracked:** 20 files, +276 / −195.
  - `packages/ui/src/styles.css` (tokens, themes, rail/felt/card/chip classes, panels).
  - `packages/ui/src/components/primitives.tsx` (Button, Panel, Field, Tabs, Modal, Stat, Empty).
  - Table: `apps/web/src/game/{TableScene,Seat,ActionBar}.tsx`.
  - Shell and lobby: `apps/web/src/components/{AppShell,QuickPlay}.tsx`, `apps/web/src/pages/Lobby.tsx`.
  - Other screens (headings, ruled rows):
    - `pages/{Board,Friends,Hands,Me,Messages,Notifications,Players,Tournaments}.tsx`;
    - `components/{Refill,Referral,NotificationSettings}.tsx`.
  - `.gitignore`: one line for `tests/visual/out-royal2/`.
- **New:**
  - `packages/ui/assets/felt-texture.webp`, made by `tools/make-felt-texture.mjs`.
  - `tests/visual/capture-royal2.mjs`: screenshots and metrics at 10 viewports.
  - `docs/design/*.md`: this page and four others.
  - `.claude/skills/poker-art-direction/` (`SKILL.md` and 8 references), `CLAUDE.md`, `skills-lock.json`.
- **Untouched** (`git diff` is empty):
  - `packages/poker-engine`, `packages/audio`, `apps/api`, `apps/game-worker`;
  - `apps/admin` (source);
  - `apps/web/src/game/layout.ts`, `packages/ui/src/icons.tsx`;
  - the trust badge components.

## 8. Before and after

The screenshots are regenerated, not committed:

```
node tests/e2e/server.mjs   # fresh local stack
node tests/visual/capture-royal2.mjs before|after
# output: tests/visual/out-royal2/<label>/
```

Both runs give 51 shots:
- lobby at 10 viewports, table9 at 6;
- table6 at 4 desktop sizes, plus the raise panel, flop/turn/river/result, 3 more themes and the four-colour deck;
- table2;
- 14 other pages, plus guest login/register/trust.

| Area | Before | After |
|---|---|---|
| Table rail | Flat bright-gold ring | Dark padded rail per theme (royal: leather; emerald: walnut; crimson: oxblood; sapphire: navy), with a lit top edge, a metal bead and a floor shadow |
| Felt | Smooth radial | The same radial plus a self-made grain tile, a light pool and a vignette |
| Cards | Wide gold glow on winners | Crisp 2px ring with a lift; contact shadow; face unchanged |
| Chips | Flat discs | Clay chips with edge spots, an inlay and a two-step rim |
| Seat plate | Translucent pill with blur; mint stack; teal bot line | Solid plate; ivory stack; neutral avatar; gold only for me, the actor and the winner |
| Action dock | Gold border, glow, blur | Neutral dock with a gold hairline; neutral presets, gold when selected |
| Web panels | Gradient with a gold edge; gold tracked titles | Flat `ink-800` with a hairline edge; ivory titles; rows instead of nested tiles |
| Lobby (390×844) | Two promo cards fill 38% of the first screen; filters below the fold | One-line promo rows; filters on the first screen |

Measured by the capture script (`summary.json`, same server and data before and after):

| Metric | Before | After |
|---|---|---|
| Horizontal overflow, 20 measured screens | none | none |
| Lobby CLS, desktop / phone | 0.004 / 0.025 | 0.004 / 0 |
| Table6 CLS (desktop) / table9 CLS (phone) | 0.032 / 0.001 | 0.035 / 0.001 |
| Lobby tap targets on the first screen, 1366 / 390 / 320 | 36 / 29 / 16 | 45 / 30 / 20 |
| Tap targets under 24px, lobby / table | 0 / 2 | 0 / 2 (the same two bot-level buttons, §13) |
| Console errors | 9 × anonymous `/api/me` 401 | the same 9 |

## 9. Assets and licences

One asset was added: `felt-texture.webp`.
- 128×128, 20,734 bytes.
- Generated from seeded noise by `tools/make-felt-texture.mjs`.
- Project-owned (MIT).

None were removed, and nothing was downloaded or extracted from any commercial poker client. The full inventory is in
`ASSET_INVENTORY.md`. It also records a gap that predates this change: the source of `sfx/table/*.mp3` and
`music/tournament.mp3` is not recorded in the repo.

## 10. What was kept

- **Icons:** the Lucide icon set, with no icon replaced.
- **Cards:** the classic card face (colours pinned by `color-vision.test.ts`) and the four-colour deck.
- **Themes:** all four table themes (royal, emerald, crimson, sapphire), retuned but not removed.
- **Sound:** every SFX and BGM file and cue. The audio code is unchanged.
- **Engine:** the poker engine, the API and the game worker are unchanged.
- **Geometry:** seat coordinates and table geometry (`layout.ts` DIMS, RAIL, RAIL_IN) and the seat SIZE classes.
- **Actions:** legal actions, the min-raise, misclick guards, pre-actions and hotkeys. These are logic-free class
  changes, covered by the `action-bar`, `action-safety` and `pre-action` tests.
- **Accessibility:** colour-vision modes and their tested contrast pairs, reduced motion, and the victory colours.
- **Admin:** layouts untouched. Admin picks up the shared tokens (champagne gold, flat panels).
- **Trust badges:** unchanged and honest.
  - OpenSSF Best Practices project 17462 was re-checked live on bestpractices.dev for this report: `badge_level`
    `passing`, 100%, repo `fdrn9999/jc-royal`.
  - The `/trust` page says Provably Fair is not offered, and no such badge is shown.

## 11. Regression

| Check | Result |
|---|---|
| `pnpm typecheck` | pass (all workspaces) |
| `pnpm test` | pass: web 914, api 273, game-worker 164, poker-engine 172, admin 89 (1,612 tests) |
| `pnpm build` | pass. The admin build prints Vite's "chunk larger than 500 kB" warning for its own `index` chunk; admin source is untouched. |
| `pnpm check:bundle` | pass, entry 664 KB (limit 666 KB; the base is also 664 KB) |
| `pnpm test:e2e` | pass: 285/285 (desktop and mobile projects, 1 worker, 2.3 h), no retries or flaky tests |
| Targeted suites during the work | sound and motion 27/27; lobby, navigation and screens 36/36; color-vision, action-bar, action-safety and pre-action 103/103 |

## 12. Performance (measured only)

| Measure | Before | After |
|---|---|---|
| Entry JS, the bundle guard's sum | 664 KB | 664 KB |
| Web CSS, raw / gzip | 117,998 / 21,404 B | 121,001 / 21,962 B |
| New image | — | felt tile, 20,734 B, loaded once and tiled |
| `apps/web/dist` total | 14,231,151 B | 14,254,483 B |
| CLS | §8 | §8 |

**Removed work:**
- `backdrop-blur` on every seat plate, the action dock, the header and the mobile tab bar;
- the dock's glow shadow;
- the wide card glow.

FPS and paint cost were **not measured**, so no speed-up is claimed. All new table paint (rail, felt layers, chip
rims) is static. No new animation was added.

## 13. Mobile and accessibility

- **Viewports:** 10, from 320×568 to 2560×1440, including landscape 844×390. No horizontal overflow on any measured
  screen.
- **Targets:**
  - game buttons stay 44px or larger;
  - lobby: 0 targets under 24px.
  - table: the two targets under 24px are the bot level-and-style text buttons (`bot-level-N`, 15–17px tall). They
    open the same bot card as the seat's avatar button (`seat-pick-N`, 24px or larger), so WCAG 2.5.8's
    equivalent-control exception applies. They were left as they were, because their height is part of the seat plate
    that `layout.ts` measures. The baseline had the same two.
- **Contrast:**
  - Micro labels moved from `ink-400` (3.01:1 on `ink-800`) to `ink-300` (5.80:1): lobby facts, `/me`, refill,
    tournament card and clock, referral counts.
  - Raise button text: 11.33:1 and 7.32:1.
  - Colour-vision pairs: still pinned by tests.
- **Labels:** uppercase and letter-spacing removed from Korean micro labels.
- **Unchanged:** focus rings (gold-400 outline), reduced motion, and screen-reader labels.

## 14. Follow-ups (not done here)

1. **`text-gold-200`** is used 18 times on `main` (web: `Inbox`, `HandReplay`, `Seat` show-card button,
   `StrategyPanel` ×2, `Friends` ×2; admin: 11). There is no `gold-200` token, so these render in the inherited colour.
   Either add the token or replace the class. Both change the admin's look, which needs its own review.
2. Record the source and licence of `packages/audio/src/sfx/table/*.mp3` and `music/tournament.mp3` in
   `THIRD_PARTY_NOTICES.md`.
3. Give the bot level line a 24px hit area without changing the plate's measured height.
4. Remaining small gold or uppercase spots, outside this change's scope:
   - the result panel's uppercase labels;
   - the time-bank gold pill;
   - the sizing toggle's gold border;
   - the teal bot icon in `MemberName`.
5. Listen to every SFX and the BGM on real devices, and measure FPS on a low-end phone.
6. Apply the same design rules to the admin console's layouts.

## 15. Codex review and residual risks

An independent Codex pass over the working-tree diff found no critical or high-severity bugs. It confirmed that seat
sizing, game rules and action logic are unchanged, and it ran 248 targeted tests. It raised three issues, all fixed:

| Finding | Check | Fix |
|---|---|---|
| P2: `text-gold-200` used by the new balance pill and the selected preset; no such token | The compiled CSS has no `.text-gold-200` rule, and the lobby shot showed the balance in white. Rejected causes: a Tailwind default palette (v4 has no `gold`) and another stylesheet. | Both use `text-gold-300`. The built CSS has `.text-gold-300{color:var(--color-gold-300)}` (`#eedcae`), and the after shots show both in champagne. |
| P3: the capture's turn-street shot overwrote the "my turn" shot | Same file name in two steps | Street shots renamed `table6-street-<street>-…` |
| P3: the audit blamed the D/SB/BB badges for the small targets | The capture now records each small target by test id: it is `bot-level-N` | `UI_AUDIT.md` and §13 corrected |

**Residual risks:**
- the champagne gold retune also reaches the admin console through the shared tokens;
- the table's look on low-end GPUs was not measured (FPS not measured);
- sound was not listened to (§3).
