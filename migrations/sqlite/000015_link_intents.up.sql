/* ---------------------------------------------------------------------------
   Link intents (khipu-private#310): a signed-in user asks to link another sign-in method
   (Google), and the callback must attach it to THAT user even when the emails
   differ. The intent is the server-held proof: one row per request, deleted when
   redeemed, expiring. Only the hash of the secret is stored.
--------------------------------------------------------------------------- */

CREATE TABLE `link_intents` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `link_intents_user_idx` ON `link_intents` (`user_id`);
