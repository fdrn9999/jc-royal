# JC-ROYAL 3.0 performance report

What the 3.0 client redesign costs and saves in the browser, measured against `main` before it. Every number here
was measured as described; nothing is estimated. What was not measured is listed at the end.

## Method

- **Builds.** Before: `main` at `a0b8665`, built in a separate worktree. After: `feat/royal-3-client-redesign`, built
  from this branch. Both are the production build (`pnpm build`), served by the local e2e server
  (`node tests/e2e/server.mjs`: seeded bot tables, never production).
- **Machine.** One Windows 11 laptop (AMD Ryzen 7 6800HS, 16 GB), Chrome 158.0.8127.108 driven by Playwright. Before
  and after ran one after the other in the same session, nothing else measured at the same time.
- **Script.** `tests/visual/perf-royal3.mjs` (in this branch). Every scenario runs three times (eight for the second
  live-desktop comparison) and the median of each figure is reported; the per-run figures are in the JSON the script
  writes (`tests/visual/out-royal3/<label>/perf.json`, git-ignored).
- **Code measured.** The three-run sets were taken before two last changes from review: the turn bar's start when the
  device clock is behind the server's (`timerGone` in `Seat.tsx`), and the script's wait for the fold confirmation
  between runs. Neither touches a measured window: the local server and the browser share one clock, so the bar
  starts where it did, and the confirmation is handled after a window ends. The eight-run live-desktop sets are of the
  code before one later fix: the action bar's top padding went back to `main`'s (2 px less, a static size, no
  animation; see the redesign report's Verification). Nothing was measured again after it.
- **Scenarios.**

| Scenario | Screen | CPU | What happens |
|---|---|---|---|
| `live-desktop` | 1440×900 @1x | as is | Seated at a 6-seat bot table, 20 s of play; the script checks or calls when asked to act |
| `live-phone` | 390×844 @3x, touch | 4× slower | The same at a 9-seat bot table |
| `turn-desktop` | 1440×900 @1x | as is | 10 s of my own turn with no input (the bots wait): only the turn clock and my seat's glow move |
| `turn-phone` | 390×844 @3x, touch | 4× slower | The same at the 9-seat table |
| `resize` | 1440×900 → five other window sizes, three times | as is | The seated table re-laid out at each size |

- **Figures.** From a `requestAnimationFrame` counter (on unless `RAF=0`, which leaves the FPS fields empty): mean
  FPS, 95th-percentile and longest frame, frames over 33 ms.
  From the page: long tasks (count, total ms), CLS over the window, JS heap after it. From a Chrome trace of the
  window: time in style recalculation (and the number of recalcs), layout, pre-paint, paint (and the number of paints),
  layerize and raster, in ms summed over the window.

The live windows depend on what the bots do in that hand (a big pot's win animation, a showdown, or neither), so their
rendering figures vary from run to run more than the turn and resize windows do; the per-run spread is given where it
matters.

## Frame timing

With the frame counter (`node tests/visual/perf-royal3.mjs <label>`). Medians of three runs, before → after.

| Scenario | FPS | p95 frame | longest frame | frames > 33 ms | long tasks | CLS | JS heap |
|---|---|---|---|---|---|---|---|
| `live-desktop` | 56.6 → 56.7 | 18.3 → 18.3 ms | 19.4 → 19.2 ms | 0 → 0 | 0 → 0 | 0.001 → 0.001 | 10.6 → 10.9 MB |
| `live-phone` | 55.7 → 55.3 | 18.2 → 18.6 ms | 53.7 → 70.9 ms | 13 → 17 | 1 (53 ms) → 2 (100 ms) | 0.004 → 0.004 | 10.6 → 10.4 MB |
| `turn-desktop` | 56.4 → 56.5 | 18.4 → 18.4 ms | 19.2 → 19.3 ms | 0 → 0 | 0 → 0 | 0 → 0 | 17.9 → 17.9 MB |
| `turn-phone` | 56.0 → 56.0 | 18.6 → 18.6 ms | 19.6 → 19.2 ms | 0 → 0 | 0 → 0 | 0 → 0 | 18.9 → 19.3 MB |
| `resize` | 56.7 → 56.7 | 18.3 → 18.2 ms | 19.5 → 19.0 ms | 0 → 0 | 0 → 0 | 0 → 0 | 9.9 → 10.0 MB |

About 57 FPS is the ceiling of this setup (the counter's own timing on this machine), reached by both builds in every
scenario but the throttled live phone. On the live phone the slow frames and long tasks come with the hand's own
events (dealing, the showdown, a win), which differ between runs: before, the three runs had 21, 13 and 13 frames over
33 ms, longest frames of 71.3, 53.7 and 51.9 ms and long tasks of 3 (176 ms), 0 and 1 (53 ms); after, 21, 13 and 17
frames over 33 ms, longest frames of 70.9, 52.9 and 71.4 ms and long tasks of 2 (100 ms), 2 (117 ms) and 1 (53 ms).
The two builds overlap run for run; the medians above should not be read as a change either way. Neither build drops
frames on its own turn or when the window is resized, and no layout shift was added.

## Rendering work

### With the frame counter

Same runs. Milliseconds of main-thread work summed over the window, before → after.

| Scenario | style recalc (count) | layout | pre-paint | paint (count) | layerize | raster |
|---|---|---|---|---|---|---|
| `live-desktop` | 310.2 (834) → 360.6 (1164) | 38.3 → 48.3 | 49.6 → 87.8 | 40.4 (648) → 37.9 (576) | 45.8 → 36.7 | 54.9 → 54.8 |
| `live-phone` | 778.7 (482) → 1659.9 (1129) | 125.9 → 218.4 | 161.2 → 368.0 | 161.1 (476) → 186.5 (558) | 145.5 → 162.6 | 36.2 → 42.3 |
| `turn-desktop` | 36.4 (565) → 65.0 (567) | 2.6 → 2.7 | 10.2 → 50.0 | 6.1 (90) → 0.8 (20) | 3.8 → 1.9 | 2.5 → 0.7 |
| `turn-phone` | 152.3 (561) → 237.1 (562) | 11.3 → 11.4 | 45.9 → 180.7 | 25.6 (90) → 3.1 (20) | 18.5 → 8.8 | 2.5 → 0.7 |
| `resize` | 143.1 (261) → 145.2 (305) | 172.9 → 179.6 | 33.1 → 42.6 | 69.9 (631) → 64.7 (558) | 19.9 → 19.1 | 43.6 → 40.4 |

Per-run style recalc on the live phone: before 1582.4, 778.7 and 705.4 ms; after 1666.0, 1092.7 and 1659.9 ms.

What these say:

- **Paint is down.** On my turn the table paints 20 times in 10 s instead of 90, and paint, layerize and raster time
  fall to a fraction: the old turn clock was a conic ring re-rendered by React four times a second on every acting
  seat, so each tick repainted it; the new one is a bar moved by a compositor transform. In live play the desktop
  paints less (median 648 → 576); the phone's live runs vary too much to tell (paints before 676, 469 and 476; after
  558, 340 and 564).
- **Style recalc and pre-paint are up while the counter runs.** The counter's `requestAnimationFrame` loop makes the
  page draw on the main thread at every vsync, and in each of those frames the browser samples every running CSS
  animation again, compositor ones included. The new turn bar runs for the whole of every turn (on the acting seat,
  and on my dock on my turn), so under the counter it is sampled at every frame: about 0.05 ms of style and 0.07 ms
  of pre-paint a frame on the desktop (`turn-desktop`: +28.6 ms and +39.8 ms over 567 frames). The ring it replaced
  did not animate, so it cost nothing in frames drawn for other reasons, but repainted four times a second instead.
- A counter of this kind is itself the load it reports on: it keeps the main thread drawing frames the page would not
  draw. So the rendering work is measured again below without it, and that is the comparison to read.

### Without the frame counter

`RAF=0 node tests/visual/perf-royal3.mjs <label>`: the same scenarios with the counter's loop off, so the trace shows
only what the page itself asks of the main thread (no FPS figures here: there is nothing counting frames). Medians of
three runs, before → after.

| Scenario | style recalc (count) | layout | pre-paint | paint (count) | layerize | raster | long tasks | JS heap |
|---|---|---|---|---|---|---|---|---|
| `live-desktop` | 170.2 (393) → 320.5 (503) | 41.9 → 55.5 | 29.9 → 47.7 | 44.4 (629) → 44.5 (667) | 38.1 → 42.3 | 58.9 → 57.5 | 0 → 0 | 12.2 → 10.9 MB |
| `live-phone` | 994.4 (380) → 1340.0 (436) | 189.5 → 268.8 | 136.8 → 187.8 | 191.7 (588) → 198.9 (596) | 157.8 → 178.8 | 41.7 → 45.8 | 1 (50 ms) → 2 (120 ms) | 10.3 → 10.3 MB |
| `turn-desktop` | 7.6 (72) → 3.9 (41) | 2.9 → 2.7 | 2.3 → 3.0 | 6.5 (90) → 0.8 (20) | 3.0 → 0.8 | 2.8 → 0.7 | 0 → 0 | 18.3 → 17.6 MB |
| `turn-phone` | 39.6 (72) → 22.6 (46) | 10.7 → 11.1 | 9.7 → 15.0 | 25.3 (90) → 4.0 (20) | 12.7 → 4.7 | 2.1 → 0.7 | 0 → 0 | 18.8 → 18.5 MB |
| `resize` | 149.8 (183) → 146.9 (197) | 194.4 → 203.5 | 34.1 → 37.2 | 73.2 (618) → 69.7 (585) | 19.8 → 21.3 | 45.6 → 43.5 | 0 → 0 | 9.5 → 10.2 MB |

CLS: 0.002 → 0.001 (`live-desktop`), 0.005 → 0.005 (`live-phone`), 0 in the others.

Per-run style recalc: `live-desktop` before 170.2, 250.8 and 127.0 ms, after 320.5, 290.8 and 355.8 ms; `live-phone`
before 1630.9, 440.8 and 994.4 ms, after 1687.4, 1340.0 and 913.4 ms.

Three runs did not settle the live desktop (the two sets did not overlap), so it was run again eight times per build,
the final code of this branch against the same `main` build, one build after the other with a fresh server each
(`RUNS=8 ONLY=live-desktop RAF=0`). Medians of eight, with the lowest and highest run:

| | before | after |
|---|---|---|
| style recalc | 284.1 ms (163.4–298.5), 475.5 recalcs | 271.5 ms (185.3–306.5), 426.5 recalcs |
| layout | 42.2 ms (34.8–51.6) | 48.0 ms (28.5–58.5) |
| pre-paint | 37.7 ms (29.0–41.5) | 39.4 ms (34.5–47.5) |
| paint | 45.5 ms (39.9–47.6), 668.5 paints | 37.6 ms (25.2–45.3), 595.5 paints |
| layerize | 45.3 ms (37.5–46.4) | 36.2 ms (31.0–42.0) |
| raster | 57.3 ms (55.4–59.9) | 55.9 ms (12.1–58.4) |
| long tasks | 0 in every run | 0 in every run |
| CLS | 0.001 | 0.001 |
| JS heap | 10.5 MB | 10.6 MB |

`main`'s three earlier runs (127.0–250.8 ms of style) were its quieter hands; over eight, its runs reach the
branch's. A trace with Chrome's invalidation tracking (two live windows per build) shows where each build's style work
comes from: on the branch the turn bar's fill is the most frequent "Animation" invalidation (the fill is sampled in
frames drawn for other reasons); on `main` the ring's inline style, rewritten by React four times a second, takes its
place. In both, the showdown and the dealing animations make up most of the rest, and how much of them a window
holds decides its total.

What these say, without the counter:

- **My turn costs less.** Style work halves (desktop 7.6 → 3.9 ms, phone 39.6 → 22.6 ms over 10 s) and the table
  paints 20 times instead of 90, with paint, layerize and raster down to a fraction. The bar is no longer sampled at
  every vsync once nothing else draws frames: the counter's cost above was the counter's.
- **Live play costs about the same.** On the desktop, over eight runs each, style recalc, layout and pre-paint overlap
  run for run; paint, the number of paints and layerize are lower on the branch in most runs. On the throttled phone
  the three runs of each build overlap (style 440.8–1630.9 ms before, 913.4–1687.4 ms after) and the medians should
  not be read as a change either way; it was not re-run eight times.
- **Resize costs the same** (every figure within a few percent).
- **No layout shift was added** and no long task was added on the desktop; on the throttled phone both builds have one
  or two long tasks per live window, at the hand's own events.

## A regression found and fixed while measuring

The first measured version of the turn bar ran three animations on each bar: the shrinking fill, and two colour layers
(`::before`, `::after`) that faded in at half time and for the last quarter. Its numbers, against the same `main`
figures:

| Scenario | style recalc | pre-paint |
|---|---|---|
| `live-desktop` | 486.0 ms (main 310.2) | 90.8 ms (main 49.6) |
| `live-phone` | 2092.4 ms (main 778.7) | 343.5 ms (main 161.2) |

A trace with Chrome's invalidation tracking named the bar's fill and its two layers as the most frequent
style invalidations ("Animation"), none of which `main` had; DOM size was about the same in both builds (412–447
elements), so the extra work was the animations, not more elements. The colour is now an attribute (`data-phase`)
the page sets at most twice a turn from the same start time (`timerPhase` in `Seat.tsx`, unit-tested in
`apps/web/test/turn-bar.test.ts`, and checked on both bars by `tests/e2e/turn-clock.spec.ts`), and one transform
animation is left. After the fix the two layers are gone from the invalidation trace and the live figures are those
in the tables above (style 360.6 ms on the desktop, 1659.9 ms on the phone).

## Download

Production build of `apps/web`, the same file walk for both (`bundle()` in the script; gzip by Node's zlib):

| | before | after |
|---|---|---|
| Entry chunk (`pnpm check:bundle`, guard 666 KB) | 679,964 B (664.0 KB) | 677,994 B (662.1 KB) |
| All JavaScript (80 files) | 1,909,912 B, 631,785 B gzip | 1,915,338 B, 634,353 B gzip |
| CSS (1 file) | 121,001 B, 22,025 B gzip | 120,423 B, 22,181 B gzip |
| WebP images | 3 files, 45,268 B | 2 files, 24,534 B |
| Felt texture (`felt-texture-*.webp`) | 20,734 B | removed |

The entry chunk is smaller although the side navigation, its icons and the lobby list were added: the create-room
dialog's code now loads after the lobby (see `ROYAL3_REDESIGN_REPORT.md`, "First download"). The table no longer
fetches the 20.7 KB felt tile. The JavaScript in all is 5.4 KB larger (2.6 KB gzip), spread over the lazily loaded
chunks.

## Not measured

- Real devices. The phone scenarios are Chrome's device emulation with a 4× CPU slowdown on a desktop processor, not a
  low-end Android phone, and nothing was measured in iOS Safari or Firefox.
- GPU time and memory, battery, and the compositor's own frame timing: the figures are main-thread frames and trace
  totals.
- Network: the server is local, so load times are not compared; only the bytes are.
- Memory over a long session: the heap figure is taken once, after each window.
- The live windows are 20 s of real bot play, not a replay, so the two builds did not play the same hands.
