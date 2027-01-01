ALTER TABLE `employers` ADD `news_checked_at` text;
ALTER TABLE `employers` ADD `watch_news` integer DEFAULT false NOT NULL;
CREATE TABLE `financing_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`employer_id` integer NOT NULL,
	`event` text NOT NULL,
	`on` text NOT NULL,
	`url` text NOT NULL,
	`source` text NOT NULL,
	`valuation` real,
	`valuation_currency` text,
	`found_at` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employer_id`) REFERENCES `employers`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `financing_events_url` ON `financing_events` (`user_id`,`employer_id`,`url`);
