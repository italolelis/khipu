/**
 * THE SCRIPTS THAT MAY REACH STORAGE, EACH WITH ITS REASON. khipu-private#258, ADR-0009.
 *
 * Every other file in `scripts/` is a driving adapter like a server action: it
 * names an Actor (`systemCtx` from `./_scope`) and calls a Service Operation, so
 * what it writes is audited as SYSTEM. The import-graph guard covers them, and
 * THIS FILE IS THE ONLY WAY OUT of it: a script is not exempt because it is
 * inconvenient, it is exempt because storage is what it is FOR, and the reason
 * is written here where a reviewer adding to the list has to read the others.
 *
 * TWO LISTS, because the reasons differ in kind:
 *
 *   STORAGE_TOOLS  builds, migrates, checks or backs up the database itself. An
 *                  Operation runs inside a store that already exists and has
 *                  its schema; these are what make one, so they cannot be
 *                  expressed through one. They write no audit rows by design:
 *                  the schema and the data they change are the audit log's own
 *                  ground.
 *   DIAGNOSTICS    run against a COPY of the database (`VACUUM INTO .tmp/…`), to
 *                  answer a question a fixture cannot. They repoint `KHIPU_DB`
 *                  before importing anything that reaches `@/db`, assert the
 *                  connection's filename, and reach for the SQLite client to do
 *                  both. Where they call domain logic that has an Operation they
 *                  call that (`crypto-price-check`); where they must NOT — a model
 *                  call that records spend is a write, wrong in a diagnostic —
 *                  they call the client directly and say so.
 *
 * A KEY IS A REPO-RELATIVE PATH, so the guard can match it against what it walks
 * with no normalising. Adding a script that touches storage means adding it here
 * with a reason; adding a script that does not needs nothing.
 *
 * This file imports nothing: the guard reads it, and it must stay safe to import
 * from a test that has not repointed any database.
 */

export const STORAGE_TOOLS: Readonly<Record<string, string>> = {
  "scripts/migrate-categories-fk.ts": "Hand-written schema migration of a live SQLite file: gives categories.parent_id its foreign key and the sibling-scoped unique indexes.",
  "scripts/migrate-data.ts": "Copies the existing SQLite history into Postgres, once, and verifies it: reads and writes both engines directly by design.",
  "scripts/migrate-employer-website.ts": "Hand-written schema migration of a live SQLite file (one ALTER on employers), because db:push recreates tables and lost rows.",
  "scripts/migrate-financing-news.ts": "Hand-written schema migration of a live SQLite file (employers columns and a table), because db:push recreates tables and lost rows.",
  "scripts/migrate-leaver.ts": "Hand-written schema migration of a live SQLite file (employers columns), because db:push recreates tables and lost rows.",
  "scripts/migrate-multitenancy.ts": "Rebuilds a single-tenant SQLite database as a multi-tenant one; it is what creates the user ids an Operation's Actor needs.",
  "scripts/migrate-payout-gross.ts": "Hand-written schema migration of a live SQLite file (payout columns), because db:push recreates tables and lost rows.",
  "scripts/migrate-pg.ts": "Applies the Postgres migration chain to the Postgres the environment names; it builds the store an Operation runs in.",
  "scripts/migrate-property-claim.ts": "Hand-written schema migration of a live SQLite file (property_costs columns and a rebuilt view), in place, never a recreate.",
  "scripts/migrate-property.ts": "Hand-written schema migration of a live SQLite file: replaces real_estate and liabilities with the property tables.",
  "scripts/migrate-subscriptions.ts": "Hand-written schema migration of a live SQLite file: adds the subscriptions tables, because db:push would delete the transactions.",
  "scripts/migrations-check.ts": "Applies the migration chain to an empty database and diffs it against the schema declaration.",
  "scripts/migrations-generate.ts": "Derives the baseline migrations from both schema declarations: it reads the schema, not data.",
  "scripts/schema-check.ts": "Diffs a database's actual shape against the declared schema.",
  "scripts/schema-parity.ts": "Compares the SQLite and Postgres schema declarations table by table.",
  "scripts/db-push.ts": "Applies schema changes behind a VACUUM INTO backup and a row-count comparison (AGENTS.md § Schema changes).",
  "scripts/verify-data.ts": "Proves a migrated Postgres holds the history the SQLite file holds: reads both engines directly.",
  "scripts/verify-snapshot.ts": "Proves a pg_dump/pg_restore round trip: counts per table and every sequence, read from two Postgres databases directly.",
  "scripts/test-db.ts": "Builds the throwaway test store from the migration chain, on either adapter.",
  "scripts/test-pg.ts": "Runs the unit suite against Postgres one file per process, owning the database lifecycle.",
  "scripts/audit-property.ts": "Acceptance audit of the property tables on a COPY of the database (it creates a property there); SQLite-only by design.",
  "scripts/validate.ts": "Pure schema check of a dashboard JSON file with zod; touches no database, listed only because it imports lib/schema directly.",
  /* --- #76 --- */
  "scripts/enablebanking-probe.ts":
    "The Aggregator spike: a read-only probe of a bank through Enable Banking. Touches no database; listed because it calls the client and mapper in lib/aggregators directly, since an Operation would need the Connection and import this spike informs.",
  /* --- end #76 --- */
  /* --- #84 --- */
  "scripts/rekey-bunq-accounts.ts":
    "One-off re-key of bunq's accounts from bunq's id to the IBAN (ADR-0015): rewrites accounts.source_key, a key the schema owns, beneath every Operation like the hand-written migrations. Refuses data/ without --real-database, and compares row counts per table before and after.",
  /* --- end #84 --- */
};

export const DIAGNOSTICS: Readonly<Record<string, string>> = {
  "scripts/valuation-check.ts":
    "Runs on a copy. Calls the valuation task and its validator directly: the Operation around them records spend and stores the result, and this check exists to see the raw reply. Reads only.",
  "scripts/crypto-price-check.ts":
    "Runs on a copy. Prices and measures through Operations (`syncPricesNow`, `getPerformance`) as SYSTEM; keeps two raw SELECTs on the copy and the filename assertion, which need the SQLite client.",
};

/** Every path either list names, for a guard that wants one set. */
export const STORAGE_EXEMPT: ReadonlySet<string> = new Set([
  ...Object.keys(STORAGE_TOOLS),
  ...Object.keys(DIAGNOSTICS),
]);
