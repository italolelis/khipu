/* ---------------------------------------------------------------------------
   PRECOMPUTED RESULTS AND THEIR INPUT COUNTERS (ADR-0043, #130). One table for
   every kind of Precomputed result, and one for the version of each kind of
   input it was built from: per-reader counters, keyed by user id, and the one
   shared `market` counter. `schema.ts` carries the argument, including which
   writes change each kind's inputs.

   Hand-written, in the style of 000033: `migrations:generate` refuses once the
   chain passes the baseline. The statements are drizzle-kit's own output for
   these two tables, generated from `schema.ts` into a scratch directory and
   copied, not transcribed. Two new tables, so nothing that exists changes and
   nothing is backfilled: an empty store is every reader's first miss.
--------------------------------------------------------------------------- */

CREATE TABLE `precomputed_counters` (
	`holder` text NOT NULL,
	`name` text NOT NULL,
	`value` integer NOT NULL,
	PRIMARY KEY(`holder`, `name`)
);

CREATE TABLE `precomputed_results` (
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`params` text NOT NULL,
	`valuation_day` text NOT NULL,
	`version` integer NOT NULL,
	`counters` text NOT NULL,
	`result` text NOT NULL,
	`recorded_at` integer DEFAULT (unixepoch()) NOT NULL,
	PRIMARY KEY(`user_id`, `kind`, `params`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
