/* ---------------------------------------------------------------------------
   Personal Access Tokens (ADR-0010): the SHA-256 of the secret, never the
   secret. See `src/db/schema.ts` § personalAccessTokens.
--------------------------------------------------------------------------- */

CREATE TABLE `personal_access_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`prefix` text NOT NULL,
	`permissions` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`expires_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `pat_token_hash` ON `personal_access_tokens` (`token_hash`);
CREATE INDEX `pat_user` ON `personal_access_tokens` (`user_id`,`created_at`);
