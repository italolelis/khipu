/* Put the Tax pack's tables and `meta`'s three columns back, empty, as 000019,
   000022 and 000026 made them: drizzle-kit's statements from diffing the schemas
   the other way. The rows are not restored. */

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
CREATE TABLE `tax_filed_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`jurisdiction` text NOT NULL,
	`year` integer NOT NULL,
	`filed_on` text NOT NULL,
	`inputs` text NOT NULL,
	`occupation` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `tax_filed_snapshots_user_pack` ON `tax_filed_snapshots` (`user_id`,`jurisdiction`,`year`);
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
CREATE TABLE `tax_occupations` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`year` integer NOT NULL,
	`occupation` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `tax_occupations_user_year` ON `tax_occupations` (`user_id`,`year`);
CREATE TABLE `tax_residences` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`year` integer NOT NULL,
	`country` text NOT NULL,
	`changed_residence` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `tax_residences_user_year` ON `tax_residences` (`user_id`,`year`);
ALTER TABLE `meta` ADD `marginal_rate` real;
ALTER TABLE `meta` ADD `marginal_rate_source` text DEFAULT 'derived' NOT NULL;
ALTER TABLE `meta` ADD `tax_inputs` text;
