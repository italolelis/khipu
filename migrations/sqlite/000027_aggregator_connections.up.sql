/* ---------------------------------------------------------------------------
   CONNECTIONS PER ROUTE, CONSENTS AND CONSENT STATES (#79, spec #73, ADR-0015,
   ADR-0016). The storage under connecting a bank through an Aggregator.

   `connections` gains `route`, and its unique index moves from (user, source) to
   (user, source, route): bunq holds an API Connection and an Aggregator one at
   once, and on the pair the second would overwrite the first's encrypted key.
   `route` is NOT NULL DEFAULT 'api', which is what every existing row was, so
   nothing that exists changes meaning. A plain ADD COLUMN with a constant
   default, which SQLite does in place without recreating the table (the lesson
   of the push that once recreated one and lost its rows).

   The application, the reader's own Aggregator credentials, is a Connection with
   `route = 'application'` and holds four more nullable columns: the vendor's
   application id, the signing algorithm, the key type and when the key was made.
   The private key itself stays in `secret`, sealed like every credential.

   `consents` is a Consent beside a bank's Connection, one per Connection and
   replaced on renewal, cascading with the Connection. `consent_states` is the
   single-use state of a consent in flight; only a hash of the value is stored,
   as `link_intents` does.
--------------------------------------------------------------------------- */

ALTER TABLE `connections` ADD `route` text DEFAULT 'api' NOT NULL;
ALTER TABLE `connections` ADD `app_id` text;
ALTER TABLE `connections` ADD `key_algorithm` text;
ALTER TABLE `connections` ADD `key_type` text;
ALTER TABLE `connections` ADD `key_created_at` integer;

DROP INDEX `connections_user_source`;
CREATE UNIQUE INDEX `connections_user_source_route` ON `connections` (`user_id`,`source_id`,`route`);

CREATE TABLE `consents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`connection_id` integer NOT NULL,
	`session_id` text NOT NULL,
	`valid_until` integer NOT NULL,
	`accounts` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connection_id`) REFERENCES `connections`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `consents_connection` ON `consents` (`connection_id`);
CREATE INDEX `consents_user_idx` ON `consents` (`user_id`);

CREATE TABLE `consent_states` (
	`state_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`source_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX `consent_states_user_idx` ON `consent_states` (`user_id`);
