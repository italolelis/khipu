/* ---------------------------------------------------------------------------
   The whole schema, from nothing — postgres.

   42 tables, their indexes, their unique constraints, their foreign
   keys with the actions the schema declares, and the
   `transaction_allocations` view. This is the bottom of the chain: it runs
   against an empty database and nothing precedes it.

   GENERATED, NOT TRANSCRIBED, and that is the point rather than a convenience.
   `npm run migrations:generate` runs `drizzle-kit generate` against
   `src/db/schema.pg.ts` into an empty directory and writes the
   result here; the view is taken verbatim from `src/db/allocations.ts`, which
   owns it. Hand-writing this twice — once per dialect, with nothing linking the
   two Drizzle schemas — is where errors live, and they are the silent kind: a
   foreign key that lost its `ON DELETE SET NULL` still creates, still passes
   a row count, and surfaces as dangling rows months later.
   `npm run migrations:generated` regenerates and fails if this file has
   drifted from the schemas.

   NOTHING IN THIS REPO HAS EVER EXECUTED THIS FILE, and that is worth knowing
   before trusting it. `migrations:check` applies the SQLITE chain only,
   because there is no Postgres to apply this one to yet. So the checks covering
   this file are static: `migrations:generated` above, and the table-by-table
   comparison against `src/db/schema.pg.ts` that produced it.
   Neither has parsed the view body, which is the one place the dialects
   genuinely differ — Postgres resolves a `UNION ALL`'s branch types at
   `CREATE VIEW` and SQLite does not look. khipu-private#140 brings up a real server and is
   the first thing that will actually run this.

   EDIT THE SCHEMA, NOT THIS FILE.

   IT CARRIES NO TRANSACTION STATEMENTS, deliberately. golang-migrate in
   production and the TypeScript applier for the test store each wrap a
   migration in one transaction of their own, so a `BEGIN` here would either
   nest or commit early — and a file that commits early cannot be rolled back
   by the thing that thought it owned the transaction. `schema_migrations` is
   absent for the same reason: the applier owns it.
--------------------------------------------------------------------------- */

CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source_key" text,
	"name" text NOT NULL,
	"institution" text,
	"kind" text DEFAULT 'checking' NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"interest_rate" double precision,
	"external_id" text,
	"active" boolean DEFAULT true NOT NULL,
	"note" text
);
CREATE TABLE "advice" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"scope" text NOT NULL,
	"payload" text NOT NULL,
	"inputs_hash" text NOT NULL,
	"model" text,
	"cost_usd" double precision,
	"generated_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "ai_calls" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"task" text NOT NULL,
	"model" text NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"ran_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "app_settings" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "app_settings_user_id_key_pk" PRIMARY KEY("user_id","key")
);
CREATE TABLE "balances" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"date" text NOT NULL,
	"balance" double precision NOT NULL
);
CREATE TABLE "budgets" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"category_id" text NOT NULL,
	"monthly" double precision NOT NULL
);
CREATE TABLE "categories" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"bucket" text NOT NULL,
	"parent_id" text,
	"sort_order" integer DEFAULT 0 NOT NULL
);
CREATE TABLE "connections" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source_id" text NOT NULL,
	"label" text,
	"secret" text,
	"fingerprint" text,
	"status" text DEFAULT 'unconfigured' NOT NULL,
	"status_detail" text,
	"last_tested_at" integer,
	"last_synced_at" integer,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "employers" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"where" text,
	"share_price" double precision,
	"valuation" double precision,
	"fully_diluted_shares" double precision,
	"price_currency" text,
	"price_on" text,
	"price_source" text,
	"left_on" text,
	"website" text,
	"watch_news" boolean DEFAULT false NOT NULL,
	"news_checked_at" text,
	"note" text,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "financing_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"employer_id" integer NOT NULL,
	"event" text NOT NULL,
	"on" text NOT NULL,
	"url" text NOT NULL,
	"source" text NOT NULL,
	"valuation" double precision,
	"valuation_currency" text,
	"found_at" text NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "fx_rates" (
	"quote" text NOT NULL,
	"date" text NOT NULL,
	"rate" double precision NOT NULL,
	CONSTRAINT "fx_rates_quote_date_pk" PRIMARY KEY("quote","date")
);
CREATE TABLE "goal_funding" (
	"user_id" text NOT NULL,
	"goal_id" text NOT NULL,
	"account_id" text NOT NULL,
	CONSTRAINT "goal_funding_goal_id_account_id_pk" PRIMARY KEY("goal_id","account_id")
);
CREATE TABLE "goals" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"target" double precision NOT NULL,
	"target_date" text,
	"note" text
);
CREATE TABLE "grants" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"employer_id" integer NOT NULL,
	"kind" text NOT NULL,
	"units" double precision NOT NULL,
	"granted_on" text NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"strike" double precision,
	"hurdle" double precision,
	"vesting_start" text,
	"cliff_months" integer,
	"vesting_months" integer,
	"vesting_interval_months" integer,
	"state" text DEFAULT 'live' NOT NULL,
	"state_reason" text,
	"note" text,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "holdings" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text,
	"name" text NOT NULL,
	"isin" text,
	"value" double precision NOT NULL,
	"shares" double precision,
	"cost_basis" double precision,
	"asset_class" text,
	"geography" text,
	"as_of" text,
	"market_value" double precision,
	"market_value_as_of" text,
	"market_value_source" text,
	"symbol_hint" text
);
CREATE TABLE "imports" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"source" text NOT NULL,
	"account_id" text,
	"file_name" text,
	"rows_inserted" integer DEFAULT 0 NOT NULL,
	"rows_skipped" integer DEFAULT 0 NOT NULL,
	"period_from" text,
	"period_to" text,
	"ran_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	"note" text,
	"warnings" text
);
CREATE TABLE "jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"target" text,
	"status" text DEFAULT 'running' NOT NULL,
	"phase" text,
	"done" integer DEFAULT 0 NOT NULL,
	"total" integer,
	"message" text,
	"started_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	"beat_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	"finished_at" integer
);
CREATE TABLE "liquidations" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"grant_id" integer NOT NULL,
	"units" double precision NOT NULL,
	"amount" double precision,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"gross" double precision,
	"received_on" text,
	"due_on" text,
	"transaction_id" integer,
	"note" text,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "loan_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"loan_id" integer NOT NULL,
	"kind" text NOT NULL,
	"date" text NOT NULL,
	"amount" double precision NOT NULL,
	"transaction_id" integer,
	"note" text
);
CREATE TABLE "loans" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"property_id" integer,
	"name" text NOT NULL,
	"lender" text,
	"reference" text,
	"principal" double precision NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"annual_rate" double precision DEFAULT 0 NOT NULL,
	"method" text DEFAULT 'annuity' NOT NULL,
	"term_months" integer,
	"first_payment_on" text,
	"interest_only_months" integer DEFAULT 0 NOT NULL,
	"fixed_until" text,
	"commitment_rate" double precision,
	"commitment_free_until" text,
	"monthly_fees" double precision,
	"overpay_allowance_pct" double precision,
	"index_code" text,
	"index_lag_months" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"note" text,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "logos" (
	"domain" text PRIMARY KEY NOT NULL,
	"data" text,
	"content_type" text,
	"fetched_at" integer,
	"failed_at" integer,
	"failure" text
);
CREATE TABLE "meta" (
	"user_id" text PRIMARY KEY NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"residence" text,
	"locale" text DEFAULT 'en-GB' NOT NULL,
	"marginal_rate" double precision,
	"marginal_rate_source" text DEFAULT 'derived' NOT NULL,
	"tax_inputs" text,
	"preferences" text,
	"tax_notes" text,
	"note" text,
	"updated_at" text
);
CREATE TABLE "one_offs" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"period_id" text,
	"label" text NOT NULL,
	"amount" double precision NOT NULL,
	"date" text,
	"note" text
);
CREATE TABLE "pensions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text,
	"current_value" double precision NOT NULL,
	"monthly_contribution" double precision,
	"projected_value" double precision,
	"retirement_date" text,
	"note" text
);
CREATE TABLE "period_lines" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"period_id" text NOT NULL,
	"category" text NOT NULL,
	"bucket" text NOT NULL,
	"amount" double precision NOT NULL,
	"note" text
);
CREATE TABLE "periods" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"short_label" text,
	"start_date" text,
	"end_date" text,
	"coverage" text DEFAULT 'full' NOT NULL,
	"coverage_note" text,
	"note" text,
	"net_income" double precision NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"is_derived" boolean DEFAULT false NOT NULL,
	"covers_sources" text
);
CREATE TABLE "price_index" (
	"code" text NOT NULL,
	"month" text NOT NULL,
	"value" double precision NOT NULL,
	CONSTRAINT "price_index_code_month_pk" PRIMARY KEY("code","month")
);
CREATE TABLE "prices" (
	"symbol" text NOT NULL,
	"date" text NOT NULL,
	"close" double precision NOT NULL,
	"adj_close" double precision,
	"currency" text NOT NULL,
	CONSTRAINT "prices_symbol_date_pk" PRIMARY KEY("symbol","date")
);
CREATE TABLE "properties" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"address" text,
	"country_code" text,
	"region" text,
	"use" text DEFAULT 'investment' NOT NULL,
	"area_sqm" double precision,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"contract_date" text,
	"completion_date" text,
	"handover_date" text,
	"sold_date" text,
	"sold_price" double precision,
	"purchase_price" double precision,
	"land_share_pct" double precision,
	"land_share_source" text,
	"note" text,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "property_costs" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"property_id" integer NOT NULL,
	"kind" text NOT NULL,
	"amount" double precision NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"due_on" text,
	"paid_on" text,
	"transaction_id" integer,
	"split_id" integer,
	"note" text,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "property_instalments" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"property_id" integer NOT NULL,
	"kind" text DEFAULT 'instalment' NOT NULL,
	"due_on" text NOT NULL,
	"base_amount" double precision NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"index_code" text,
	"index_lag_months" integer DEFAULT 0 NOT NULL,
	"paid_on" text,
	"paid_amount" double precision,
	"transaction_id" integer,
	"note" text
);
CREATE TABLE "property_proposal_dismissals" (
	"user_id" text NOT NULL,
	"property_id" integer NOT NULL,
	"proposal_key" text NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	CONSTRAINT "property_proposal_dismissals_pk" PRIMARY KEY("user_id","property_id","proposal_key")
);
CREATE TABLE "property_valuations" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"property_id" integer NOT NULL,
	"value" double precision NOT NULL,
	"low" double precision,
	"high" double precision,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"as_of" text NOT NULL,
	"method" text NOT NULL,
	"source" text,
	"url" text,
	"confidence" text,
	"basis" text,
	"use_for_net_worth" boolean DEFAULT false NOT NULL,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"pattern" text NOT NULL,
	"match_field" text DEFAULT 'description' NOT NULL,
	"category_id" text,
	"marks_internal" boolean DEFAULT false NOT NULL,
	"account_id" text,
	"priority" integer DEFAULT 100 NOT NULL,
	"note" text
);
CREATE TABLE "securities" (
	"id" text PRIMARY KEY NOT NULL,
	"isin" text,
	"name" text NOT NULL,
	"symbol" text,
	"currency" text,
	"provider" text,
	"asset_class" text,
	"sector" text,
	"exchange" text,
	"resolved_at" text,
	"resolve_error" text
);
CREATE TABLE "security_overrides" (
	"user_id" text NOT NULL,
	"security_id" text NOT NULL,
	"symbol" text NOT NULL,
	"set_at" text,
	CONSTRAINT "security_overrides_user_id_security_id_pk" PRIMARY KEY("user_id","security_id")
);
CREATE TABLE "splits" (
	"symbol" text NOT NULL,
	"date" text NOT NULL,
	"ratio" double precision NOT NULL,
	CONSTRAINT "splits_symbol_date_pk" PRIMARY KEY("symbol","date")
);
CREATE TABLE "subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"match_key" text,
	"kind" text DEFAULT 'subscription' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"category_id" text,
	"account_id" text,
	"amount" double precision,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"cycle" text DEFAULT 'monthly' NOT NULL,
	"anchor_on" text,
	"started_on" text,
	"ended_on" text,
	"notice_days" integer DEFAULT 0 NOT NULL,
	"min_term_months" integer,
	"cancel_at_term_only" boolean DEFAULT false NOT NULL,
	"rollover" text DEFAULT 'monthly' NOT NULL,
	"trial_ends_on" text,
	"trial_amount" double precision,
	"annual_price" double precision,
	"cancel_url" text,
	"reference" text,
	"provider_contact" text,
	"domain" text,
	"terms_source" text DEFAULT 'you' NOT NULL,
	"terms_note" text,
	"note" text,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	"updated_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "tranches" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"grant_id" integer NOT NULL,
	"vests_on" text NOT NULL,
	"units" double precision NOT NULL,
	"note" text,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "transaction_splits" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"transaction_id" integer NOT NULL,
	"category_id" text,
	"amount" double precision NOT NULL,
	"note" text
);
CREATE TABLE "transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"date" text NOT NULL,
	"amount" double precision NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"description" text NOT NULL,
	"counterparty" text,
	"external_id" text NOT NULL,
	"category_id" text,
	"is_internal" boolean DEFAULT false NOT NULL,
	"transfer_peer_account_id" text,
	"security_id" text,
	"quantity" double precision,
	"price_per_share" double precision,
	"rule_id" integer,
	"manual_category" boolean DEFAULT false NOT NULL,
	"is_manual" boolean DEFAULT false NOT NULL,
	"subscription_id" integer,
	"subscription_locked" boolean DEFAULT false NOT NULL,
	"note" text,
	"imported_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL
);
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"auth0_sub" text,
	"email" text,
	"name" text,
	"wrapped_dek" text,
	"created_at" integer DEFAULT (extract(epoch from now())::integer) NOT NULL,
	"last_seen_at" integer,
	CONSTRAINT "users_auth0_sub_unique" UNIQUE("auth0_sub")
);
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "advice" ADD CONSTRAINT "advice_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "balances" ADD CONSTRAINT "balances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "balances" ADD CONSTRAINT "balances_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "categories" ADD CONSTRAINT "categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "connections" ADD CONSTRAINT "connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "employers" ADD CONSTRAINT "employers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "financing_events" ADD CONSTRAINT "financing_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "financing_events" ADD CONSTRAINT "financing_events_employer_id_employers_id_fk" FOREIGN KEY ("employer_id") REFERENCES "public"."employers"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "goal_funding" ADD CONSTRAINT "goal_funding_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "goal_funding" ADD CONSTRAINT "goal_funding_goal_id_goals_id_fk" FOREIGN KEY ("goal_id") REFERENCES "public"."goals"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "goal_funding" ADD CONSTRAINT "goal_funding_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "goals" ADD CONSTRAINT "goals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "grants" ADD CONSTRAINT "grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "grants" ADD CONSTRAINT "grants_employer_id_employers_id_fk" FOREIGN KEY ("employer_id") REFERENCES "public"."employers"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "imports" ADD CONSTRAINT "imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "liquidations" ADD CONSTRAINT "liquidations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "liquidations" ADD CONSTRAINT "liquidations_grant_id_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."grants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "liquidations" ADD CONSTRAINT "liquidations_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "loan_events" ADD CONSTRAINT "loan_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "loan_events" ADD CONSTRAINT "loan_events_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "loan_events" ADD CONSTRAINT "loan_events_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "loans" ADD CONSTRAINT "loans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "loans" ADD CONSTRAINT "loans_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "meta" ADD CONSTRAINT "meta_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "one_offs" ADD CONSTRAINT "one_offs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "one_offs" ADD CONSTRAINT "one_offs_period_id_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."periods"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "pensions" ADD CONSTRAINT "pensions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "period_lines" ADD CONSTRAINT "period_lines_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "period_lines" ADD CONSTRAINT "period_lines_period_id_periods_id_fk" FOREIGN KEY ("period_id") REFERENCES "public"."periods"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "periods" ADD CONSTRAINT "periods_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "properties" ADD CONSTRAINT "properties_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "property_costs" ADD CONSTRAINT "property_costs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "property_costs" ADD CONSTRAINT "property_costs_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "property_costs" ADD CONSTRAINT "property_costs_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "property_costs" ADD CONSTRAINT "property_costs_split_id_transaction_splits_id_fk" FOREIGN KEY ("split_id") REFERENCES "public"."transaction_splits"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "property_instalments" ADD CONSTRAINT "property_instalments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "property_instalments" ADD CONSTRAINT "property_instalments_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "property_instalments" ADD CONSTRAINT "property_instalments_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "property_proposal_dismissals" ADD CONSTRAINT "property_proposal_dismissals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "property_proposal_dismissals" ADD CONSTRAINT "property_proposal_dismissals_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "property_valuations" ADD CONSTRAINT "property_valuations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "property_valuations" ADD CONSTRAINT "property_valuations_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "rules" ADD CONSTRAINT "rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "rules" ADD CONSTRAINT "rules_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "security_overrides" ADD CONSTRAINT "security_overrides_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "security_overrides" ADD CONSTRAINT "security_overrides_security_id_securities_id_fk" FOREIGN KEY ("security_id") REFERENCES "public"."securities"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "tranches" ADD CONSTRAINT "tranches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "tranches" ADD CONSTRAINT "tranches_grant_id_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."grants"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "transaction_splits" ADD CONSTRAINT "transaction_splits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "transaction_splits" ADD CONSTRAINT "transaction_splits_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "transaction_splits" ADD CONSTRAINT "transaction_splits_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;
CREATE UNIQUE INDEX "accounts_user_source" ON "accounts" USING btree ("user_id","source_key");
CREATE UNIQUE INDEX "advice_user_scope" ON "advice" USING btree ("user_id","scope");
CREATE UNIQUE INDEX "balances_account_date" ON "balances" USING btree ("account_id","date");
CREATE UNIQUE INDEX "budgets_user_category" ON "budgets" USING btree ("user_id","category_id");
CREATE UNIQUE INDEX "categories_user_root_slug" ON "categories" USING btree ("user_id","slug") WHERE "categories"."parent_id" IS NULL;
CREATE UNIQUE INDEX "categories_user_parent_slug" ON "categories" USING btree ("user_id","parent_id","slug") WHERE "categories"."parent_id" IS NOT NULL;
CREATE INDEX "categories_parent" ON "categories" USING btree ("parent_id");
CREATE UNIQUE INDEX "connections_user_source" ON "connections" USING btree ("user_id","source_id");
CREATE UNIQUE INDEX "employers_name" ON "employers" USING btree ("user_id","name");
CREATE UNIQUE INDEX "financing_events_url" ON "financing_events" USING btree ("user_id","employer_id","url");
CREATE UNIQUE INDEX "goal_funding_account" ON "goal_funding" USING btree ("user_id","account_id");
CREATE INDEX "grants_employer" ON "grants" USING btree ("user_id","employer_id");
CREATE INDEX "jobs_user_status" ON "jobs" USING btree ("user_id","status");
CREATE INDEX "liquidations_grant" ON "liquidations" USING btree ("user_id","grant_id");
CREATE INDEX "liquidations_transaction" ON "liquidations" USING btree ("user_id","transaction_id");
CREATE UNIQUE INDEX "lines_period_category" ON "period_lines" USING btree ("period_id","category");
CREATE UNIQUE INDEX "periods_user_key" ON "periods" USING btree ("user_id","key");
CREATE INDEX "rules_priority" ON "rules" USING btree ("priority");
CREATE UNIQUE INDEX "subscriptions_user_match" ON "subscriptions" USING btree ("user_id","match_key");
CREATE INDEX "subscriptions_user_status" ON "subscriptions" USING btree ("user_id","status");
CREATE INDEX "tranches_grant" ON "tranches" USING btree ("user_id","grant_id");
CREATE UNIQUE INDEX "tranches_day" ON "tranches" USING btree ("user_id","grant_id","vests_on");
CREATE INDEX "tx_splits_transaction" ON "transaction_splits" USING btree ("user_id","transaction_id");
CREATE UNIQUE INDEX "tx_account_external" ON "transactions" USING btree ("account_id","external_id");
CREATE INDEX "tx_date" ON "transactions" USING btree ("date");
CREATE INDEX "tx_category" ON "transactions" USING btree ("category_id");
CREATE INDEX "tx_subscription" ON "transactions" USING btree ("subscription_id");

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
