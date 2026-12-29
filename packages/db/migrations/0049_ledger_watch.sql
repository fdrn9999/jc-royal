-- The minute check compares the chips the ledger says are at a table with those its room holds (apps/api/src/lib/ledger-watch.ts).
-- table_chips: that total, table by table; ledger_watch: the last ledger row (rowid) in it, and when closed sessions were
-- last compared with their cash-outs; ledger_unlike: the sessions found wrong there. The totals start here from the ledger
-- as it is: the tables that are not closed, and closed ones with a member still seated. What tables closed before this
-- left behind is not looked at. No other table and no chip changes.
CREATE TABLE `ledger_unlike` (
	`session_id` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ledger_watch` (
	`id` integer PRIMARY KEY NOT NULL,
	`seq` integer NOT NULL,
	`compared_at` integer
);
--> statement-breakpoint
CREATE TABLE `table_chips` (
	`table_id` text PRIMARY KEY NOT NULL,
	`chips` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `ledger_watch` (`id`, `seq`) SELECT 1, COALESCE(MAX(rowid), 0) FROM `chip_ledger`;
--> statement-breakpoint
INSERT INTO `table_chips` (`table_id`, `chips`)
SELECT `table_id`, -SUM(`amount`) FROM `chip_ledger`
 WHERE rowid <= (SELECT `seq` FROM `ledger_watch` WHERE `id` = 1) AND `type` <> 'bot_fund'
   AND `table_id` IN (SELECT `id` FROM `tables` WHERE `status` <> 'closed' UNION SELECT `table_id` FROM `table_sessions` WHERE `status` = 'seated')
 GROUP BY `table_id` HAVING SUM(`amount`) <> 0;
