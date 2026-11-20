/* ---------------------------------------------------------------------------
   The financial health score's daily snapshots — the trend's history.

   ADR-0008 allows a precomputed result that is rebuildable from the grain and
   refreshed by the events that change its inputs; this is the first table
   under it. One row per user per day. See `src/db/schema.ts` § healthScores.
--------------------------------------------------------------------------- */

CREATE TABLE `health_scores` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`day` text NOT NULL,
	`score` integer NOT NULL,
	`measurable` integer NOT NULL,
	`breakdown` text NOT NULL,
	`trigger` text NOT NULL,
	`recorded_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `health_scores_user_day` ON `health_scores` (`user_id`,`day`);
