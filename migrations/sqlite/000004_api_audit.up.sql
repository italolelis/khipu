/* ---------------------------------------------------------------------------
   The audit log: one row per write an Operation made (ADR-0010 § Audit).
   Written by the Operation wrapper inside the write's own transaction.
   See `src/db/schema.ts` § apiAudit.
--------------------------------------------------------------------------- */

CREATE TABLE `api_audit` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`actor` text NOT NULL,
	`actor_id` text,
	`operation` text NOT NULL,
	`target` text,
	`recorded_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX `api_audit_user_time` ON `api_audit` (`user_id`,`recorded_at`);
