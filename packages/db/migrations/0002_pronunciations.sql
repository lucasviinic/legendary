CREATE TABLE `pronunciations` (
	`lemma` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`file` text,
	`source` text,
	`accent` text,
	`checked_at` integer NOT NULL
);
