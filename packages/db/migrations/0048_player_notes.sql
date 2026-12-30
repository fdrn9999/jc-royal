CREATE TABLE `player_notes` (
	`user_id` text NOT NULL,
	`subject_id` text NOT NULL,
	`color` text,
	`memo` text,
	`rev` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	PRIMARY KEY(`user_id`, `subject_id`)
);
--> statement-breakpoint
CREATE INDEX `player_notes_user_idx` ON `player_notes` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `player_notes_subject_idx` ON `player_notes` (`subject_id`);