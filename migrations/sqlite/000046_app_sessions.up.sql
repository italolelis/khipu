/* ---------------------------------------------------------------------------
   APP SESSIONS (#189, ADR-0045): a native app signed in, one row a device.

     app_sessions         the device, when it signed in and was last used, its end
     app_session_codes    the 60-second, single-use codes of the sign-in handoff
     app_session_tokens   every token pair issued, so a reused one is recognised

   Hashes only: no code, access token or refresh token is stored. The schema's own
   comments carry the argument (`src/db/schema.ts` § appSessions).
   drizzle-kit's statements, copied in: `migrations:generate` refuses once the
   chain passes the baseline.
--------------------------------------------------------------------------- */

CREATE TABLE `app_session_codes` (
	`code_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`app_session_id` text NOT NULL,
	`code_challenge` text NOT NULL,
	`device_name` text NOT NULL,
	`sign_in_mode` text NOT NULL,
	`signed_in_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX `app_session_codes_user` ON `app_session_codes` (`user_id`);
CREATE TABLE `app_session_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`app_session_id` text NOT NULL,
	`access_hash` text NOT NULL,
	`refresh_hash` text NOT NULL,
	`state` text NOT NULL,
	`access_expires_at` integer NOT NULL,
	`refresh_expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`app_session_id`) REFERENCES `app_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `app_session_tokens_access` ON `app_session_tokens` (`access_hash`);
CREATE UNIQUE INDEX `app_session_tokens_refresh` ON `app_session_tokens` (`refresh_hash`);
CREATE INDEX `app_session_tokens_session` ON `app_session_tokens` (`app_session_id`,`state`);
CREATE INDEX `app_session_tokens_user` ON `app_session_tokens` (`user_id`);
CREATE TABLE `app_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`device_name` text NOT NULL,
	`sign_in_mode` text NOT NULL,
	`signed_in_at` integer NOT NULL,
	`last_used_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX `app_sessions_user` ON `app_sessions` (`user_id`,`signed_in_at`);
