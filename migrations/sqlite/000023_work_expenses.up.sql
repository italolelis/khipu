/* ---------------------------------------------------------------------------
   Work expenses (#58, ADR-0037): the Transactions a reader confirmed they spent
   for their job, and the model's proposals about the rest, one row per
   Transaction in any state. A new table, so SQLite recreates nothing.
--------------------------------------------------------------------------- */

CREATE TABLE `work_expenses` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`transaction_id` integer NOT NULL,
	`year` integer NOT NULL,
	`state` text NOT NULL,
	`item_kind` text,
	`form_line` text,
	`work_share` real,
	`useful_life_years` integer,
	`author` text NOT NULL,
	`basis` text,
	`run_id` text,
	`set_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `work_expenses_user_transaction` ON `work_expenses` (`user_id`,`transaction_id`);
CREATE INDEX `work_expenses_user_year_state` ON `work_expenses` (`user_id`,`year`,`state`);
