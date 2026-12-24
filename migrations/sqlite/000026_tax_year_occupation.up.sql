/* ---------------------------------------------------------------------------
   The occupation a Tax year was confirmed under (#61, ADR-0037). `tax_occupations`
   holds the year's own value, one row per year once the reader confirms it (no row
   is "not confirmed", which is not the same as confirmed-as-nothing), and never
   moves when the profile's occupation does. `tax_filed_snapshots.occupation` keeps
   the one a Filed pack was prepared under. A new table and a plain nullable ADD
   COLUMN, so SQLite recreates nothing.
--------------------------------------------------------------------------- */

CREATE TABLE `tax_occupations` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`year` integer NOT NULL,
	`occupation` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `tax_occupations_user_year` ON `tax_occupations` (`user_id`,`year`);
ALTER TABLE `tax_filed_snapshots` ADD `occupation` text;
