CREATE TABLE `runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer
);
--> statement-breakpoint
-- Backfill: create one run per existing session, reusing the session id so run_id = id.
INSERT INTO `runs` (`id`, `started_at`, `ended_at`)
  SELECT `id`, `started_at`, `ended_at` FROM `sessions`;
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_quizzes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` integer,
	`run_id` integer,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	`score` integer,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_quizzes`("id", "session_id", "run_id", "created_at", "finished_at", "score") SELECT "id", "session_id", NULL, "created_at", "finished_at", "score" FROM `quizzes`;--> statement-breakpoint
DROP TABLE `quizzes`;--> statement-breakpoint
ALTER TABLE `__new_quizzes` RENAME TO `quizzes`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
-- Add run_id as nullable first, populate it, then the NOT NULL constraint is satisfied.
ALTER TABLE `sessions` ADD COLUMN `run_id` integer REFERENCES `runs`(`id`) ON DELETE CASCADE;
--> statement-breakpoint
UPDATE `sessions` SET `run_id` = `id`;
