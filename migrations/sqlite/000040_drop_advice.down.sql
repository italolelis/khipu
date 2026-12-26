/* ---------------------------------------------------------------------------
   The reverse of 000040: the table as the baseline created it, empty. The advice
   it cached is not restored; it was a cache, and nothing regenerates it now.
   drizzle-kit's statements, copied in.
--------------------------------------------------------------------------- */

CREATE TABLE `advice` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`scope` text NOT NULL,
	`payload` text NOT NULL,
	`inputs_hash` text NOT NULL,
	`model` text,
	`cost_usd` real,
	`generated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `advice_user_scope` ON `advice` (`user_id`,`scope`);
