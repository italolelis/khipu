/* ---------------------------------------------------------------------------
   Idempotency keys and the response each produced (ADR-0009). See
   `src/db/schema.ts` § idempotencyKeys.
--------------------------------------------------------------------------- */

CREATE TABLE `idempotency_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`operation` text NOT NULL,
	`key` text NOT NULL,
	`fingerprint` text NOT NULL,
	`response` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `idempotency_user_operation_key` ON `idempotency_keys` (`user_id`,`operation`,`key`);
CREATE INDEX `idempotency_created` ON `idempotency_keys` (`user_id`,`created_at`);
