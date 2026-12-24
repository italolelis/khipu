import { sql } from "drizzle-orm";
import {
  boolean, customType, doublePrecision, index, integer, pgTable, primaryKey, serial, text,
  uniqueIndex, type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { InternalReason, RowRoute, ShareMovement } from "@/domain/transactions";

/* ---------------------------------------------------------------------------
   The same 42 tables, in Postgres.

   THIS FILE IS A TRANSLITERATION OF `src/db/schema.ts` AND NOT A CORRECTION OF
   IT. Every design decision — the grain, the idempotency key, the nullability,
   which deletes cascade and which set null, the two partial indexes on
   `categories` — is argued at length over there, and that is the file to read
   and the file to change. Nothing is re-litigated here. Where this one is
   silent, the other one is not.

   WHY A PARALLEL FILE RATHER THAN A SHARED ONE. Drizzle has no
   dialect-agnostic layer: `sqlite-core` and `pg-core` ship separate table
   builders, and a query written against `sqliteTable` does not typecheck
   against `pgTable`. There is nothing to factor out — a shared declaration
   would have to be a code generator, and ADR-0004 rejected codegen on the
   grounds that parity is the only property that matters, so the honest move is
   to test the property rather than generate the artifact.

   `src/db/schema-parity.ts` IS THAT TEST, and it is the only thing linking
   these two files. It reads the shape out of both sets of Drizzle table
   objects in process and fails on any divergence — every table, column,
   nullability, default, index, unique constraint and foreign key including its
   `ON DELETE` action. It needs no Postgres and no network, which per ADR-0004
   is the whole reason it can run in CI. If you add a column here, add it there,
   and `npm run test:unit` will tell you which one you forgot.

   THERE ARE EXACTLY FIVE KINDS OF CHANGE FROM THE SQLITE FILE. The first four
   are systematic — a rule applied to every column of a type. The fifth is a
   single constraint, and it is here because Postgres has a limit SQLite does
   not.

   1. `real` BECOMES `double precision`, on all 56 of them.

      MONEY STAYS A FLOAT, DELIBERATELY. Money-as-float is a real defect in this
      schema and this is emphatically not the change that fixes it: the data
      migration (khipu-private#141) proves itself by comparing figures across the two
      databases, and "the number moved" is the only signal it has. A
      simultaneous change in rounding behaviour destroys that signal, so a
      figure that moves during the migration would stop meaning "migration bug"
      and start meaning "or possibly the arithmetic". It deserves its own change
      with its own comparison.

      `numeric` WAS ALSO THE WORST OPTION ON OFFER, independent of timing: `pg`
      returns it to JavaScript as a STRING, so the two adapters would hand
      callers different types for the same column — which is the one thing a
      port exists to prevent. `schema-parity.ts` refuses the pairing, so this
      cannot be quietly improved without the check saying so.

   2. AUTOINCREMENT INTEGER PRIMARY KEYS BECOME `serial`, on all 25 of them.

      `serial` rather than `integer … generated always as identity`, which is
      the modern SQL-standard spelling and would be wrong here for one specific
      reason: `ALWAYS` refuses an explicit id, and the one-shot data migration
      copies every existing row WITH its id and then advances the sequence.
      `generatedByDefaultAsIdentity` would also work; `serial` is preferred
      because `pg_get_serial_sequence()` names its sequence, which is what the
      migration's `setval` and the verifier's "every sequence is at or above
      max(id)" assertion both need to find.

      A BARE `integer` PRIMARY KEY WOULD TYPECHECK AND IS NOT A
      TRANSLITERATION. It accepts any insert that supplies an id and fails on
      every insert that does not, which is most of them — so the parity check
      requires a sequence-backed column here rather than merely an integer one.

   3. `integer(…, { mode: "boolean" })` BECOMES `boolean`, on all 10 of them.

      The SQLite column stores 0 and 1 and drizzle hands it back as a
      JavaScript boolean. A Postgres `integer` would hand back a number, and
      ADR-0004 rests on both adapters returning the same types for the same
      column. A real `boolean` is what keeps that true.

   4. `unixepoch()` DEFAULTS BECOME `extract(epoch from now())::integer`.

      See `now` below. Postgres has no `unixepoch()`, and the column's MEANING
      must not change.

   5. ONE PRIMARY KEY IS GIVEN AN EXPLICIT NAME, and only one.

      `property_proposal_dismissals`. Drizzle derives a composite primary key's
      name from the table and all of its columns, and for that table the
      derivation is 64 bytes against the 63 Postgres stores — so the server
      shortened it and the database held a name the migration did not contain
      (khipu-private#163). It is named HERE rather than corrected in the SQL because the SQL
      is generated from this file.

      THE SQLITE SIDE NEEDS NOTHING, which is the surprise. It does not name a
      composite primary key at all — the DDL is a bare `PRIMARY KEY(...)` —
      and `schema-parity.ts` compares a primary key's COLUMNS rather than its
      name, so the divergence is invisible to it. A UNIQUE constraint would be
      the opposite case: parity does compare those by name, so shortening one
      of those would have to happen on both sides at once.

      `scripts/migrations-generate.ts` now refuses to write a Postgres file
      holding an identifier over the limit, so the next one fails there rather
      than in somebody's `psql` scrollback. See `src/db/sql-identifiers.ts`.

   TEXT IDS ARE UNCHANGED, all 9 of them — 7 named `id` plus `logos.domain` and
   `meta.user_id`. The five that mint their own UUID keep `$defaultFn`, because
   that is an application default rather than a database one and dropping it
   would leave the id to whoever inserts.

   WHAT IS DELIBERATELY NOT HERE.

   NO `relations()` DECLARATIONS. The SQLite file has four, and they configure
   drizzle's relational query builder rather than describing the schema: they
   emit no DDL, the parity check has nothing to compare them against, and no
   Postgres repository exists yet to use them (khipu-private#142). Adding them now would be
   four more declarations nothing verifies. They come with the repositories, or
   not at all.

   NO `transaction_allocations` VIEW. `src/db/allocations.ts` builds it with a
   marker comment and detect-stale-and-replace machinery, which exists because
   SQLite does not validate a view body at `CREATE VIEW`. Postgres does, so
   that machinery has no counterpart and must not be reachable from the
   Postgres adapter — the view is declared in SQL and versioned like everything
   else (khipu-private#139).

   NO MIGRATIONS, NO DRIVER, NO CONNECTION. This file is a declaration and
   nothing in it opens anything. Migrations are khipu-private#139, the connection khipu-private#140, the
   repositories khipu-private#142.
--------------------------------------------------------------------------- */

/**
 * `unixepoch()`, which Postgres does not have.
 *
 * THE COLUMN STAYS AN INTEGER OF SECONDS. `timestamptz` would be the better
 * Postgres schema and the wrong transliteration: every reader of these columns
 * does integer arithmetic on them — `src/lib/jobs.ts` compares `beat_at`
 * against `Date.now() / 1000` to tell an interrupted sync from a slow one — so
 * changing the storage type would change what twenty columns mean, in a
 * change whose whole premise is that nothing means anything different.
 *
 * The cast is not decoration. `extract(epoch from now())` yields a `numeric`
 * with microseconds after the point; without `::integer` the default would not
 * fit the column and the truncation would be the caller's problem.
 *
 * `schema-parity.ts` holds this pairing explicitly, so a third spelling of
 * "now" fails rather than being accepted as close enough.
 */
const now = sql`(extract(epoch from now())::integer)`;

export const users = pgTable("users", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  /** Unique, so two Auth0 identities can never resolve to the same surrogate. */
  auth0Sub: text("auth0_sub").unique(),
  email: text("email"),
  name: text("name"),
  wrappedDek: text("wrapped_dek"),
  createdAt: integer("created_at").notNull().default(now),
  lastSeenAt: integer("last_seen_at"),
  /** Before this, no credential of the user counts (ADR-0040). `schema.ts` carries the argument. */
  sessionsValidAfter: integer("sessions_valid_after"),
});

/**
 * The scoping column, declared once here as it is there, so that it cannot
 * drift between 37 tables — or between the two schemas.
 */
const userId = () =>
  text("user_id").notNull().references(() => users.id, { onDelete: "cascade" });

/** One sign-in method of a user (khipu-private#304). `schema.ts` carries the argument; `users.auth0_sub`
 *  is the legacy column this replaces. `email_verified` is the provider's flag. */
export const userIdentities = pgTable("user_identities", {
  auth0Sub: text("auth0_sub").primaryKey(),
  userId: userId(),
  email: text("email"),
  emailVerified: boolean("email_verified").notNull().default(false),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [index("user_identities_user_idx").on(t.userId)]);

/** A one-use, expiring intent to link a sign-in to the signed-in user (khipu-private#310). `schema.ts` carries the argument. */
export const linkIntents = pgTable("link_intents", {
  tokenHash: text("token_hash").primaryKey(),
  userId: userId(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [index("link_intents_user_idx").on(t.userId)]);

/** A subject the user removed, so it cannot re-attach itself (ADR-0040). `schema.ts` carries the argument. */
export const removedIdentities = pgTable("removed_identities", {
  userId: userId(),
  auth0Sub: text("auth0_sub").notNull(),
  removedAt: integer("removed_at").notNull().default(now),
}, (t) => [primaryKey({ columns: [t.userId, t.auth0Sub] })]);

export const accounts = pgTable("accounts", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  sourceKey: text("source_key"),
  name: text("name").notNull(),
  institution: text("institution"),
  kind: text("kind").notNull().default("checking"),
  currency: text("currency").notNull().default("EUR"),
  /* Read by KIND, as in schema.ts: what a cash account PAYS, what a credit account CHARGES. */
  interestRate: doublePrecision("interest_rate"),
  externalId: text("external_id"),
  /* The first of the ten booleans. `integer(…, { mode: "boolean" })` over
     there; a real `boolean` here, so both adapters return the same type. */
  active: boolean("active").notNull().default(true),
  note: text("note"),
  /* --- #47 Ownership share: the Source's `joint`, the reader's share. The SQLite declaration carries the argument. --- */
  joint: boolean("joint").notNull().default(false),
  ownershipShare: doublePrecision("ownership_share"),
  /* --- end #47 --- */
}, (t) => [
  uniqueIndex("accounts_user_source").on(t.userId, t.sourceKey),
]);

export const balances = pgTable("balances", {
  /* The first of the 25 sequences, and the first of the 56 floats. */
  id: serial("id").primaryKey(),
  userId: userId(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  date: text("date").notNull(),
  balance: doublePrecision("balance").notNull(),
}, (t) => [
  uniqueIndex("balances_account_date").on(t.accountId, t.date),
]);

export const categories = pgTable("categories", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  bucket: text("bucket").notNull(),
  /* `set null`, so deleting a parent PROMOTES its children rather than taking
     them with it. The cascade this replaced silently removed work the reader
     had done one decision at a time. */
  parentId: text("parent_id").references((): AnyPgColumn => categories.id, {
    onDelete: "set null",
  }),
  sortOrder: integer("sort_order").notNull().default(0),
}, (t) => [
  /* TWO PARTIAL INDEXES, AND POSTGRES NEEDS BOTH FOR THE SAME REASON SQLITE
     DOES. The composite that looks right — unique over `(user_id, parent_id,
     slug)` — leaves every top-level category unconstrained, because NULL is
     not equal to itself in either database, so `Rent` could be created twice
     in the half of the table almost every row lives in. A predicate quietly
     dropped in transliteration is that duplicate, silently. */
  uniqueIndex("categories_user_root_slug").on(t.userId, t.slug)
    .where(sql`${t.parentId} IS NULL`),
  uniqueIndex("categories_user_parent_slug").on(t.userId, t.parentId, t.slug)
    .where(sql`${t.parentId} IS NOT NULL`),
  index("categories_parent").on(t.parentId),
]);

export const transactions = pgTable("transactions", {
  id: serial("id").primaryKey(),
  userId: userId(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  date: text("date").notNull(),
  amount: doublePrecision("amount").notNull(),
  currency: text("currency").notNull().default("EUR"),
  description: text("description").notNull(),
  counterparty: text("counterparty"),
  externalId: text("external_id").notNull(),
  categoryId: text("category_id").references(() => categories.id, { onDelete: "set null" }),
  isInternal: boolean("is_internal").notNull().default(false),
  /* `adapter | netting | rule | own_name | manual` | NULL. The SQLite declaration carries the argument. */
  internalReason: text("internal_reason").$type<InternalReason>(),
  /* Unreferenced on purpose over there too: it names an account, and a
     foreign key was never declared for it. Transliterated, not tidied. */
  transferPeerAccountId: text("transfer_peer_account_id"),
  securityId: text("security_id"),
  quantity: doublePrecision("quantity"),
  pricePerShare: doublePrecision("price_per_share"),
  /* `trade` | `transfer` | NULL (unknown). The SQLite declaration carries the argument. */
  movement: text("movement").$type<ShareMovement>(),
  ruleId: integer("rule_id"),
  manualCategory: boolean("manual_category").notNull().default(false),
  isManual: boolean("is_manual").notNull().default(false),
  subscriptionId: integer("subscription_id")
    .references(() => subscriptions.id, { onDelete: "set null" }),
  subscriptionLocked: boolean("subscription_locked").notNull().default(false),
  note: text("note"),
  importedAt: integer("imported_at").notNull().default(now),
  /* --- #47 Tax at source and the Security a payment was paid on. The SQLite declaration carries the argument. --- */
  taxOf: text("tax_of"),
  taxCountry: text("tax_country"),
  paidOn: text("paid_on"),
  /* --- end #47 --- */
  /* --- #150 Where and in what the payment was made, as the Source states it. The SQLite declaration carries the argument. --- */
  country: text("country"),
  /* --- end #150 --- */
  /* --- #151 What a foreign payment charged, as the Source states it. The SQLite declaration carries the argument. --- */
  originalAmount: doublePrecision("original_amount"),
  originalCurrency: text("original_currency"),
  /* --- end #151 --- */
  /** Which Route delivered the row (#84). The SQLite declaration carries the argument. */
  route: text("route").$type<RowRoute>(),
}, (t) => [
  /* The idempotency key. Re-importing a month cannot double-count. */
  uniqueIndex("tx_account_external").on(t.accountId, t.externalId),
  index("tx_date").on(t.date),
  /* Each account's latest day (#135). `schema.ts` carries the argument for the
     column order and for leaving `date` ascending. */
  index("tx_account_user_date").on(t.accountId, t.userId, t.date),
  index("tx_category").on(t.categoryId),
  index("tx_subscription").on(t.subscriptionId),
]);

export const rules = pgTable("rules", {
  id: serial("id").primaryKey(),
  userId: userId(),
  pattern: text("pattern").notNull(),
  matchField: text("match_field").notNull().default("description"),
  /* `set null`, NOT `cascade`. Cascade meant deleting a category silently
     deleted every rule pointing at it. A rule with no category is recoverable;
     a deleted rule is not. */
  categoryId: text("category_id").references(() => categories.id, { onDelete: "set null" }),
  marksInternal: boolean("marks_internal").notNull().default(false),
  accountId: text("account_id"),
  priority: integer("priority").notNull().default(100),
  note: text("note"),
  /* reader | model. The reader's Rule outranks the model's (ADR-0031). */
  author: text("author", { enum: ["reader", "model"] }).notNull().default("reader"),
  confirmed: boolean("confirmed").notNull().default(true),
}, (t) => [
  index("rules_priority").on(t.priority),
]);

export const periods = pgTable("periods", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  key: text("key").notNull(),
  label: text("label").notNull(),
  shortLabel: text("short_label"),
  startDate: text("start_date"),
  endDate: text("end_date"),
  coverage: text("coverage").notNull().default("full"),
  coverageNote: text("coverage_note"),
  note: text("note"),
  netIncome: doublePrecision("net_income").notNull(),
  source: text("source").notNull().default("manual"),
  isDerived: boolean("is_derived").notNull().default(false),
  coversSources: text("covers_sources"),
}, (t) => [
  uniqueIndex("periods_user_key").on(t.userId, t.key),
]);

export const periodLines = pgTable("period_lines", {
  id: serial("id").primaryKey(),
  userId: userId(),
  periodId: text("period_id").notNull().references(() => periods.id, { onDelete: "cascade" }),
  category: text("category").notNull(),
  bucket: text("bucket").notNull(),
  amount: doublePrecision("amount").notNull(),
  note: text("note"),
}, (t) => [
  uniqueIndex("lines_period_category").on(t.periodId, t.category),
]);

export const oneOffs = pgTable("one_offs", {
  id: serial("id").primaryKey(),
  userId: userId(),
  periodId: text("period_id").references(() => periods.id, { onDelete: "cascade" }),
  label: text("label").notNull(),
  amount: doublePrecision("amount").notNull(),
  date: text("date"),
  note: text("note"),
});

export const budgets = pgTable("budgets", {
  id: serial("id").primaryKey(),
  userId: userId(),
  categoryId: text("category_id").notNull()
    .references(() => categories.id, { onDelete: "cascade" }),
  monthly: doublePrecision("monthly").notNull(),
}, (t) => [
  uniqueIndex("budgets_user_category").on(t.userId, t.categoryId),
]);

export const transactionSplits = pgTable("transaction_splits", {
  id: serial("id").primaryKey(),
  userId: userId(),
  transactionId: integer("transaction_id").notNull()
    .references(() => transactions.id, { onDelete: "cascade" }),
  categoryId: text("category_id").references(() => categories.id, { onDelete: "set null" }),
  amount: doublePrecision("amount").notNull(),
  note: text("note"),
}, (t) => [
  index("tx_splits_transaction").on(t.userId, t.transactionId),
]);

export const subscriptions = pgTable("subscriptions", {
  id: serial("id").primaryKey(),
  userId: userId(),
  name: text("name").notNull(),
  matchKey: text("match_key"),
  kind: text("kind").notNull().default("subscription"),
  status: text("status").notNull().default("active"),
  categoryId: text("category_id").references(() => categories.id, { onDelete: "set null" }),
  accountId: text("account_id").references(() => accounts.id, { onDelete: "set null" }),
  amount: doublePrecision("amount"),
  currency: text("currency").notNull().default("EUR"),
  cycle: text("cycle").notNull().default("monthly"),
  anchorOn: text("anchor_on"),
  startedOn: text("started_on"),
  endedOn: text("ended_on"),
  /* The contract terms, which no import can discover. Days rather than months
     because notice periods are written both ways. */
  noticeDays: integer("notice_days").notNull().default(0),
  minTermMonths: integer("min_term_months"),
  cancelAtTermOnly: boolean("cancel_at_term_only").notNull().default(false),
  rollover: text("rollover").notNull().default("monthly"),
  trialEndsOn: text("trial_ends_on"),
  trialAmount: doublePrecision("trial_amount"),
  annualPrice: doublePrecision("annual_price"),
  cancelUrl: text("cancel_url"),
  reference: text("reference"),
  providerContact: text("provider_contact"),
  domain: text("domain"),
  termsSource: text("terms_source").notNull().default("you"),
  termsNote: text("terms_note"),
  note: text("note"),
  createdAt: integer("created_at").notNull().default(now),
  updatedAt: integer("updated_at").notNull().default(now),
}, (t) => [
  uniqueIndex("subscriptions_user_match").on(t.userId, t.matchKey),
  index("subscriptions_user_status").on(t.userId, t.status),
]);

/** Global rather than per-user: a host's icon is shared knowledge. */
export const logos = pgTable("logos", {
  /* A text primary key that is not an id, and it stays one. */
  domain: text("domain").primaryKey(),
  data: text("data"),
  contentType: text("content_type"),
  fetchedAt: integer("fetched_at"),
  failedAt: integer("failed_at"),
  failure: text("failure"),
});

export const jobs = pgTable("jobs", {
  id: serial("id").primaryKey(),
  userId: userId(),
  kind: text("kind").notNull(),
  target: text("target"),
  status: text("status").notNull().default("running"),
  phase: text("phase"),
  done: integer("done").notNull().default(0),
  total: integer("total"),
  message: text("message"),
  startedAt: integer("started_at").notNull().default(now),
  /* Seconds since the epoch, compared against `Date.now() / 1000` — which is
     why `now` above stays an integer rather than becoming a timestamp. */
  beatAt: integer("beat_at").notNull().default(now),
  finishedAt: integer("finished_at"),
  /* A finished job's result as JSON text, cleared (not just ignored) once
     `resultExpiresAt` passes. See the SQLite declaration. */
  result: text("result"),
  resultExpiresAt: integer("result_expires_at"),
}, (t) => [
  index("jobs_user_status").on(t.userId, t.status),
]);

export const holdings = pgTable("holdings", {
  id: serial("id").primaryKey(),
  userId: userId(),
  accountId: text("account_id").references(() => accounts.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  isin: text("isin"),
  value: doublePrecision("value").notNull(),
  shares: doublePrecision("shares"),
  costBasis: doublePrecision("cost_basis"),
  assetClass: text("asset_class"),
  geography: text("geography"),
  asOf: text("as_of"),
  marketValue: doublePrecision("market_value"),
  marketValueAsOf: text("market_value_as_of"),
  marketValueSource: text("market_value_source"),
  symbolHint: text("symbol_hint"),
});

export const advice = pgTable("advice", {
  id: serial("id").primaryKey(),
  userId: userId(),
  scope: text("scope").notNull(),
  payload: text("payload").notNull(),
  inputsHash: text("inputs_hash").notNull(),
  model: text("model"),
  costUsd: doublePrecision("cost_usd"),
  generatedAt: integer("generated_at").notNull().default(now),
}, (t) => [
  /* Was unique on `scope` alone, so one user read another's financial advice. */
  uniqueIndex("advice_user_scope").on(t.userId, t.scope),
]);

/** One snapshot a day of the health score. See `./schema.ts` § healthScores. */
export const healthScores = pgTable("health_scores", {
  id: serial("id").primaryKey(),
  userId: userId(),
  day: text("day").notNull(),
  score: integer("score").notNull(),
  measurable: integer("measurable").notNull(),
  breakdown: text("breakdown").notNull(),
  trigger: text("trigger").notNull(),
  recordedAt: integer("recorded_at").notNull().default(now),
}, (t) => [
  uniqueIndex("health_scores_user_day").on(t.userId, t.day),
]);

/** Precomputed results, every kind in one table. `./schema.ts` § precomputedResults carries the argument. */
export const precomputedResults = pgTable("precomputed_results", {
  userId: userId(),
  kind: text("kind").notNull(),
  params: text("params").notNull(),
  valuationDay: text("valuation_day").notNull(),
  version: integer("version").notNull(),
  counters: text("counters").notNull(),
  result: text("result").notNull(),
  recordedAt: integer("recorded_at").notNull().default(now),
}, (t) => [
  primaryKey({ columns: [t.userId, t.kind, t.params] }),
]);

/** The input counters. `./schema.ts` § precomputedCounters; `holder` is a user id or `market`. */
export const precomputedCounters = pgTable("precomputed_counters", {
  holder: text("holder").notNull(),
  name: text("name").notNull(),
  value: integer("value").notNull(),
}, (t) => [
  primaryKey({ columns: [t.holder, t.name] }),
]);

/** Every write an Operation made, and who made it. See `./schema.ts` § apiAudit. */
export const apiAudit = pgTable("api_audit", {
  id: serial("id").primaryKey(),
  userId: userId(),
  actor: text("actor").notNull(),
  actorId: text("actor_id"),
  operation: text("operation").notNull(),
  target: text("target"),
  recordedAt: integer("recorded_at").notNull().default(now),
}, (t) => [
  index("api_audit_user_time").on(t.userId, t.recordedAt),
]);

/** Personal Access Tokens, hash only. See `./schema.ts` § personalAccessTokens. */
export const personalAccessTokens = pgTable("personal_access_tokens", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull(),
  prefix: text("prefix").notNull(),
  permissions: text("permissions").notNull(),
  createdAt: integer("created_at").notNull().default(now),
  expiresAt: integer("expires_at").notNull(),
  lastUsedAt: integer("last_used_at"),
  revokedAt: integer("revoked_at"),
}, (t) => [
  uniqueIndex("pat_token_hash").on(t.tokenHash),
  index("pat_user").on(t.userId, t.createdAt),
]);

/** Idempotency keys and their stored responses. See `./schema.ts` § idempotencyKeys. */
export const idempotencyKeys = pgTable("idempotency_keys", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  operation: text("operation").notNull(),
  key: text("key").notNull(),
  fingerprint: text("fingerprint").notNull(),
  response: text("response").notNull(),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  uniqueIndex("idempotency_user_operation_key").on(t.userId, t.operation, t.key),
  index("idempotency_created").on(t.userId, t.createdAt),
]);

/**
 * Staged Imports and their bytes. See `./schema.ts` § stagedImports, which carries
 * the argument. `bytea` is a custom type because drizzle's pg-core ships none;
 * `pg` returns it as a Buffer, which is what the SQLite blob in buffer mode
 * returns, so the two adapters hand callers the same type.
 */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const stagedImports = pgTable("staged_imports", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  fileName: text("file_name").notNull(),
  sourceId: text("source_id").notNull(),
  bytes: bytea("bytes").notNull(),
  preview: text("preview").notNull(),
  createdAt: integer("created_at").notNull().default(now),
  expiresAt: integer("expires_at").notNull(),
}, (t) => [index("staged_imports_user_expires").on(t.userId, t.expiresAt)]);

/* ------------------------------ market data ------------------------------ */

/** Global, keyed by ISIN. A price is a property of the instrument. */
export const securities = pgTable("securities", {
  id: text("id").primaryKey(),
  isin: text("isin"),
  name: text("name").notNull(),
  symbol: text("symbol"),
  currency: text("currency"),
  provider: text("provider"),
  assetClass: text("asset_class"),
  sector: text("sector"),
  exchange: text("exchange"),
  resolvedAt: text("resolved_at"),
  resolveError: text("resolve_error"),
});

export const securityOverrides = pgTable("security_overrides", {
  userId: userId(),
  securityId: text("security_id").notNull()
    .references(() => securities.id, { onDelete: "cascade" }),
  symbol: text("symbol").notNull(),
  setAt: text("set_at"),
  /** The provider that verified it. `schema.ts` carries the argument. */
  provider: text("provider"),
}, (t) => [
  primaryKey({ columns: [t.userId, t.securityId] }),
]);

/** One reader's name and class for a security. `schema.ts` carries the argument (ADR-0041). */
export const securityLabels = pgTable("security_labels", {
  userId: userId(),
  securityId: text("security_id").notNull()
    .references(() => securities.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  assetClass: text("asset_class"),
}, (t) => [
  primaryKey({ columns: [t.userId, t.securityId] }),
]);

export const prices = pgTable("prices", {
  symbol: text("symbol").notNull(),
  date: text("date").notNull(),
  close: doublePrecision("close").notNull(),
  adjClose: doublePrecision("adj_close"),
  currency: text("currency").notNull(),
}, (t) => [
  primaryKey({ columns: [t.symbol, t.date] }),
]);

export const splits = pgTable("splits", {
  symbol: text("symbol").notNull(),
  date: text("date").notNull(),
  ratio: doublePrecision("ratio").notNull(),
}, (t) => [
  primaryKey({ columns: [t.symbol, t.date] }),
]);

export const fxRates = pgTable("fx_rates", {
  quote: text("quote").notNull(),
  date: text("date").notNull(),
  rate: doublePrecision("rate").notNull(),
}, (t) => [
  primaryKey({ columns: [t.quote, t.date] }),
]);

/* ----------------------- property, and the debt against it ---------------- */

export const properties = pgTable("properties", {
  id: serial("id").primaryKey(),
  userId: userId(),
  name: text("name").notNull(),
  address: text("address"),
  countryCode: text("country_code"),
  region: text("region"),
  use: text("use").notNull().default("investment"),
  areaSqm: doublePrecision("area_sqm"),
  currency: text("currency").notNull().default("EUR"),
  contractDate: text("contract_date"),
  completionDate: text("completion_date"),
  handoverDate: text("handover_date"),
  soldDate: text("sold_date"),
  soldPrice: doublePrecision("sold_price"),
  purchasePrice: doublePrecision("purchase_price"),
  landSharePct: doublePrecision("land_share_pct"),
  landShareSource: text("land_share_source"),
  /* --- #48 --- */
  ownershipShare: doublePrecision("ownership_share").notNull().default(1),
  /* --- end #48 --- */
  note: text("note"),
  createdAt: integer("created_at").notNull().default(now),
});

export const propertyCosts = pgTable("property_costs", {
  id: serial("id").primaryKey(),
  userId: userId(),
  propertyId: integer("property_id").notNull()
    .references(() => properties.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  amount: doublePrecision("amount").notNull(),
  currency: text("currency").notNull().default("EUR"),
  dueOn: text("due_on"),
  paidOn: text("paid_on"),
  /* `set null` on both: deleting an imported row must not delete the record of
     a cost. `split_id` is the authoritative one where both are set. */
  transactionId: integer("transaction_id")
    .references(() => transactions.id, { onDelete: "set null" }),
  splitId: integer("split_id")
    .references(() => transactionSplits.id, { onDelete: "set null" }),
  note: text("note"),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  /* CLAIM LOOKUPS, AND THEY ARE A POSTGRES PLAN FIX BEFORE THEY ARE ANYTHING
     ELSE. `transaction_allocations` resolves `claimed_by_kind` with correlated
     subqueries against this table, once per transaction row. On SQLite that is
     cheap and `src/db/allocations.ts` measured it at 48.8 ms — its comment even
     records that an index made the old version SLOWER. Postgres does not skip
     the unreferenced column, and `monthly-spend.sql` FILTERS on the claim, so
     every row pays: measured over 100k buffer hits and a 1.9 s query for 1000 rows,
     seq-scanning this eight-row table 13k times.

     Both dialects get them because `schema-parity.ts` requires it, and because
     an index that is merely unhelpful on SQLite is cheaper than a second
     declaration that has to be remembered. */
  index("pc_user_tx").on(t.userId, t.transactionId),
  index("pc_user_split").on(t.userId, t.splitId),
]);

export const propertyProposalDismissals = pgTable("property_proposal_dismissals", {
  userId: userId(),
  propertyId: integer("property_id").notNull()
    .references(() => properties.id, { onDelete: "cascade" }),
  proposalKey: text("proposal_key").notNull(),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  /* NAMED, AND IT IS THE ONLY CONSTRAINT IN THIS FILE THAT IS. Drizzle derives
     a composite primary key's name from the table plus every column in it, and
     this table's three columns carry it to 64 bytes — one past the 63 Postgres
     keeps. The server truncated it on the way in, said so in a `NOTICE` that
     nothing here reads, and held a name this schema could not name back (khipu-private#163).
     A table has exactly one primary key, so the table's name identifies it and
     the columns, which are the part that made the derived name long, are on the
     line below where a reader wants them anyway. */
  primaryKey({
    name: "property_proposal_dismissals_pk",
    columns: [t.userId, t.propertyId, t.proposalKey],
  }),
]);

export const loans = pgTable("loans", {
  id: serial("id").primaryKey(),
  userId: userId(),
  /** Null for debt that is not secured on a property. */
  propertyId: integer("property_id").references(() => properties.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  lender: text("lender"),
  reference: text("reference"),
  principal: doublePrecision("principal").notNull(),
  currency: text("currency").notNull().default("EUR"),
  annualRate: doublePrecision("annual_rate").notNull().default(0),
  method: text("method").notNull().default("annuity"),
  termMonths: integer("term_months"),
  firstPaymentOn: text("first_payment_on"),
  interestOnlyMonths: integer("interest_only_months").notNull().default(0),
  fixedUntil: text("fixed_until"),
  commitmentRate: doublePrecision("commitment_rate"),
  commitmentFreeUntil: text("commitment_free_until"),
  monthlyFees: doublePrecision("monthly_fees"),
  overpayAllowancePct: doublePrecision("overpay_allowance_pct"),
  indexCode: text("index_code"),
  indexLagMonths: integer("index_lag_months").notNull().default(0),
  status: text("status").notNull().default("active"),
  note: text("note"),
  createdAt: integer("created_at").notNull().default(now),
});

export const loanEvents = pgTable("loan_events", {
  id: serial("id").primaryKey(),
  userId: userId(),
  loanId: integer("loan_id").notNull().references(() => loans.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  date: text("date").notNull(),
  amount: doublePrecision("amount").notNull(),
  transactionId: integer("transaction_id")
    .references(() => transactions.id, { onDelete: "set null" }),
  note: text("note"),
}, (t) => [
  /* CLAIM LOOKUPS, AND THEY ARE A POSTGRES PLAN FIX BEFORE THEY ARE ANYTHING
     ELSE. `transaction_allocations` resolves `claimed_by_kind` with correlated
     subqueries against this table, once per transaction row. On SQLite that is
     cheap and `src/db/allocations.ts` measured it at 48.8 ms — its comment even
     records that an index made the old version SLOWER. Postgres does not skip
     the unreferenced column, and `monthly-spend.sql` FILTERS on the claim, so
     every row pays: measured over 100k buffer hits and a 1.9 s query for 1000 rows,
     seq-scanning this eight-row table 13k times.

     Both dialects get them because `schema-parity.ts` requires it, and because
     an index that is merely unhelpful on SQLite is cheaper than a second
     declaration that has to be remembered. */
  index("le_user_tx").on(t.userId, t.transactionId),
]);

export const propertyInstalments = pgTable("property_instalments", {
  id: serial("id").primaryKey(),
  userId: userId(),
  propertyId: integer("property_id").notNull()
    .references(() => properties.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().default("instalment"),
  dueOn: text("due_on").notNull(),
  baseAmount: doublePrecision("base_amount").notNull(),
  currency: text("currency").notNull().default("EUR"),
  indexCode: text("index_code"),
  indexLagMonths: integer("index_lag_months").notNull().default(0),
  paidOn: text("paid_on"),
  paidAmount: doublePrecision("paid_amount"),
  transactionId: integer("transaction_id")
    .references(() => transactions.id, { onDelete: "set null" }),
  note: text("note"),
}, (t) => [
  /* CLAIM LOOKUPS, AND THEY ARE A POSTGRES PLAN FIX BEFORE THEY ARE ANYTHING
     ELSE. `transaction_allocations` resolves `claimed_by_kind` with correlated
     subqueries against this table, once per transaction row. On SQLite that is
     cheap and `src/db/allocations.ts` measured it at 48.8 ms — its comment even
     records that an index made the old version SLOWER. Postgres does not skip
     the unreferenced column, and `monthly-spend.sql` FILTERS on the claim, so
     every row pays: measured over 100k buffer hits and a 1.9 s query for 1000 rows,
     seq-scanning this eight-row table 13k times.

     Both dialects get them because `schema-parity.ts` requires it, and because
     an index that is merely unhelpful on SQLite is cheaper than a second
     declaration that has to be remembered. */
  index("pi_user_tx").on(t.userId, t.transactionId),
]);

export const propertyValuations = pgTable("property_valuations", {
  id: serial("id").primaryKey(),
  userId: userId(),
  propertyId: integer("property_id").notNull()
    .references(() => properties.id, { onDelete: "cascade" }),
  value: doublePrecision("value").notNull(),
  low: doublePrecision("low"),
  high: doublePrecision("high"),
  currency: text("currency").notNull().default("EUR"),
  asOf: text("as_of").notNull(),
  method: text("method").notNull(),
  source: text("source"),
  url: text("url"),
  confidence: text("confidence"),
  basis: text("basis"),
  useForNetWorth: boolean("use_for_net_worth").notNull().default(false),
  createdAt: integer("created_at").notNull().default(now),
});

export const priceIndex = pgTable("price_index", {
  code: text("code").notNull(),
  month: text("month").notNull(),
  value: doublePrecision("value").notNull(),
}, (t) => [
  primaryKey({ columns: [t.code, t.month] }),
]);

/* ---------------------------- employer equity ---------------------------- */

export const employers = pgTable("employers", {
  id: serial("id").primaryKey(),
  userId: userId(),
  name: text("name").notNull(),
  where: text("where"),
  sharePrice: doublePrecision("share_price"),
  valuation: doublePrecision("valuation"),
  fullyDilutedShares: doublePrecision("fully_diluted_shares"),
  priceCurrency: text("price_currency"),
  priceOn: text("price_on"),
  priceSource: text("price_source"),
  leftOn: text("left_on"),
  website: text("website"),
  watchNews: boolean("watch_news").notNull().default(false),
  newsCheckedAt: text("news_checked_at"),
  note: text("note"),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  /* One row per company, per reader, enforced rather than intended. */
  uniqueIndex("employers_name").on(t.userId, t.name),
]);

export const financingEvents = pgTable("financing_events", {
  id: serial("id").primaryKey(),
  userId: userId(),
  employerId: integer("employer_id").notNull()
    .references(() => employers.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  on: text("on").notNull(),
  url: text("url").notNull(),
  source: text("source").notNull(),
  valuation: doublePrecision("valuation"),
  valuationCurrency: text("valuation_currency"),
  foundAt: text("found_at").notNull(),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  uniqueIndex("financing_events_url").on(t.userId, t.employerId, t.url),
]);

export const grants = pgTable("grants", {
  id: serial("id").primaryKey(),
  userId: userId(),
  employerId: integer("employer_id").notNull()
    .references(() => employers.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  /* Units. NOT shares, and the column name is the point. */
  units: doublePrecision("units").notNull(),
  grantedOn: text("granted_on").notNull(),
  currency: text("currency").notNull().default("EUR"),
  /* Nullable, and null is not zero: zero is a nil-cost plan, null is a plan
     that stated no strike at all. */
  strike: doublePrecision("strike"),
  hurdle: doublePrecision("hurdle"),
  vestingStart: text("vesting_start"),
  cliffMonths: integer("cliff_months"),
  vestingMonths: integer("vesting_months"),
  vestingIntervalMonths: integer("vesting_interval_months"),
  state: text("state").notNull().default("live"),
  stateReason: text("state_reason"),
  note: text("note"),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  index("grants_employer").on(t.userId, t.employerId),
]);

export const liquidations = pgTable("liquidations", {
  id: serial("id").primaryKey(),
  userId: userId(),
  grantId: integer("grant_id").notNull().references(() => grants.id, { onDelete: "cascade" }),
  units: doublePrecision("units").notNull(),
  amount: doublePrecision("amount"),
  currency: text("currency").notNull().default("EUR"),
  gross: doublePrecision("gross"),
  receivedOn: text("received_on"),
  dueOn: text("due_on"),
  /* NO CASCADE, deliberately: deleting an imported row must not delete the
     record of money the reader received. */
  transactionId: integer("transaction_id").references(() => transactions.id, {
    onDelete: "set null",
  }),
  note: text("note"),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  index("liquidations_grant").on(t.userId, t.grantId),
  index("liquidations_transaction").on(t.userId, t.transactionId),
]);

export const tranches = pgTable("tranches", {
  id: serial("id").primaryKey(),
  userId: userId(),
  grantId: integer("grant_id").notNull().references(() => grants.id, { onDelete: "cascade" }),
  vestsOn: text("vests_on").notNull(),
  units: doublePrecision("units").notNull(),
  note: text("note"),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  index("tranches_grant").on(t.userId, t.grantId),
  /* One tranche per grant per day: the date is the identity the read model
     resolves by, and two rows on one date deletes whichever came first. */
  uniqueIndex("tranches_day").on(t.userId, t.grantId, t.vestsOn),
]);

export const pensions = pgTable("pensions", {
  id: text("id").primaryKey(),
  userId: userId(),
  name: text("name").notNull(),
  kind: text("kind"),
  currentValue: doublePrecision("current_value").notNull(),
  monthlyContribution: doublePrecision("monthly_contribution"),
  projectedValue: doublePrecision("projected_value"),
  retirementDate: text("retirement_date"),
  // The day the provider gave `current_value` for. See the SQLite declaration.
  valueDate: text("value_date"),
  note: text("note"),
});

/* ---------------------------------------------------------------------------
   STATE PROVISION (khipu-private#63): an entitlement to income in retirement with no pot
   behind it. THE SHAPE IS THE GUARANTEE. There is no `value`, `balance` or
   `market_value` column here, so there is nowhere to type a current worth, and
   the table is deliberately NOT `pensions`: that one carries `current_value`,
   which `getFinanceData` maps into the shape `netWorth` sums. Nothing maps this
   table into `FinanceData` at all; its one reader is the Retirement reading.
   A figure with no pot behind it cannot be a balance, and giving it one would
   put an invented number into the total this app is least entitled to invent in.
   `amount` is per `period` ("month" | "year"), in `currency`, from `starts_on`.
--------------------------------------------------------------------------- */
export const stateProvisions = pgTable("state_provisions", {
  id: text("id").primaryKey(),
  userId: userId(),
  name: text("name").notNull(),
  amount: doublePrecision("amount").notNull(),
  period: text("period").notNull(),
  startsOn: text("starts_on").notNull(),
  currency: text("currency").notNull(),
  note: text("note"),
});

/* THE TAX PACK'S READER STATE (#46): the SQLite schema's copy carries the argument. */
export const taxResidences = pgTable("tax_residences", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  year: integer("year").notNull(),
  country: text("country").notNull(),
  changedResidence: boolean("changed_residence").notNull().default(false),
}, (t) => [uniqueIndex("tax_residences_user_year").on(t.userId, t.year)]);

export const taxLineMarks = pgTable("tax_line_marks", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  jurisdiction: text("jurisdiction").notNull(),
  year: integer("year").notNull(),
  lineKey: text("line_key").notNull(),
  entered: boolean("entered").notNull().default(false),
  override: doublePrecision("override"),
}, (t) => [uniqueIndex("tax_line_marks_user_pack_line").on(t.userId, t.jurisdiction, t.year, t.lineKey)]);

export const taxDocumentMarks = pgTable("tax_document_marks", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  jurisdiction: text("jurisdiction").notNull(),
  year: integer("year").notNull(),
  documentKey: text("document_key").notNull(),
  gathered: boolean("gathered").notNull().default(false),
  note: text("note"),
}, (t) => [uniqueIndex("tax_document_marks_user_pack_doc").on(t.userId, t.jurisdiction, t.year, t.documentKey)]);

/* --- #47 Tax classification, per reader. The SQLite declaration carries the argument. --- */
export const taxClassifications = pgTable("tax_classifications", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  securityId: text("security_id").notNull(),
  jurisdiction: text("jurisdiction").notNull(),
  value: text("value").notNull(),
  provenance: text("provenance").notNull(),
  confirmed: boolean("confirmed").notNull().default(false),
  citation: text("citation"),
  setAt: text("set_at").notNull(),
}, (t) => [uniqueIndex("tax_classifications_user_security").on(t.userId, t.securityId, t.jurisdiction)]);
/* --- end #47 --- */
/* --- #51 FILED SNAPSHOTS: the SQLite schema's copy carries the argument. --- */
export const taxFiledSnapshots = pgTable("tax_filed_snapshots", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  jurisdiction: text("jurisdiction").notNull(),
  year: integer("year").notNull(),
  filedOn: text("filed_on").notNull(),
  inputs: text("inputs").notNull(),
  /* --- #61 --- The SQLite schema's copy carries the argument. */
  occupation: text("occupation"),
  /* --- end #61 --- */
}, (t) => [uniqueIndex("tax_filed_snapshots_user_pack").on(t.userId, t.jurisdiction, t.year)]);
/* --- end #51 --- */

/* --- #152 WRAPPED SNAPSHOTS (ADR-0042): the SQLite schema's copy carries the
   argument. Written by Wrap alone, once per reader per year, never updated. --- */
export const wrappedSnapshots = pgTable("wrapped_snapshots", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  year: integer("year").notNull(),
  cutoff: text("cutoff").notNull(),
  generatedAt: integer("generated_at").notNull(),
  factsVersion: integer("facts_version").notNull(),
  designVersion: text("design_version").notNull(),
  benchmarks: text("benchmarks").notNull(),
  inputsHash: text("inputs_hash").notNull(),
  facts: text("facts").notNull(),
  syncFailures: text("sync_failures").notNull(),
}, (t) => [uniqueIndex("wrapped_snapshots_user_year").on(t.userId, t.year)]);
/* --- end #152 --- */
/* --- #61 THE YEAR'S OCCUPATION: the SQLite schema's copy carries the argument. --- */
export const taxOccupations = pgTable("tax_occupations", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  year: integer("year").notNull(),
  occupation: text("occupation").notNull(),
}, (t) => [uniqueIndex("tax_occupations_user_year").on(t.userId, t.year)]);
/* --- end #61 --- */

/* --- #58 WORK EXPENSES: the SQLite schema's copy carries the argument. --- */
export const workExpenses = pgTable("work_expenses", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  transactionId: integer("transaction_id").notNull()
    .references(() => transactions.id, { onDelete: "cascade" }),
  /** WRITTEN WHEN THE ROW IS, NEVER READ: every read derives the year from the joined `transactions.date`, because an
   *  import that changes the date does not refresh this copy. Dropping it (and its index) is a migration of its own. */
  year: integer("year").notNull(),
  /** `proposed | confirmed | rejected`. */
  state: text("state").notNull(),
  itemKind: text("item_kind"),
  formLine: text("form_line"),
  workShare: doublePrecision("work_share"),
  usefulLifeYears: integer("useful_life_years"),
  /** `READER | MODEL`: who authored the proposal. */
  author: text("author").notNull(),
  basis: text("basis"),
  runId: text("run_id"),
  setAt: text("set_at").notNull(),
}, (t) => [
  uniqueIndex("work_expenses_user_transaction").on(t.userId, t.transactionId),
  index("work_expenses_user_year_state").on(t.userId, t.year, t.state),
]);
/* --- end #58 --- */

export const goals = pgTable("goals", {
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: userId(),
  name: text("name").notNull(),
  target: doublePrecision("target").notNull(),
  targetDate: text("target_date"),
  note: text("note"),
  /** What the Goal is FOR, when Khipu created it for a reason: only `"emergency"` so far.
   *  Null for every Goal a reader made by hand. It is how the emergency candidate is known
   *  to be taken up without matching on a name. */
  purpose: text("purpose"),
});

export const goalFunding = pgTable("goal_funding", {
  userId: userId(),
  goalId: text("goal_id").notNull().references(() => goals.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
}, (t) => [
  primaryKey({ columns: [t.goalId, t.accountId] }),
  /* AN ACCOUNT FUNDS AT MOST ONE GOAL, and this index is what makes it
     impossible rather than discouraged: an account linked to two goals would
     report its balance as the progress of each, and any total across goals
     would count that money twice. */
  uniqueIndex("goal_funding_account").on(t.userId, t.accountId),
]);

export const meta = pgTable("meta", {
  /* One profile row per user, and the primary key IS the foreign key. */
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  currency: text("currency").notNull().default("EUR"),
  residence: text("residence"),
  marginalRate: doublePrecision("marginal_rate"),
  marginalRateSource: text("marginal_rate_source").notNull().default("derived"),
  taxInputs: text("tax_inputs"),
  preferences: text("preferences"),
  taxNotes: text("tax_notes"),
  occupation: text("occupation"),
  /* TEXT, not an epoch integer, and it stays text. The one timestamp in this
     schema that is written as a string; changing it here would be a second
     source of truth about what "updated" means. */
  updatedAt: text("updated_at"),
});

/** `schema.ts` carries the argument for every column here: one row per user, Source AND Route, and the
 *  `application` route that is not a Source (#79). */
export const connections = pgTable("connections", {
  id: serial("id").primaryKey(),
  userId: userId(),
  sourceId: text("source_id").notNull(),
  route: text("route").notNull().default("api"),
  label: text("label"),
  secret: text("secret"),
  fingerprint: text("fingerprint"),
  status: text("status").notNull().default("unconfigured"),
  statusDetail: text("status_detail"),
  lastTestedAt: integer("last_tested_at"),
  lastSyncedAt: integer("last_synced_at"),
  createdAt: integer("created_at").notNull().default(now),
  appId: text("app_id"),
  keyAlgorithm: text("key_algorithm"),
  keyType: text("key_type"),
  keyCreatedAt: integer("key_created_at"),
  feed: text("feed"),
  lastDay: text("last_day"),
  keyRevokedAt: integer("key_revoked_at"),
  rateLimitedAt: integer("rate_limited_at"),
}, (t) => [
  /* Per user, NOT global: a global unique on `source_id` would mean the second
     person to connect a bank overwrites the first's encrypted API key. Per ROUTE
     too, because bunq holds an API Connection and an Aggregator one at once. */
  uniqueIndex("connections_user_source_route").on(t.userId, t.sourceId, t.route),
]);

/** A Consent beside a bank's Aggregator Connection; `schema.ts` carries the argument. */
export const consents = pgTable("consents", {
  id: serial("id").primaryKey(),
  userId: userId(),
  connectionId: integer("connection_id").notNull()
    .references(() => connections.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull(),
  validUntil: integer("valid_until").notNull(),
  accounts: text("accounts").notNull().default("[]"),
  status: text("status").notNull().default("active"),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [
  uniqueIndex("consents_connection").on(t.connectionId),
  index("consents_user_idx").on(t.userId),
]);

/** The single-use, expiring state of a consent in flight; `schema.ts` carries the argument. */
export const consentStates = pgTable("consent_states", {
  stateHash: text("state_hash").primaryKey(),
  userId: userId(),
  sourceId: text("source_id").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: integer("created_at").notNull().default(now),
}, (t) => [index("consent_states_user_idx").on(t.userId)]);

/** One comparison line (#85); `schema.ts` carries the argument, and why the lines are kept and never pruned. */
export const routeComparisons = pgTable("route_comparisons", {
  id: serial("id").primaryKey(),
  userId: userId(),
  sourceId: text("source_id").notNull(),
  accountId: text("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  day: text("day").notNull(), // YYYY-MM-DD
  comparedOn: text("compared_on").notNull(), // YYYY-MM-DD
  comparedAt: integer("compared_at").notNull(),
  apiRows: integer("api_rows").notNull(),
  apiSum: doublePrecision("api_sum").notNull(),
  aggregatorRows: integer("aggregator_rows").notNull(),
  aggregatorSum: doublePrecision("aggregator_sum").notNull(),
  apiBalance: doublePrecision("api_balance"),
  aggregatorBalance: doublePrecision("aggregator_balance"),
  apiInternal: integer("api_internal"),
  aggregatorInternal: integer("aggregator_internal"),
}, (t) => [
  uniqueIndex("route_comparisons_line").on(t.userId, t.accountId, t.day, t.comparedOn),
  index("route_comparisons_source_idx").on(t.userId, t.sourceId),
]);

export const aiCalls = pgTable("ai_calls", {
  id: serial("id").primaryKey(),
  userId: userId(),
  task: text("task").notNull(),
  model: text("model").notNull(),
  promptTokens: integer("prompt_tokens").notNull().default(0),
  completionTokens: integer("completion_tokens").notNull().default(0),
  costUsd: doublePrecision("cost_usd").notNull().default(0),
  itemCount: integer("item_count").notNull().default(0),
  /** Prompt tokens served from the provider's cache; 0 when none were reported. */
  cachedTokens: integer("cached_tokens").notNull().default(0),
  /** Prompt tokens this call wrote to the cache; 0 when none were reported. */
  cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
  ranAt: integer("ran_at").notNull().default(now),
});

export const appSettings = pgTable("app_settings", {
  userId: userId(),
  key: text("key").notNull(),
  value: text("value").notNull(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.key] }),
]);

export const imports = pgTable("imports", {
  id: serial("id").primaryKey(),
  userId: userId(),
  source: text("source").notNull(),
  accountId: text("account_id"),
  fileName: text("file_name"),
  rowsInserted: integer("rows_inserted").notNull().default(0),
  rowsSkipped: integer("rows_skipped").notNull().default(0),
  periodFrom: text("period_from"),
  periodTo: text("period_to"),
  ranAt: integer("ran_at").notNull().default(now),
  note: text("note"),
  /* JSON in a text column, as over there. Graded and parsed by
     `src/lib/sources/warnings.ts`; nothing else may write it. */
  warnings: text("warnings"),
});
