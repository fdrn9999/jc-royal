-- The bot fund's limit now caps what the fund has out (bot_fund.issued less what came back), not every chip it ever
-- issued: a bot that stands up gives its wallet back to the fund, up to what the fund has out (game-worker bots.ts
-- botCashOut). This gives back, once and the same way, what bot wallets already hold: each bot's wallet in turn (by id)
-- until the fund has nothing out, as a negative bot_fund row keyed 'botreturn:0047:<bot>' that lowers issued by as
-- much. A seated bot's wallet is not at its table (its stack is), so it goes back too. What is left in wallets is what
-- bots won from members in all. Members' wallets + bots' wallets − issued does not change.
INSERT INTO `chip_ledger` (`id`, `user_id`, `type`, `amount`, `balance_after`, `idempotency_key`, `memo`)
SELECT lower(hex(randomblob(16))), `id`, 'bot_fund', -`back`, `balance` - `back`, 'botreturn:0047:' || `id`, 'bot return'
  FROM (
    SELECT `id`, `balance`,
           MIN(`balance`, MAX(0, (SELECT `issued` FROM `bot_fund` WHERE `id` = 1) - (SUM(`balance`) OVER (ORDER BY `id`) - `balance`))) AS `back`
      FROM `users` WHERE `is_bot` = 1 AND `balance` > 0
  )
 WHERE `back` > 0
ON CONFLICT(`idempotency_key`) DO NOTHING;--> statement-breakpoint
UPDATE `users` SET `balance` = `balance` + (SELECT `amount` FROM `chip_ledger` WHERE `idempotency_key` = 'botreturn:0047:' || `users`.`id`),
       `updated_at` = (unixepoch('subsec') * 1000)
 WHERE `is_bot` = 1 AND EXISTS (SELECT 1 FROM `chip_ledger` WHERE `idempotency_key` = 'botreturn:0047:' || `users`.`id`);--> statement-breakpoint
UPDATE `bot_fund` SET `issued` = `issued` + COALESCE((SELECT SUM(`amount`) FROM `chip_ledger` WHERE `idempotency_key` GLOB 'botreturn:0047:*'), 0),
       `updated_at` = (unixepoch('subsec') * 1000)
 WHERE `id` = 1;
