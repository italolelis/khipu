/* ---------------------------------------------------------------------------
   ROUTE COMPARISONS (#85, spec #73, ADR-0016 condition 2). One line per account,
   per day of movements compared, per day the reader synced: what the bank
   connection and the API Route each reported. The only thing a comparison
   writes; `schema.ts` carries the argument.

   A new table, so nothing that exists changes. Unique on (user, account, day,
   compared_on): a second sync the same day replaces the first reading.
--------------------------------------------------------------------------- */

CREATE TABLE `route_comparisons` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`source_id` text NOT NULL,
	`account_id` text NOT NULL,
	`day` text NOT NULL,
	`compared_on` text NOT NULL,
	`compared_at` integer NOT NULL,
	`api_rows` integer NOT NULL,
	`api_sum` real NOT NULL,
	`aggregator_rows` integer NOT NULL,
	`aggregator_sum` real NOT NULL,
	`api_balance` real,
	`aggregator_balance` real,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `route_comparisons_line` ON `route_comparisons` (`user_id`,`account_id`,`day`,`compared_on`);
CREATE INDEX `route_comparisons_source_idx` ON `route_comparisons` (`user_id`,`source_id`);
