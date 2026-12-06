# Typography

- **Pretendard** for all UI text (Korean and Latin). Weights 400/500/600/700.
- **Cinzel** for the JC ROYAL wordmark, the card ranks and the big showdown/winner titles. Not for headings or body.
- **JetBrains Mono** for amounts on the table (stacks, bets, the action amount): layout.ts measures stacks by mono
  digit width (`DIMS.digit`). Elsewhere use `tabular-nums` on Pretendard.
- Scale: 11px is the smallest text (seat status in dense layouts only); body 14px; labels 12px; section titles 15–16px;
  page titles 22–28px.
- No uppercase on labels (it does nothing in Korean and spreads Latin). Letter spacing 0 except the wordmark.
- Numbers: chips with thousands separators, never abbreviated where they decide an action (the raise button shows the
  exact amount).
