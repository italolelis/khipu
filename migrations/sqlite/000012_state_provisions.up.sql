/* ---------------------------------------------------------------------------
   State provision (khipu-private#63): income the state will pay from a date, with no pot
   behind it. A table of its own, with no value or balance column, so nothing
   that sums balances can ever pick it up. A new table, so SQLite has nothing to
   recreate.
--------------------------------------------------------------------------- */

CREATE TABLE `state_provisions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`amount` real NOT NULL,
	`period` text NOT NULL,
	`starts_on` text NOT NULL,
	`currency` text NOT NULL,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
