/* ---------------------------------------------------------------------------
   The Tax pack's reader state (#46, ADR-0036): residence by Tax year, line
   ticks and Line overrides, document ticks and notes. No derived figure is
   stored; a Form input is recomputed from the transactions on every read.
   New tables, so SQLite recreates nothing.
--------------------------------------------------------------------------- */

CREATE TABLE `tax_residences` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`year` integer NOT NULL,
	`country` text NOT NULL,
	`changed_residence` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `tax_residences_user_year` ON `tax_residences` (`user_id`,`year`);

CREATE TABLE `tax_line_marks` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`jurisdiction` text NOT NULL,
	`year` integer NOT NULL,
	`line_key` text NOT NULL,
	`entered` integer DEFAULT false NOT NULL,
	`override` real,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `tax_line_marks_user_pack_line` ON `tax_line_marks` (`user_id`,`jurisdiction`,`year`,`line_key`);

CREATE TABLE `tax_document_marks` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`jurisdiction` text NOT NULL,
	`year` integer NOT NULL,
	`document_key` text NOT NULL,
	`gathered` integer DEFAULT false NOT NULL,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `tax_document_marks_user_pack_doc` ON `tax_document_marks` (`user_id`,`jurisdiction`,`year`,`document_key`);
