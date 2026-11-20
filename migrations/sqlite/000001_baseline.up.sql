/* ---------------------------------------------------------------------------
   The whole schema, from nothing — sqlite.

   42 tables, their indexes, their unique constraints, their foreign
   keys with the actions the schema declares, and the
   `transaction_allocations` view. This is the bottom of the chain: it runs
   against an empty database and nothing precedes it.

   GENERATED, NOT TRANSCRIBED, and that is the point rather than a convenience.
   `npm run migrations:generate` runs `drizzle-kit generate` against
   `src/db/schema.ts` into an empty directory and writes the
   result here; the view is taken verbatim from `src/db/allocations.ts`, which
   owns it. Hand-writing this twice — once per dialect, with nothing linking the
   two Drizzle schemas — is where errors live, and they are the silent kind: a
   foreign key that lost its `ON DELETE SET NULL` still creates, still passes
   a row count, and surfaces as dangling rows months later.
   `npm run migrations:generated` regenerates and fails if this file has
   drifted from the schemas.
   `npm run migrations:check` is the stronger one: it applies this chain to
   an empty database and diffs the result against what
   `src/db/schema.ts` declares.

   EDIT THE SCHEMA, NOT THIS FILE.

   IT CARRIES NO TRANSACTION STATEMENTS, deliberately. golang-migrate in
   production and the TypeScript applier for the test store each wrap a
   migration in one transaction of their own, so a `BEGIN` here would either
   nest or commit early — and a file that commits early cannot be rolled back
   by the thing that thought it owned the transaction. `schema_migrations` is
   absent for the same reason: the applier owns it.
--------------------------------------------------------------------------- */

CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`source_key` text,
	`name` text NOT NULL,
	`institution` text,
	`kind` text DEFAULT 'checking' NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`interest_rate` real,
	`external_id` text,
	`active` integer DEFAULT true NOT NULL,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `accounts_user_source` ON `accounts` (`user_id`,`source_key`);
CREATE TABLE `advice` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`scope` text NOT NULL,
	`payload` text NOT NULL,
	`inputs_hash` text NOT NULL,
	`model` text,
	`cost_usd` real,
	`generated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `advice_user_scope` ON `advice` (`user_id`,`scope`);
CREATE TABLE `ai_calls` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`task` text NOT NULL,
	`model` text NOT NULL,
	`prompt_tokens` integer DEFAULT 0 NOT NULL,
	`completion_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real DEFAULT 0 NOT NULL,
	`item_count` integer DEFAULT 0 NOT NULL,
	`ran_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `app_settings` (
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`user_id`, `key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `balances` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`date` text NOT NULL,
	`balance` real NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `balances_account_date` ON `balances` (`account_id`,`date`);
CREATE TABLE `budgets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`category_id` text NOT NULL,
	`monthly` real NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `budgets_user_category` ON `budgets` (`user_id`,`category_id`);
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`bucket` text NOT NULL,
	`parent_id` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE UNIQUE INDEX `categories_user_root_slug` ON `categories` (`user_id`,`slug`) WHERE "categories"."parent_id" IS NULL;
CREATE UNIQUE INDEX `categories_user_parent_slug` ON `categories` (`user_id`,`parent_id`,`slug`) WHERE "categories"."parent_id" IS NOT NULL;
CREATE INDEX `categories_parent` ON `categories` (`parent_id`);
CREATE TABLE `connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`source_id` text NOT NULL,
	`label` text,
	`secret` text,
	`fingerprint` text,
	`status` text DEFAULT 'unconfigured' NOT NULL,
	`status_detail` text,
	`last_tested_at` integer,
	`last_synced_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `connections_user_source` ON `connections` (`user_id`,`source_id`);
CREATE TABLE `employers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`where` text,
	`share_price` real,
	`valuation` real,
	`fully_diluted_shares` real,
	`price_currency` text,
	`price_on` text,
	`price_source` text,
	`left_on` text,
	`website` text,
	`watch_news` integer DEFAULT false NOT NULL,
	`news_checked_at` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `employers_name` ON `employers` (`user_id`,`name`);
CREATE TABLE `financing_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`employer_id` integer NOT NULL,
	`event` text NOT NULL,
	`on` text NOT NULL,
	`url` text NOT NULL,
	`source` text NOT NULL,
	`valuation` real,
	`valuation_currency` text,
	`found_at` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employer_id`) REFERENCES `employers`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `financing_events_url` ON `financing_events` (`user_id`,`employer_id`,`url`);
CREATE TABLE `fx_rates` (
	`quote` text NOT NULL,
	`date` text NOT NULL,
	`rate` real NOT NULL,
	PRIMARY KEY(`quote`, `date`)
);
CREATE TABLE `goal_funding` (
	`user_id` text NOT NULL,
	`goal_id` text NOT NULL,
	`account_id` text NOT NULL,
	PRIMARY KEY(`goal_id`, `account_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `goal_funding_account` ON `goal_funding` (`user_id`,`account_id`);
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`target` real NOT NULL,
	`target_date` text,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `grants` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`employer_id` integer NOT NULL,
	`kind` text NOT NULL,
	`units` real NOT NULL,
	`granted_on` text NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`strike` real,
	`hurdle` real,
	`vesting_start` text,
	`cliff_months` integer,
	`vesting_months` integer,
	`vesting_interval_months` integer,
	`state` text DEFAULT 'live' NOT NULL,
	`state_reason` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employer_id`) REFERENCES `employers`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX `grants_employer` ON `grants` (`user_id`,`employer_id`);
CREATE TABLE `holdings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text,
	`name` text NOT NULL,
	`isin` text,
	`value` real NOT NULL,
	`shares` real,
	`cost_basis` real,
	`asset_class` text,
	`geography` text,
	`as_of` text,
	`market_value` real,
	`market_value_as_of` text,
	`market_value_source` text,
	`symbol_hint` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `imports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`source` text NOT NULL,
	`account_id` text,
	`file_name` text,
	`rows_inserted` integer DEFAULT 0 NOT NULL,
	`rows_skipped` integer DEFAULT 0 NOT NULL,
	`period_from` text,
	`period_to` text,
	`ran_at` integer DEFAULT (unixepoch()) NOT NULL,
	`note` text,
	`warnings` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`target` text,
	`status` text DEFAULT 'running' NOT NULL,
	`phase` text,
	`done` integer DEFAULT 0 NOT NULL,
	`total` integer,
	`message` text,
	`started_at` integer DEFAULT (unixepoch()) NOT NULL,
	`beat_at` integer DEFAULT (unixepoch()) NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX `jobs_user_status` ON `jobs` (`user_id`,`status`);
CREATE TABLE `liquidations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`grant_id` integer NOT NULL,
	`units` real NOT NULL,
	`amount` real,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`gross` real,
	`received_on` text,
	`due_on` text,
	`transaction_id` integer,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`grant_id`) REFERENCES `grants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE INDEX `liquidations_grant` ON `liquidations` (`user_id`,`grant_id`);
CREATE INDEX `liquidations_transaction` ON `liquidations` (`user_id`,`transaction_id`);
CREATE TABLE `loan_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`loan_id` integer NOT NULL,
	`kind` text NOT NULL,
	`date` text NOT NULL,
	`amount` real NOT NULL,
	`transaction_id` integer,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`loan_id`) REFERENCES `loans`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE TABLE `loans` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`property_id` integer,
	`name` text NOT NULL,
	`lender` text,
	`reference` text,
	`principal` real NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`annual_rate` real DEFAULT 0 NOT NULL,
	`method` text DEFAULT 'annuity' NOT NULL,
	`term_months` integer,
	`first_payment_on` text,
	`interest_only_months` integer DEFAULT 0 NOT NULL,
	`fixed_until` text,
	`commitment_rate` real,
	`commitment_free_until` text,
	`monthly_fees` real,
	`overpay_allowance_pct` real,
	`index_code` text,
	`index_lag_months` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE TABLE `logos` (
	`domain` text PRIMARY KEY NOT NULL,
	`data` text,
	`content_type` text,
	`fetched_at` integer,
	`failed_at` integer,
	`failure` text
);
CREATE TABLE `meta` (
	`user_id` text PRIMARY KEY NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`residence` text,
	`locale` text DEFAULT 'en-GB' NOT NULL,
	`marginal_rate` real,
	`marginal_rate_source` text DEFAULT 'derived' NOT NULL,
	`tax_inputs` text,
	`preferences` text,
	`tax_notes` text,
	`note` text,
	`updated_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `one_offs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`period_id` text,
	`label` text NOT NULL,
	`amount` real NOT NULL,
	`date` text,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`period_id`) REFERENCES `periods`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `pensions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text,
	`current_value` real NOT NULL,
	`monthly_contribution` real,
	`projected_value` real,
	`retirement_date` text,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `period_lines` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`period_id` text NOT NULL,
	`category` text NOT NULL,
	`bucket` text NOT NULL,
	`amount` real NOT NULL,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`period_id`) REFERENCES `periods`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `lines_period_category` ON `period_lines` (`period_id`,`category`);
CREATE TABLE `periods` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`label` text NOT NULL,
	`short_label` text,
	`start_date` text,
	`end_date` text,
	`coverage` text DEFAULT 'full' NOT NULL,
	`coverage_note` text,
	`note` text,
	`net_income` real NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`is_derived` integer DEFAULT false NOT NULL,
	`covers_sources` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE UNIQUE INDEX `periods_user_key` ON `periods` (`user_id`,`key`);
CREATE TABLE `price_index` (
	`code` text NOT NULL,
	`month` text NOT NULL,
	`value` real NOT NULL,
	PRIMARY KEY(`code`, `month`)
);
CREATE TABLE `prices` (
	`symbol` text NOT NULL,
	`date` text NOT NULL,
	`close` real NOT NULL,
	`adj_close` real,
	`currency` text NOT NULL,
	PRIMARY KEY(`symbol`, `date`)
);
CREATE TABLE `properties` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`address` text,
	`country_code` text,
	`region` text,
	`use` text DEFAULT 'investment' NOT NULL,
	`area_sqm` real,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`contract_date` text,
	`completion_date` text,
	`handover_date` text,
	`sold_date` text,
	`sold_price` real,
	`purchase_price` real,
	`land_share_pct` real,
	`land_share_source` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `property_costs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`property_id` integer NOT NULL,
	`kind` text NOT NULL,
	`amount` real NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`due_on` text,
	`paid_on` text,
	`transaction_id` integer,
	`split_id` integer,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`split_id`) REFERENCES `transaction_splits`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE TABLE `property_instalments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`property_id` integer NOT NULL,
	`kind` text DEFAULT 'instalment' NOT NULL,
	`due_on` text NOT NULL,
	`base_amount` real NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`index_code` text,
	`index_lag_months` integer DEFAULT 0 NOT NULL,
	`paid_on` text,
	`paid_amount` real,
	`transaction_id` integer,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE TABLE `property_proposal_dismissals` (
	`user_id` text NOT NULL,
	`property_id` integer NOT NULL,
	`proposal_key` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	PRIMARY KEY(`user_id`, `property_id`, `proposal_key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `property_valuations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`property_id` integer NOT NULL,
	`value` real NOT NULL,
	`low` real,
	`high` real,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`as_of` text NOT NULL,
	`method` text NOT NULL,
	`source` text,
	`url` text,
	`confidence` text,
	`basis` text,
	`use_for_net_worth` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`property_id`) REFERENCES `properties`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`pattern` text NOT NULL,
	`match_field` text DEFAULT 'description' NOT NULL,
	`category_id` text,
	`marks_internal` integer DEFAULT false NOT NULL,
	`account_id` text,
	`priority` integer DEFAULT 100 NOT NULL,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE INDEX `rules_priority` ON `rules` (`priority`);
CREATE TABLE `securities` (
	`id` text PRIMARY KEY NOT NULL,
	`isin` text,
	`name` text NOT NULL,
	`symbol` text,
	`currency` text,
	`provider` text,
	`asset_class` text,
	`sector` text,
	`exchange` text,
	`resolved_at` text,
	`resolve_error` text
);
CREATE TABLE `security_overrides` (
	`user_id` text NOT NULL,
	`security_id` text NOT NULL,
	`symbol` text NOT NULL,
	`set_at` text,
	PRIMARY KEY(`user_id`, `security_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`security_id`) REFERENCES `securities`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE TABLE `splits` (
	`symbol` text NOT NULL,
	`date` text NOT NULL,
	`ratio` real NOT NULL,
	PRIMARY KEY(`symbol`, `date`)
);
CREATE TABLE `subscriptions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`match_key` text,
	`kind` text DEFAULT 'subscription' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`category_id` text,
	`account_id` text,
	`amount` real,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`cycle` text DEFAULT 'monthly' NOT NULL,
	`anchor_on` text,
	`started_on` text,
	`ended_on` text,
	`notice_days` integer DEFAULT 0 NOT NULL,
	`min_term_months` integer,
	`cancel_at_term_only` integer DEFAULT false NOT NULL,
	`rollover` text DEFAULT 'monthly' NOT NULL,
	`trial_ends_on` text,
	`trial_amount` real,
	`annual_price` real,
	`cancel_url` text,
	`reference` text,
	`provider_contact` text,
	`domain` text,
	`terms_source` text DEFAULT 'you' NOT NULL,
	`terms_note` text,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE UNIQUE INDEX `subscriptions_user_match` ON `subscriptions` (`user_id`,`match_key`);
CREATE INDEX `subscriptions_user_status` ON `subscriptions` (`user_id`,`status`);
CREATE TABLE `tranches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`grant_id` integer NOT NULL,
	`vests_on` text NOT NULL,
	`units` real NOT NULL,
	`note` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`grant_id`) REFERENCES `grants`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX `tranches_grant` ON `tranches` (`user_id`,`grant_id`);
CREATE UNIQUE INDEX `tranches_day` ON `tranches` (`user_id`,`grant_id`,`vests_on`);
CREATE TABLE `transaction_splits` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`transaction_id` integer NOT NULL,
	`category_id` text,
	`amount` real NOT NULL,
	`note` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE INDEX `tx_splits_transaction` ON `transaction_splits` (`user_id`,`transaction_id`);
CREATE TABLE `transactions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`date` text NOT NULL,
	`amount` real NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`description` text NOT NULL,
	`counterparty` text,
	`external_id` text NOT NULL,
	`category_id` text,
	`is_internal` integer DEFAULT false NOT NULL,
	`transfer_peer_account_id` text,
	`security_id` text,
	`quantity` real,
	`price_per_share` real,
	`rule_id` integer,
	`manual_category` integer DEFAULT false NOT NULL,
	`is_manual` integer DEFAULT false NOT NULL,
	`subscription_id` integer,
	`subscription_locked` integer DEFAULT false NOT NULL,
	`note` text,
	`imported_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`subscription_id`) REFERENCES `subscriptions`(`id`) ON UPDATE no action ON DELETE set null
);
CREATE UNIQUE INDEX `tx_account_external` ON `transactions` (`account_id`,`external_id`);
CREATE INDEX `tx_date` ON `transactions` (`date`);
CREATE INDEX `tx_category` ON `transactions` (`category_id`);
CREATE INDEX `tx_subscription` ON `transactions` (`subscription_id`);
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`auth0_sub` text,
	`email` text,
	`name` text,
	`wrapped_dek` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`last_seen_at` integer
);
CREATE UNIQUE INDEX `users_auth0_sub_unique` ON `users` (`auth0_sub`);

CREATE VIEW transaction_allocations AS
  -- transaction_allocations ae4b7bdb470c
  SELECT
    sp.transaction_id      AS transaction_id,
    sp.id                  AS allocation_id,
    t.user_id              AS user_id,
    t.account_id           AS account_id,
    t.date                 AS date,
    sp.amount              AS amount,
    /* THE TRANSACTION'S CURRENCY, ON EVERY PART OF IT. A split divides one
       payment, so each part is denominated in whatever the payment was — and
       until this was here the rollup reading this view had no way to know a row
       was not in the reader's money, and summed it as though it were. */
    t.currency             AS currency,
    sp.category_id         AS category_id,
    t.is_internal          AS is_internal,
    t.transfer_peer_account_id AS transfer_peer_account_id,
    t.description          AS description,
    t.counterparty         AS counterparty,
    t.security_id          AS security_id,
    1                      AS is_split,
    CASE
      WHEN COALESCE(
      (SELECT pc.property_id FROM property_costs pc
        WHERE pc.user_id = t.user_id AND (pc.split_id = sp.id OR (pc.split_id IS NULL AND pc.transaction_id = t.id))
        ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1),
      (SELECT pi.property_id FROM property_instalments pi
        WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
        ORDER BY pi.property_id LIMIT 1),
      (SELECT l.property_id FROM loan_events le
         JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
        WHERE le.user_id = t.user_id AND le.transaction_id = t.id
          AND l.property_id IS NOT NULL
        ORDER BY l.property_id LIMIT 1)
    ) IS NOT NULL THEN 'property'
      WHEN (SELECT lq.grant_id FROM liquidations lq
        WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
        ORDER BY lq.grant_id LIMIT 1) IS NOT NULL THEN 'grant'
      ELSE NULL
    END
                           AS claimed_by_kind,
    COALESCE(COALESCE(
      (SELECT pc.property_id FROM property_costs pc
        WHERE pc.user_id = t.user_id AND (pc.split_id = sp.id OR (pc.split_id IS NULL AND pc.transaction_id = t.id))
        ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1),
      (SELECT pi.property_id FROM property_instalments pi
        WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
        ORDER BY pi.property_id LIMIT 1),
      (SELECT l.property_id FROM loan_events le
         JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
        WHERE le.user_id = t.user_id AND le.transaction_id = t.id
          AND l.property_id IS NOT NULL
        ORDER BY l.property_id LIMIT 1)
    ), (SELECT lq.grant_id FROM liquidations lq
        WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
        ORDER BY lq.grant_id LIMIT 1))
                           AS claimed_by_id
  FROM transaction_splits sp
  JOIN transactions t ON t.id = sp.transaction_id AND t.user_id = sp.user_id
UNION ALL
  SELECT
    t.id, NULL, t.user_id, t.account_id, t.date, t.amount, t.currency, t.category_id,
    t.is_internal, t.transfer_peer_account_id, t.description, t.counterparty,
    t.security_id, 0,
    CASE
      WHEN COALESCE(
      (SELECT pc.property_id FROM property_costs pc
        WHERE pc.user_id = t.user_id AND (pc.transaction_id = t.id AND pc.split_id IS NULL)
        ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1),
      (SELECT pi.property_id FROM property_instalments pi
        WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
        ORDER BY pi.property_id LIMIT 1),
      (SELECT l.property_id FROM loan_events le
         JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
        WHERE le.user_id = t.user_id AND le.transaction_id = t.id
          AND l.property_id IS NOT NULL
        ORDER BY l.property_id LIMIT 1)
    ) IS NOT NULL THEN 'property'
      WHEN (SELECT lq.grant_id FROM liquidations lq
        WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
        ORDER BY lq.grant_id LIMIT 1) IS NOT NULL THEN 'grant'
      ELSE NULL
    END,
    COALESCE(COALESCE(
      (SELECT pc.property_id FROM property_costs pc
        WHERE pc.user_id = t.user_id AND (pc.transaction_id = t.id AND pc.split_id IS NULL)
        ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1),
      (SELECT pi.property_id FROM property_instalments pi
        WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
        ORDER BY pi.property_id LIMIT 1),
      (SELECT l.property_id FROM loan_events le
         JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
        WHERE le.user_id = t.user_id AND le.transaction_id = t.id
          AND l.property_id IS NOT NULL
        ORDER BY l.property_id LIMIT 1)
    ), (SELECT lq.grant_id FROM liquidations lq
        WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
        ORDER BY lq.grant_id LIMIT 1))
  FROM transactions t
  WHERE NOT EXISTS (
    SELECT 1 FROM transaction_splits sp
     WHERE sp.transaction_id = t.id AND sp.user_id = t.user_id
  );
