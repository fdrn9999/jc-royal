# Regression checklist

Run everything from the repo root.

1. `pnpm typecheck`
2. `pnpm test`: the unit tests (engine; web, including colour-vision; api; game-worker; admin).
3. `pnpm build`, then `pnpm check:bundle`.
4. Visual:
   - Start `node tests/e2e/server.mjs` (port 8798), then run `node tests/visual/capture-royal3.mjs after`.
   - Look at the shots next to `before`. They cover:
     - login, the lobby and room list, create room
     - the table: waiting, preflop, flop, turn, river, my turn, the raise slider, 9-max, all-in, showdown, a normal win, BIG POT WIN, rabbit hunt, spectating
     - settings and my page
   - Viewports: 360×640, 390×844, 430×932, 768×1024, 1024×768, 1280×720, 1440×900, 1920×1080, plus landscape phones.
   - Check `summary.json`: no `overflowX` and no new console errors.
5. Performance: `node tests/visual/perf-royal3.mjs after`. Compare it with `before`, same machine, same server state.
6. E2E: `pnpm test:e2e`. While iterating, run a subset:
   - `table-*`, `action-*`
   - `sound*`, `rabbit*`
   - `lobby*`, `header-widths`, `tournament-nav-mobile`
   - `a11y*`
7. Admin: open the admin login (`:5174`) and check it still renders.
8. Themes and modes:
   - themes: royal, emerald, crimson, sapphire
   - colour modes: protan, deutan, tritan, highContrast
   - reduced motion
   - the four-colour deck
