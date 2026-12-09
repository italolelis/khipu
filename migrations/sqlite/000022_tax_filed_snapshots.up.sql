/* ---------------------------------------------------------------------------
   Filed snapshots for the Tax pack (#51, ADR-0008): the Form inputs as they stood
   the day a pack was marked Filed, so a later import that moves a figure can show
   as changed since filing. A history the inputs cannot give back. A new table,
   so SQLite recreates nothing.
--------------------------------------------------------------------------- */

CREATE TABLE `tax_filed_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`jurisdiction` text NOT NULL,
	`year` integer NOT NULL,
	`filed_on` text NOT NULL,
	`inputs` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `tax_filed_snapshots_user_pack` ON `tax_filed_snapshots` (`user_id`,`jurisdiction`,`year`);
