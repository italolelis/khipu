/* ---------------------------------------------------------------------------
   The Tax pack's investment facts (#47, ADR-0036).

   transactions: `tax_of` links a Tax at source row to the payment it was taken
   from (the payment's external id in the same account), `tax_country` is the
   levying country when the Source states it, and `paid_on` is the Security a
   dividend or distribution was paid on. accounts: the Source's `joint` and the
   reader's `ownership_share`. And `tax_classifications`, per reader.

   Every added column is nullable or has a constant default, so SQLite adds them
   in place without recreating `transactions` or `accounts`.
--------------------------------------------------------------------------- */

ALTER TABLE `transactions` ADD `tax_of` text;
ALTER TABLE `transactions` ADD `tax_country` text;
ALTER TABLE `transactions` ADD `paid_on` text;

ALTER TABLE `accounts` ADD `joint` integer DEFAULT false NOT NULL;
ALTER TABLE `accounts` ADD `ownership_share` real;

CREATE TABLE `tax_classifications` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`security_id` text NOT NULL,
	`jurisdiction` text NOT NULL,
	`value` text NOT NULL,
	`provenance` text NOT NULL,
	`confirmed` integer DEFAULT false NOT NULL,
	`citation` text,
	`set_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE UNIQUE INDEX `tax_classifications_user_security` ON `tax_classifications` (`user_id`,`security_id`,`jurisdiction`);
