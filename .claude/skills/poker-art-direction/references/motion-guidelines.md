# Motion and sound

- Animate transform and opacity only. Glows breathe on a `::after` layer's opacity (`jc-breathe`), never on
  box-shadow.
- Deal 0.42s, flip 0.5s, reveal 0.7s, chips to pot per CueLayer. Keep staging (`apps/web/src/game/staging.ts`,
  `CueLayer.tsx`) timings; visuals follow them.
- No constant blinking. The only pulses: my turn ring, the last 25% of the timer, armed confirm buttons.
- `prefers-reduced-motion` and the app's reduced-motion setting: no deal/flip/flight, glows still, confetti hidden.
- Sound: every cue in `packages/audio` stays (check voice + knock together, BET/RAISE/CALL all-in voice, chip landing,
  win). A reconnect must not replay cues (`apps/web/src/game/sfx.ts` `firstTime` remembers what was heard per table and hand). Report event-level checks
  (tests/e2e sound specs) separately from listening checks.
