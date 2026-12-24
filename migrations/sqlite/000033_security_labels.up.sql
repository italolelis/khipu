/* ---------------------------------------------------------------------------
   SECURITY LABELS (ADR-0041). What one reader's imports say a security is, its
   name and its asset class, on the reader's side of the store. The shared
   `securities` row kept whichever reader synced last, so one reader's import
   renamed another's instrument and could reroute its pricing; `schema.ts`
   carries the argument.

   Hand-written, in the style of 000030: `migrations:generate` refuses once the
   chain passes the baseline. A new table, so nothing that exists changes, and
   nothing is backfilled: the next price sync files each reader's labels from
   their own holdings and trades, and until then every read falls back to the
   reader's own holding rows.
--------------------------------------------------------------------------- */

CREATE TABLE `security_labels` (
	`user_id` text NOT NULL,
	`security_id` text NOT NULL,
	`name` text NOT NULL,
	`asset_class` text,
	PRIMARY KEY(`user_id`, `security_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`security_id`) REFERENCES `securities`(`id`) ON UPDATE no action ON DELETE cascade
);
