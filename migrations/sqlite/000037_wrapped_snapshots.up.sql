/* ---------------------------------------------------------------------------
   WRAPPED SNAPSHOTS (#152, ADR-0042): a reader's Wrapped year, computed once when
   they press Wrap and never recomputed. A history the inputs cannot give back,
   written by Wrap alone; `schema.ts` carries the argument.

   Hand-written, in the style of 000033: `migrations:generate` refuses once the
   chain passes the baseline. A new table, so SQLite recreates nothing and nothing
   is backfilled.
--------------------------------------------------------------------------- */

CREATE TABLE `wrapped_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`year` integer NOT NULL,
	`cutoff` text NOT NULL,
	`generated_at` integer NOT NULL,
	`facts_version` integer NOT NULL,
	`design_version` text NOT NULL,
	`benchmarks` text NOT NULL,
	`inputs_hash` text NOT NULL,
	`facts` text NOT NULL,
	`sync_failures` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `wrapped_snapshots_user_year` ON `wrapped_snapshots` (`user_id`,`year`);
