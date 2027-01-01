import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import {
  check, index, integer, numeric as sqliteNumeric, primaryKey, real, sqliteTable, text,
  unique, uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  doublePrecision, integer as pgInteger, jsonb, numeric,
  check as pgCheck, index as pgIndex, pgSchema as pgNamedSchema, pgTable,
  primaryKey as pgPrimaryKey, unique as pgUnique,
  uniqueIndex as pgUniqueIndex, serial, text as pgText,
} from "drizzle-orm/pg-core";
import * as sqliteSchema from "@/db/schema";
import * as pgSchema from "@/db/schema.pg";
import {
  compareSchemas, formatDifferences, pgTablesOf, sqliteTablesOf,
} from "@/db/schema-parity";

/* ---------------------------------------------------------------------------
   The column added to one schema and forgotten in the other.

   `src/db/schema.ts` and `src/db/schema.pg.ts` describe the same 42 tables and
   nothing links them. Drizzle ships its dialects with separate table builders,
   so there is no shared declaration to derive one from the other — which means
   the default behaviour of two 2,000-line files is to drift, and the place the
   drift shows up is a self-hosted deployment with a real financial history in it.

   SO THE FIRST TEST IN THIS FILE IS THE DELIVERABLE and the rest of them are
   what makes it trustworthy. `compareSchemas` takes its two schemas as
   PARAMETERS rather than importing them, for exactly one reason: a comparator
   pointed only at the real pair can be wrong in the direction that passes, and
   nothing about a green run would say so. Every class of divergence it claims
   to catch is therefore fed to it deliberately, as a pair of two-column tables
   whose only difference is the one being asserted.

   IT COMPARES DECLARATIONS, NOT DATABASES. `scripts/schema-check.ts` asks
   "is the real database what the schema says", which needs the real database.
   This asks "do the two schemas say the same thing", which needs neither a
   Postgres process nor a network — so it runs in CI, where per ADR-0004 there
   will never be a Postgres. That is the whole reason this check is the one
   closing the largest part of that coverage gap, and it is why it lives in the
   unit suite rather than in a script: `npm run test:unit` is already a required
   step in `.github/workflows/ci.yml`, and a check nobody is obliged to run is
   not a check.

   THE "MISSING IS A FAILURE, EXTRA IS A REMARK" RULE DOES NOT CARRY OVER, and
   that is deliberate rather than an oversight. `schema-check.ts` compares a
   declaration against a live database, where an extra index is usually a
   leftover somebody added by hand. Here both sides are declarations and parity
   is symmetric: a column that exists only on Postgres is exactly as much of a
   defect as one that exists only on SQLite, because one of the two adapters
   will be reading a shape the other cannot produce. Both directions fail.
--------------------------------------------------------------------------- */

/* A minimal faithful pair, used as the control and as the base every synthetic
   divergence below is a one-line edit away from. Small on purpose: a synthetic
   case that fails for two reasons proves nothing about either. */
const sqliteBase = sqliteTable("t", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
});
const pgBase = pgTable("t", {
  id: serial("id").primaryKey(),
  name: pgText("name").notNull(),
});

/**
 * The report a reader would actually see, so an assertion matches on the
 * sentence that gets printed rather than on an internal field.
 */
const reportOf = (left: Record<string, unknown>, right: Record<string, unknown>) =>
  formatDifferences(compareSchemas(left, right));

/* --------------------------- the actual schemas -------------------------- */

test("THE TWO SCHEMA DEFINITIONS AGREE, table for table and column for column", () => {
  const differences = compareSchemas(sqliteSchema, pgSchema);

  assert.deepEqual(differences, [],
    "src/db/schema.ts and src/db/schema.pg.ts have diverged. Nothing derives "
    + "one from the other, so this is the only thing that would have said so:\n"
    + formatDifferences(differences));
});

test("and the pair being compared is the real one — 55 tables, not an empty namespace", () => {
  /* THE FAILURE THIS GUARDS IS THE QUIET ONE. `compareSchemas({}, {})` returns
     no differences and is indistinguishable from a green run, so a typo'd
     import, a renamed export or a module that threw on load would leave the
     test above passing for ever while checking nothing. The count comes from
     ADR-0004. */
  assert.equal(sqliteTablesOf(sqliteSchema).size, 55,
    "ADR-0004 says 42 tables ADR-0008 added `health_scores` ADR-0009 `api_audit` and ADR-0010 `personal_access_tokens` and `idempotency_keys` (khipu-private#241) `staged_imports` (khipu-private#249) `state_provisions` (khipu-private#63) `link_intents` (khipu-private#310) and the Tax pack's three (#46) and `tax_classifications` (#47) and its filed snapshots (#51) and `work_expenses` (#58) and `tax_occupations` (#61) and `consents` and `consent_states` (#79) and `route_comparisons` (#85) and `removed_identities` (ADR-0040) and `security_labels` (ADR-0041) and `wrapped_snapshots` (ADR-0042) and `app_sessions`, `app_session_codes` and `app_session_tokens` (ADR-0045), less `work_expenses` (#175) and `tax_classifications` (#176) and `financing_events` (#179) and `goals`, `goal_funding` and `state_provisions` (#173) and `advice` (#174) and the Tax pack's three, its filed snapshots and `tax_occupations` (#177) and `ai_calls` (#180), plus `precomputed_results` and `precomputed_counters` (ADR-0050); a different number means a table was added "
    + "without the ADR being reconciled, or this import is wrong");
  assert.equal(pgTablesOf(pgSchema).size, 55);
});

/* ------------------------------- the control ----------------------------- */

test("a faithful transliteration reports nothing, so a green run means something", () => {
  assert.deepEqual(compareSchemas({ t: sqliteBase }, { t: pgBase }), []);
});

/* ------------------------------- the tables ------------------------------ */

test("a table on one side only fails, and it fails in BOTH directions", () => {
  const extra = sqliteTable("only_sqlite", { id: text("id").primaryKey() });
  const pgExtra = pgTable("only_pg", { id: pgText("id").primaryKey() });

  assert.match(reportOf({ t: sqliteBase, extra }, { t: pgBase }),
    /only_sqlite[\s\S]*postgres/i);
  assert.match(reportOf({ t: sqliteBase }, { t: pgBase, pgExtra }),
    /only_pg[\s\S]*sqlite/i);
});

/* ------------------------------ the columns ------------------------------ */

test("A COLUMN ADDED TO ONE SCHEMA ONLY FAILS — the acceptance criterion, both ways round", () => {
  const sqliteWithExtra = sqliteTable("t", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    note: text("note"),
  });
  const pgWithExtra = pgTable("t", {
    id: serial("id").primaryKey(),
    name: pgText("name").notNull(),
    note: pgText("note"),
  });

  assert.match(reportOf({ t: sqliteWithExtra }, { t: pgBase }), /note.*postgres/i);
  assert.match(reportOf({ t: sqliteBase }, { t: pgWithExtra }), /note.*sqlite/i);
});

test("a nullability difference fails, because a NOT NULL on one side is a write that only works on the other", () => {
  const nullable = pgTable("t", {
    id: serial("id").primaryKey(),
    name: pgText("name"),
  });

  assert.match(reportOf({ t: sqliteBase }, { t: nullable }), /name.*null/i);
});

test("a default difference fails, including one that is merely a different literal", () => {
  const sqliteDefault = sqliteTable("t", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    currency: text("currency").notNull().default("EUR"),
  });
  const pgDefault = pgTable("t", {
    id: serial("id").primaryKey(),
    currency: pgText("currency").notNull().default("USD"),
  });
  const pgNoDefault = pgTable("t", {
    id: serial("id").primaryKey(),
    currency: pgText("currency").notNull(),
  });

  assert.match(reportOf({ t: sqliteDefault }, { t: pgDefault }), /default.*EUR.*USD/s);
  assert.match(reportOf({ t: sqliteDefault }, { t: pgNoDefault }), /default/i);
});

test("an application-side `$defaultFn` that only one side has fails, because the ids would differ in kind", () => {
  /* Five tables mint their own text id with `crypto.randomUUID()` — not the
     nine that have a text primary key, and not the seven whose text primary
     key is called `id`. It is not a
     database default and no dialect knows about it, so a Postgres column that
     merely looks the same would leave the id to whoever inserts — which is a
     NOT NULL violation on the first write, or worse, a caller inventing a
     format. Drizzle records it as `hasDefault` with no `default`, so nothing
     else in this file would have noticed. */
  const withFn = sqliteTable("t", {
    id: text("id").primaryKey().$defaultFn(() => "x"),
  });
  const without = pgTable("t", { id: pgText("id").primaryKey() });

  assert.match(reportOf({ t: withFn }, { t: without }), /default/i);
});

/* -------------------------------- the types ------------------------------ */

test("MONEY STAYS A FLOAT: `real` pairs with `double precision` and with nothing else", () => {
  /* ADR-0004 is explicit that the 56 `real` columns become `double precision`
     and NOT `numeric`, so that a figure moving during the data migration means
     a migration bug and nothing else. `numeric` is the tempting "fix" and it is
     the one this map has to refuse: `pg` returns it as a string, so the two
     adapters would hand callers different types for the same column.

     Asserted rather than trusted to the comment, because the transliteration
     is 56 opportunities to be helpful. */
  const money = sqliteTable("t", { amount: real("amount").notNull() });
  const asDouble = pgTable("t", { amount: doublePrecision("amount").notNull() });
  const asNumeric = pgTable("t", { amount: numeric("amount").notNull() });

  assert.deepEqual(compareSchemas({ t: money }, { t: asDouble }), []);
  assert.match(reportOf({ t: money }, { t: asNumeric }), /double precision/i);
});

test("an incompatible type fails and names both sides, rather than saying only that they differ", () => {
  const asReal = sqliteTable("t", { v: real("v").notNull() });
  const asText = pgTable("t", { v: pgText("v").notNull() });

  const report = reportOf({ t: asReal }, { t: asText });
  assert.match(report, /real/i);
  assert.match(report, /text/i);
});

test("AN UNMAPPED TYPE PAIRING IS A FAILURE, not a shrug — the first new column type is told to extend the map", () => {
  /* THE LAZY COMPARATOR IS THE ONE THAT PASSES FOR EVER. A pairing the map has
     no rule for is the exact moment coverage silently stops, so it fails, it
     names both types, and it says where to add the rule. A `blob` was the example
     until khipu-private#249 gave it a rule (`bytea`), so the example is `numeric` now: this is
     what happens to whoever adds the first column of a type the map lacks. */
  const asBlob = sqliteTable("t", { v: sqliteNumeric("v").notNull() });
  const asJsonb = pgTable("t", { v: jsonb("v").notNull() });

  const report = reportOf({ t: asBlob }, { t: asJsonb });
  assert.match(report, /numeric/i);
  assert.match(report, /jsonb/i);
  assert.match(report, /schema-parity/,
    "an unknown pairing must say where the rule goes, or the reader's only "
    + "option is to guess or to delete the check");
});

test("an autoincrement primary key must be sequence-backed, and a plain integer will not do", () => {
  /* The 25 autoincrement integer primary keys become sequences. A bare
     `integer` primary key on Postgres typechecks, accepts every insert the
     query builder writes with an explicit id, and fails on the first one that
     leaves the id out — which is every insert the app actually makes. */
  const plain = pgTable("t", {
    id: pgInteger("id").primaryKey(),
    name: pgText("name").notNull(),
  });

  assert.match(reportOf({ t: sqliteBase }, { t: plain }), /serial/i);
});

/* ----------------------- indexes and unique constraints ------------------ */

test("an index present on one side only fails", () => {
  const withIndex = sqliteTable("t", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
  }, (t) => [index("t_name").on(t.name)]);

  assert.match(reportOf({ t: withIndex }, { t: pgBase }), /t_name/);
});

test("an index that exists on both sides but over different columns fails", () => {
  const onName = sqliteTable("t", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
  }, (t) => [index("t_name").on(t.name)]);
  const onId = pgTable("t", {
    id: serial("id").primaryKey(),
    name: pgText("name").notNull(),
  }, (t) => [pgIndex("t_name").on(t.id)]);

  assert.match(reportOf({ t: onName }, { t: onId }), /t_name/);
});

test("a unique index that is merely an index on the other side fails, because uniqueness is the constraint", () => {
  const unique = sqliteTable("t", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
  }, (t) => [uniqueIndex("t_name").on(t.name)]);
  const notUnique = pgTable("t", {
    id: serial("id").primaryKey(),
    name: pgText("name").notNull(),
  }, (t) => [pgIndex("t_name").on(t.name)]);

  assert.match(reportOf({ t: unique }, { t: notUnique }), /unique/i);
});

test("a partial index whose predicate differs fails, which is the shape `categories` depends on twice", () => {
  /* `categories` carries two partial unique indexes because SQLite holds that
     NULL is not equal to itself, so the composite that looks right leaves every
     top-level category unconstrained. Postgres agrees about the NULL, so both
     indexes have to survive the transliteration WITH their predicates — and a
     predicate quietly dropped is a duplicate `Rent` in the half of the table
     almost every row lives in. */
  const isNull = sqliteTable("t", {
    parentId: text("parent_id"),
    slug: text("slug").notNull(),
  }, (t) => [uniqueIndex("t_root").on(t.slug).where(sql`${t.parentId} IS NULL`)]);
  const isNotNull = pgTable("t", {
    parentId: pgText("parent_id"),
    slug: pgText("slug").notNull(),
  }, (t) => [
    pgUniqueIndex("t_root").on(t.slug).where(sql`${t.parentId} IS NOT NULL`),
  ]);

  assert.match(reportOf({ t: isNull }, { t: isNotNull }), /t_root/);
});

test("a column-level unique constraint present on one side only fails", () => {
  /* `users.auth0_sub` is the only one, and it is load-bearing: without it two
     Auth0 identities can resolve to the same surrogate id. */
  const unique = sqliteTable("t", { sub: text("sub").unique() });
  const plain = pgTable("t", { sub: pgText("sub") });

  assert.match(reportOf({ t: unique }, { t: plain }), /unique/i);
});

test("a composite primary key over different columns fails", () => {
  /* Eight tables have one, and on two of them it is what makes double-counting
     structurally impossible rather than merely discouraged. */
  const byBoth = sqliteTable("t", {
    a: text("a").notNull(),
    b: text("b").notNull(),
  }, (t) => [primaryKey({ columns: [t.a, t.b] })]);
  const byOne = pgTable("t", {
    a: pgText("a").notNull(),
    b: pgText("b").notNull(),
  }, (t) => [pgPrimaryKey({ columns: [t.a] })]);

  assert.match(reportOf({ t: byBoth }, { t: byOne }), /primary key/i);
});

test("a check constraint present on one side only fails, though neither schema has one yet", () => {
  /* COMPARED BECAUSE THE COST OF COMPARING NOTHING IS NOTHING. A constraint
     enforced in production and absent from the test store is a write the suite
     accepts and production rejects, and there would be no other sign. */
  const constrained = sqliteTable("t", {
    amount: real("amount").notNull(),
  }, (t) => [check("t_amount_signed", sql`${t.amount} <> 0`)]);
  const unconstrained = pgTable("t", {
    amount: doublePrecision("amount").notNull(),
  });

  assert.match(reportOf({ t: constrained }, { t: unconstrained }), /check/i);
});

test("and one whose expression differs fails too, rather than matching on the name", () => {
  const notZero = sqliteTable("t", {
    amount: real("amount").notNull(),
  }, (t) => [check("t_amount", sql`${t.amount} <> 0`)]);
  const positive = pgTable("t", {
    amount: doublePrecision("amount").notNull(),
  }, (t) => [pgCheck("t_amount", sql`${t.amount} > 0`)]);

  assert.match(reportOf({ t: notZero }, { t: positive }), /check constraint differs/i);
});

/* ----------------------------- foreign keys ------------------------------ */

test("a foreign key present on one side only fails", () => {
  const parent = sqliteTable("parent", { id: text("id").primaryKey() });
  const pgParent = pgTable("parent", { id: pgText("id").primaryKey() });

  const child = sqliteTable("child", {
    parentId: text("parent_id").notNull().references(() => parent.id),
  });
  const pgChild = pgTable("child", {
    parentId: pgText("parent_id").notNull(),
  });

  assert.match(reportOf({ parent, child }, { pgParent, pgChild }),
    /foreign key/i);
});

test("A FOREIGN KEY WHOSE `ON DELETE` DIFFERS FAILS — the bug `scripts/schema-check.ts` was written for", () => {
  /* THIS IS THE MOST IMPORTANT CASE IN THIS FILE. `categories.parent_id` was
     added by `ALTER TABLE ADD COLUMN`, the column landed and its foreign key
     did not; the migration reported success, the row counts were unchanged, and
     nothing caught it for an entire feature. A check that compared only column
     names would have called it a match.

     The direction matters as much as the presence. `cascade` where the schema
     says `set null` is the failure that shaped the whole schema file: deleting
     a category silently deleted every rule pointing at it — dozens of patterns
     a reader had approved one at a time, gone with no warning and no way back.
     On Postgres it would be the same delete, against the real history. */
  const parent = sqliteTable("parent", { id: text("id").primaryKey() });
  const pgParent = pgTable("parent", { id: pgText("id").primaryKey() });

  const setNull = sqliteTable("child", {
    parentId: text("parent_id").references(() => parent.id, { onDelete: "set null" }),
  });
  const cascade = pgTable("child", {
    parentId: pgText("parent_id").references(() => pgParent.id, { onDelete: "cascade" }),
  });

  const report = reportOf({ parent, child: setNull }, { pgParent, pgChild: cascade });
  assert.match(report, /set null/i);
  assert.match(report, /cascade/i);
});

test("a foreign key pointing at a different table fails even when the action matches", () => {
  const parent = sqliteTable("parent", { id: text("id").primaryKey() });
  const other = sqliteTable("other", { id: text("id").primaryKey() });
  const pgParent = pgTable("parent", { id: pgText("id").primaryKey() });
  const pgOther = pgTable("other", { id: pgText("id").primaryKey() });

  const toParent = sqliteTable("child", {
    ref: text("ref").references(() => parent.id, { onDelete: "cascade" }),
  });
  const toOther = pgTable("child", {
    ref: pgText("ref").references(() => pgOther.id, { onDelete: "cascade" }),
  });

  assert.match(
    reportOf({ parent, other, child: toParent }, { pgParent, pgOther, pgChild: toOther }),
    /foreign key/i);
});

/* ------------------------------- the output ------------------------------ */

test("the report names the table and the column, so a failure is actionable without a debugger", () => {
  const sqliteWithExtra = sqliteTable("accounts", {
    id: text("id").primaryKey(),
    institution: text("institution"),
  });
  const pgMissing = pgTable("accounts", { id: pgText("id").primaryKey() });

  const [only, ...rest] = compareSchemas({ t: sqliteWithExtra }, { t: pgMissing });
  assert.deepEqual(rest, [], "one edit should produce one finding, not a cascade");
  assert.equal(only?.table, "accounts");
  assert.equal(only?.subject, "institution");
  assert.match(formatDifferences([only!]), /accounts[\s\S]*institution/);
});

test("AN APPLICATION DEFAULT IS COMPARED BY ITS BODY, not merely by existing on both sides", () => {
  /* The hole this closes: every `$defaultFn` used to reduce to one token, so
     two columns that mint their ids in completely different ways compared
     equal. That was live on the five id columns — the one property nothing
     else in this repo would have checked, since a `$defaultFn` is invisible to
     the database and therefore to `scripts/schema-check.ts`. */
  const sqlite = sqliteTable("t", { id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()) });
  const pg = pgTable("t", { id: pgText("id").primaryKey().$defaultFn(() => "always-the-same") });

  assert.match(reportOf({ t: sqlite }, { t: pg }), /default differs/);
  assert.match(reportOf({ t: sqlite }, { t: pg }), /randomuuid/);
});

test("and the same body on both sides is still no difference, so the strictness stays cheap", () => {
  const sqlite = sqliteTable("t", { id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()) });
  const pg = pgTable("t", { id: pgText("id").primaryKey().$defaultFn(() => crypto.randomUUID()) });

  assert.deepEqual(compareSchemas({ t: sqlite }, { t: pg }), []);
});

test("A NON-DEFAULT INDEX ORDERING FAILS, because SQLite cannot express one at all", () => {
  /* Drizzle's SQLite dialect has no `.desc()` on an index column, so a
     descending Postgres index is not a difference in spelling — it is a shape
     the test store is incapable of holding, comparing clean. */
  const sqlite = sqliteTable("t", { a: text("a") }, (t) => [index("t_a").on(t.a)]);
  const pg = pgTable("t", { a: pgText("a") }, (t) => [pgIndex("t_a").on(t.a.desc())]);

  assert.match(reportOf({ t: sqlite }, { t: pg }), /index columns differ/);
  assert.match(reportOf({ t: sqlite }, { t: pg }), /desc/);
});

test("but the DEFAULT ordering is silence, or all 27 indexes in this schema would fail", () => {
  /* Drizzle fills `indexConfig` in on every Postgres index column, so an
     untouched `.on(t.x)` arrives as ascending-nulls-last rather than as
     nothing. Ascending with nulls last is what both stores do when nobody
     says otherwise. */
  const sqlite = sqliteTable("t", { a: text("a") }, (t) => [index("t_a").on(t.a)]);
  const pg = pgTable("t", { a: pgText("a") }, (t) => [pgIndex("t_a").on(t.a.asc().nullsLast())]);

  assert.deepEqual(compareSchemas({ t: sqlite }, { t: pg }), []);
});

test("A TABLE IN A NAMED POSTGRES SCHEMA IS NOT THE SQLITE TABLE OF THAT NAME", () => {
  /* Nothing does this today and the cost of asking is nil. Left uncompared, a
     table moved into another Postgres schema matched column for column while
     the two stores held the same rows at two different addresses. */
  const sqlite = sqliteTable("t", { a: text("a") });
  const pg = pgNamedSchema("elsewhere").table("t", { a: pgText("a") });

  assert.match(reportOf({ t: sqlite }, { t: pg }), /elsewhere/);
});

test("a table-level `unique(...)` constraint present on one side only fails", () => {
  /* Neither schema has one yet — the existing uniqueness is column-level
     `.unique()` and named unique INDEXES. Asserted anyway, because the
     comparator carries a `uniqueConstraints` branch and an untested branch is
     the one that quietly stops working. */
  const sqlite = sqliteTable("t",
    { a: text("a"), b: text("b") },
    (t) => [unique("t_a_b").on(t.a, t.b)]);
  const pg = pgTable("t", { a: pgText("a"), b: pgText("b") });

  assert.match(reportOf({ t: sqlite }, { t: pg }), /t_a_b/);
});

test("and it fails in the other direction too, where only Postgres constrains the pair", () => {
  const sqlite = sqliteTable("t", { a: text("a"), b: text("b") });
  const pg = pgTable("t",
    { a: pgText("a"), b: pgText("b") },
    (t) => [pgUnique("t_a_b").on(t.a, t.b)]);

  assert.match(reportOf({ t: sqlite }, { t: pg }), /t_a_b/);
});

test("and one whose columns differ fails, rather than matching on the name alone", () => {
  const sqlite = sqliteTable("t",
    { a: text("a"), b: text("b") },
    (t) => [unique("t_pair").on(t.a, t.b)]);
  const pg = pgTable("t",
    { a: pgText("a"), b: pgText("b") },
    (t) => [pgUnique("t_pair").on(t.a)]);

  assert.match(reportOf({ t: sqlite }, { t: pg }), /t_pair/);
});
