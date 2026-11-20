/* ---------------------------------------------------------------------------
   Staged Imports: a Statement received and previewed, not yet applied, with its
   bytes (khipu-private#249). See `src/db/schema.ts` § stagedImports.
--------------------------------------------------------------------------- */

CREATE TABLE `staged_imports` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`file_name` text NOT NULL,
	`source_id` text NOT NULL,
	`bytes` blob NOT NULL,
	`preview` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX `staged_imports_user_expires` ON `staged_imports` (`user_id`,`expires_at`);
