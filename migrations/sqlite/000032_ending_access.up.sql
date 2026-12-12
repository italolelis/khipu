/* ---------------------------------------------------------------------------
   ENDING ACCESS ENDS IT (ADR-0040). Hand-written, in the style of 000031:
   `migrations:generate` refuses once the chain passes the baseline. The column is
   nullable and added with no default, so SQLite adds it in place and no table is
   recreated.

   users.sessions_valid_after    the per-user cutoff: a credential issued before it
                                 does not count. Null until something ends access
   removed_identities            a subject the user removed, so the verified-email
                                 join cannot re-attach it

   `schema.ts` carries the argument for each.
--------------------------------------------------------------------------- */

ALTER TABLE `users` ADD `sessions_valid_after` integer;

CREATE TABLE `removed_identities` (
	`user_id` text NOT NULL,
	`auth0_sub` text NOT NULL,
	`removed_at` integer DEFAULT (unixepoch()) NOT NULL,
	PRIMARY KEY(`user_id`, `auth0_sub`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
