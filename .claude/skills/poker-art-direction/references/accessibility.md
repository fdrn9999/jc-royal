# Accessibility

- Text contrast ≥ 4.5:1 on its surface (7:1 in the high-contrast colour mode). `apps/web/test/color-vision.test.ts`
  checks the tokens; run it after any token change.
- Colour vision modes (`data-cv`: protan, deutan, tritan, highContrast) swap tokens; never hard-code a colour that a
  mode must swap (action, suit, success/danger, presence).
- Colour is never the only cue: actions say their name, suits have shapes, statuses have words.
- Targets: 44px minimum (`jc-tap` on game controls), 48px action row. Seat badges (D, SB, BB) are information, not
  targets.
- Focus: visible 2px gold outline (`:focus-visible`). Dialogs trap focus and restore it.
- Live regions: the table status and the action sending state are polite; errors are alerts.
- Respect the OS text size: the table scales its seats with the root font (`textScale` in TableScene).
