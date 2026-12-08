# Motion and sound

## Motion

**What animates:**
- Animate transform and opacity only.
- Glows breathe on a `::after` layer's opacity (`jc-breathe`), never on box-shadow.

**Timings:**
- Deal 0.42s, flip 0.5s, reveal 0.7s.
- Chips to the pot follow CueLayer.
- Keep the staging timings (`apps/web/src/game/staging.ts`, `CueLayer.tsx`, `packages/types/src/pace.ts`); visuals follow them.

**Pulses:**
- No constant blinking.
- The only pulses are:
  - my turn
  - the last 25% of the timer
  - armed confirm buttons

**Turn timer:**
- A CSS animation (`transform: scaleX`) set from the deadline once per turn, not React state ticking every 250ms.
- A seat that is not acting has no running animation.

**Reduced motion** (`prefers-reduced-motion` and the app's reduced-motion setting):
- no deal, flip or flight
- glows still
- confetti hidden
- the timer bar steps instead of gliding

## Performance

- No permanent `will-change`. Add it only on an element while it flies.
- No `filter`, `backdrop-filter` or `mix-blend-mode` on the table.
- Shadows are static. Never animate a shadow or a blur.
- Measure with `tests/visual/perf-royal3.mjs`, run the same way before and after.

## Sound

**Every cue in `packages/audio` stays:**
- the check voice and knock together
- the BET, RAISE and CALL voices
- the all-in voice
- chip landing
- win
- BGM

**Reconnects** must not replay cues: `apps/web/src/game/sfx.ts` `firstTime` remembers what was heard per table and hand.

**Reporting:** report event-level checks (the tests/e2e sound specs) separately from listening checks.
