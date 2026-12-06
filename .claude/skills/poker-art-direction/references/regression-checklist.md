# Regression checklist

Run from the repo root.

1. `pnpm typecheck`
2. `pnpm test` (unit: engine, web incl. colour-vision, api, game-worker, admin)
3. `pnpm build` then `pnpm check:bundle`
4. Visual: start `node tests/e2e/server.mjs` (port 8798), then `node tests/visual/capture-royal2.mjs after` and look
   at the shots next to `before`: lobby at 10 viewports, table at 6 phone/tablet sizes and 4 desktop sizes, the raise
   panel, flop/turn/river/result, the four themes, four-colour deck, `/me` and the other pages. Check
   `summary.json`: no `overflowX`, no new console errors.
5. E2E: `pnpm test:e2e` (or the table/lobby/sound/a11y subset while iterating: `table-overlap`, `action-*`,
   `sound*`, `rabbit*`, `lobby*`, `a11y*`).
6. Admin: open the admin login (`:5174`) and check it still renders.
7. Themes: royal, emerald, crimson, sapphire; colour modes protan/deutan/tritan/highContrast; reduced motion.
