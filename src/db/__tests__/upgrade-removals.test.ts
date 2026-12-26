import assert from "node:assert/strict";
import { after, test } from "node:test";
import Database from "better-sqlite3";
import { composeDatabase } from "../../../scripts/compose-postgres";
import { resolveDatabaseConfig } from "@/db/config";
import {
  applyMigrations,
  currentVersion,
  migrationsIn,
  pgDriver,
  sqliteDriver,
  type MigrationDriver,
} from "@/db/migrate";
import { clientFor, dropScratch, environment, prepareScratch } from "../__live__/_server";

/* ---------------------------------------------------------------------------
   THE UPGRADE THAT REMOVES TAX, GOALS, INSIGHTS AND THE MODEL LOSES NOTHING
   ELSE (#181, spec #170, ADR-0043, ADR-0044).

   Migrations 000039 to 000045 drop thirteen tables and five columns and delete
   two rows, and a reader runs them once, on the only copy of their history they
   have. Each file argues on its own that it touches nothing else. This proves it
   for the seven together, the way an upgrade actually runs them: a database
   built at 000038, the last version before the removals, holding a row in every
   table the removals drop or alter beside the ordinary ones net worth and
   cashflow are made of, then upgraded.

   WHAT COULD GO WRONG THAT NO SINGLE FILE SHOWS. A `DROP TABLE` on SQLite with
   foreign keys on is an implicit `DELETE FROM`, so a surviving table pointing at
   a dropped one with `ON DELETE CASCADE` would lose rows and the statement would
   still succeed. Postgres's `CASCADE` drops dependent CONSTRAINTS and views,
   never rows, but a view over a dropped table would go with it silently. And a
   column drop that SQLite cannot do in place recreates the table, which is how
   this project once lost every transaction (AGENTS.md § Schema changes). None of
   those changes a schema diff; all of them change a row count. So the assertion
   is the one that incident taught: every surviving table's count, before and
   after, compared programmatically.

   THE TWO DELETED ROWS ARE THE ONLY EXPECTED DIFFERENCE, and they are named.
   000045 deletes the OpenRouter key from `connections` and the model selection
   from `app_settings` on purpose. They are subtracted by key, and the rows
   beside them in the same tables are asserted to survive, so a migration that
   deleted the whole table would not pass as "one fewer".

   BOTH DIALECTS, ONE SEED. The statements below are written once, in SQL both
   databases accept (double-quoted identifiers, `TRUE`/`FALSE`), so the two runs
   cannot drift into testing different data. SQLite runs in memory on every
   `npm run test:unit`. Postgres runs under `npm run test:pg`, in a scratch
   database of its own, because the subject is a chain that drops tables and the
   test store must not be the thing it is applied to; without a server, or
   without `KHIPU_TEST_POSTGRES`, that half skips and says why, as the live
   chain tests in `src/db/__live__/` do.

   APPLIED `to` 000045, NOT TO THE HEAD, so a migration added later does not turn
   this into a test of something else. The chain's names at 39–45 are asserted
   first: if one is renumbered this test says so rather than proving a different
   migration safe.
--------------------------------------------------------------------------- */

const BEFORE = 38;
const LAST_REMOVAL = 45;

/** The migrations under test, by version, and a word each name must contain. */
const REMOVALS: Record<number, RegExp> = {
  39: /work_expenses/,
  40: /tax_classifications/,
  41: /financing_news/,
  42: /goals/,
  43: /advice/,
  44: /tax/,
  45: /no_model/,
};

/** Every table 000039–000045 drops. */
const DROPPED = [
  "work_expenses",
  "tax_classifications",
  "financing_events",
  "goal_funding",
  "goals",
  "state_provisions",
  "advice",
  "tax_document_marks",
  "tax_filed_snapshots",
  "tax_line_marks",
  "tax_occupations",
  "tax_residences",
  "ai_calls",
].sort();

/** Every column they drop from a table that stays. */
const DROPPED_COLUMNS: Record<string, string[]> = {
  employers: ["watch_news", "news_checked_at"],
  meta: ["marginal_rate", "marginal_rate_source", "tax_inputs"],
};

/** The rows 000045 deletes on purpose, and how many: nothing else may move. */
const DELETED_ROWS: Record<string, number> = { connections: 1, app_settings: 1 };

const USER = "u-upgrade";

/* ---------------------------------------------------------------------------
   The seed. Invented values only: AGENTS.md § Data safety. Explicit ids where a
   later row points at an earlier one, so the statements read the same on both
   dialects; nothing inserts after them, so a Postgres sequence left behind the
   explicit ids is never asked for a value.
--------------------------------------------------------------------------- */
const SEED = [
  /* The ordinary history: what net worth, cashflow and the Overview are made
     of, and what must come through untouched. */
  `INSERT INTO "users" ("id") VALUES ('${USER}')`,
  `INSERT INTO "meta" ("user_id", "currency", "residence", "occupation", "tax_notes",
     "marginal_rate", "marginal_rate_source", "tax_inputs")
   VALUES ('${USER}', 'EUR', 'NL', 'employed', 'a note the reader kept',
     0.37, 'manual', '{"answer":true}')`,
  `INSERT INTO "accounts" ("id", "user_id", "name") VALUES
     ('acc-current', '${USER}', 'Current account'),
     ('acc-savings', '${USER}', 'Savings')`,
  `INSERT INTO "categories" ("id", "user_id", "slug", "name", "bucket") VALUES
     ('cat-food', '${USER}', 'groceries', 'Groceries', 'essentials'),
     ('cat-pay', '${USER}', 'salary', 'Salary', 'income')`,
  `INSERT INTO "transactions" ("id", "user_id", "account_id", "date", "amount", "description", "external_id") VALUES
     (1, '${USER}', 'acc-current', '2026-01-02', -42.5, 'GROCER 1', 'ext-1'),
     (2, '${USER}', 'acc-current', '2026-01-25', 3000, 'EMPLOYER PAY', 'ext-2'),
     (3, '${USER}', 'acc-savings', '2026-01-26', 500, 'TRANSFER IN', 'ext-3')`,
  `INSERT INTO "rules" ("id", "user_id", "pattern", "category_id") VALUES
     (1, '${USER}', 'grocer', 'cat-food'),
     (2, '${USER}', 'employer', 'cat-pay')`,
  `INSERT INTO "pensions" ("id", "user_id", "name", "current_value") VALUES
     ('pen-1', '${USER}', 'Workplace pension', 12000)`,
  `INSERT INTO "securities" ("id", "name") VALUES ('sec-1', 'An index fund')`,
  `INSERT INTO "holdings" ("id", "user_id", "name", "value", "account_id") VALUES
     (1, '${USER}', 'An index fund', 2500, 'acc-savings')`,
  `INSERT INTO "employers" ("id", "user_id", "name", "watch_news", "news_checked_at") VALUES
     (1, '${USER}', 'An employer', TRUE, '2026-01-01')`,
  `INSERT INTO "grants" ("id", "user_id", "employer_id", "kind", "units", "granted_on") VALUES
     (1, '${USER}', 1, 'rsu', 100, '2025-06-01')`,
  /* The OpenRouter key goes; a bank's Connection beside it stays. */
  `INSERT INTO "connections" ("id", "user_id", "source_id", "label") VALUES
     (1, '${USER}', 'openrouter', 'model key'),
     (2, '${USER}', 'bunq', 'a bank')`,
  /* The model selection goes; another setting beside it stays. */
  `INSERT INTO "app_settings" ("user_id", "key", "value") VALUES
     ('${USER}', 'ai.config', '{"model":"any"}'),
     ('${USER}', 'date.format', '"iso"')`,

  /* Every table the removals drop, with a row in it. */
  `INSERT INTO "work_expenses" ("id", "user_id", "transaction_id", "year", "state", "author", "set_at")
   VALUES ('we-1', '${USER}', 1, 2026, 'confirmed', 'reader', '2026-02-01')`,
  `INSERT INTO "tax_classifications" ("id", "user_id", "security_id", "jurisdiction", "value", "provenance", "set_at")
   VALUES ('tc-1', '${USER}', 'sec-1', 'NL', 'fund', 'reader', '2026-02-01')`,
  `INSERT INTO "financing_events" ("id", "user_id", "employer_id", "event", "on", "url", "source", "found_at")
   VALUES (1, '${USER}', 1, 'round', '2026-01-10', 'https://example.invalid/round', 'search', '2026-01-11')`,
  `INSERT INTO "goals" ("id", "user_id", "name", "target") VALUES ('goal-1', '${USER}', 'A house', 50000)`,
  `INSERT INTO "goal_funding" ("user_id", "goal_id", "account_id") VALUES ('${USER}', 'goal-1', 'acc-savings')`,
  `INSERT INTO "state_provisions" ("id", "user_id", "name", "amount", "period", "starts_on", "currency")
   VALUES ('sp-1', '${USER}', 'State pension', 1000, 'month', '2060-01-01', 'EUR')`,
  `INSERT INTO "advice" ("id", "user_id", "scope", "payload", "inputs_hash")
   VALUES (1, '${USER}', 'overview', '{}', 'hash')`,
  `INSERT INTO "tax_document_marks" ("id", "user_id", "jurisdiction", "year", "document_key")
   VALUES ('tdm-1', '${USER}', 'NL', 2025, 'annual-statement')`,
  `INSERT INTO "tax_filed_snapshots" ("id", "user_id", "jurisdiction", "year", "filed_on", "inputs")
   VALUES ('tfs-1', '${USER}', 'NL', 2025, '2026-04-01', '{}')`,
  `INSERT INTO "tax_line_marks" ("id", "user_id", "jurisdiction", "year", "line_key")
   VALUES ('tlm-1', '${USER}', 'NL', 2025, 'box-3')`,
  `INSERT INTO "tax_occupations" ("id", "user_id", "year", "occupation")
   VALUES ('to-1', '${USER}', 2025, 'employed')`,
  `INSERT INTO "tax_residences" ("id", "user_id", "year", "country")
   VALUES ('tr-1', '${USER}', 2025, 'NL')`,
  `INSERT INTO "ai_calls" ("id", "user_id", "task", "model") VALUES (1, '${USER}', 'brief', 'any')`,
];

/** What the test needs from a database, on either dialect. */
type Engine = {
  /** The dialect's chain directory. */
  chain: string;
  driver: MigrationDriver;
  exec(sql: string): Promise<void>;
  /** Base tables only, sorted. A view is not a table a row count can be read from. */
  tables(): Promise<string[]>;
  columns(table: string): Promise<string[]>;
  count(table: string): Promise<number>;
  /** One column of every row, ordered by it, as text. */
  column(table: string, column: string): Promise<string[]>;
};

/** Counts per table, read the same way on both sides of the upgrade. */
async function counts(engine: Engine, tables: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = await engine.count(t);
  return out;
}

async function upgrade(engine: Engine) {
  const chain = migrationsIn(engine.chain);
  for (const [version, name] of Object.entries(REMOVALS)) {
    const m = chain.find((x) => x.version === Number(version));
    assert.ok(m && name.test(m.name),
      `migration ${version} is not the removal this test was written for (${m?.name ?? "missing"}): update REMOVALS`);
  }

  await applyMigrations(engine.driver, chain, { to: BEFORE });
  for (const sql of SEED) await engine.exec(sql);

  const tablesBefore = await engine.tables();
  for (const t of DROPPED) {
    assert.ok(tablesBefore.includes(t), `${t} does not exist at ${BEFORE}, so this test cannot prove it is dropped`);
  }
  const before = await counts(engine, tablesBefore);
  /* The seed has to have reached every table it is about, or a pass would
     prove nothing about the drops. */
  for (const t of DROPPED) assert.ok(before[t]! > 0, `${t} was not seeded`);
  for (const [t, cols] of Object.entries(DROPPED_COLUMNS)) {
    const present = await engine.columns(t);
    for (const c of cols) assert.ok(present.includes(c), `${t}.${c} does not exist at ${BEFORE}`);
  }

  await applyMigrations(engine.driver, chain, { to: LAST_REMOVAL });
  assert.deepEqual(await currentVersion(engine.driver), { version: LAST_REMOVAL, dirty: false });

  const tablesAfter = await engine.tables();
  const surviving = tablesBefore.filter((t) => !DROPPED.includes(t));
  assert.deepEqual(tablesAfter, surviving,
    "the tables after the upgrade are not exactly the tables before it, less the thirteen dropped");

  const after = await counts(engine, surviving);
  const expected = Object.fromEntries(surviving.map((t) => [t, before[t]! - (DELETED_ROWS[t] ?? 0)]));
  assert.deepEqual(after, expected, "a surviving table's row count changed");

  for (const [t, cols] of Object.entries(DROPPED_COLUMNS)) {
    const present = await engine.columns(t);
    for (const c of cols) assert.ok(!present.includes(c), `${t}.${c} survived the upgrade`);
  }

  /* The deleted rows are the two named ones, not two arbitrary ones. */
  assert.deepEqual(await engine.column("connections", "source_id"), ["bunq"]);
  assert.deepEqual(await engine.column("app_settings", "key"), ["date.format"]);

  /* A column dropped in place keeps the rest of its row. */
  assert.deepEqual(await engine.column("employers", "name"), ["An employer"]);
  assert.deepEqual(await engine.column("meta", "residence"), ["NL"]);
  assert.deepEqual(await engine.column("meta", "occupation"), ["employed"]);
  assert.deepEqual(await engine.column("meta", "tax_notes"), ["a note the reader kept"]);
  assert.deepEqual(await engine.column("transactions", "amount"), ["-42.5", "3000", "500"].sort());
}

/* ---------------------------------------------------------------------------
   SQLite, in memory, every run.
--------------------------------------------------------------------------- */

function sqliteEngine(): Engine & { db: Database.Database } {
  const db = new Database(":memory:");
  /* ON, as the application's connection has it, so a DROP TABLE runs the
     cascades it would run in production. Off, a cascade into a surviving table
     could not happen here and the count comparison would prove nothing. */
  db.pragma("foreign_keys = ON");
  const engine: Engine = {
    chain: "migrations/sqlite",
    driver: sqliteDriver(db),
    async exec(sql) { db.exec(sql); },
    async tables() {
      return (db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      ).all() as { name: string }[]).map((r) => r.name);
    },
    async columns(table) {
      return (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);
    },
    async count(table) {
      return (db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n;
    },
    async column(table, column) {
      return (db.prepare(`SELECT "${column}" AS v FROM "${table}"`).all() as { v: unknown }[])
        .map((r) => String(r.v)).sort();
    },
  };
  return Object.assign(engine, { db });
}

test("SQLITE: 000039–000045 DROP THEIR TABLES AND COLUMNS AND NO OTHER ROW", async () => {
  const engine = sqliteEngine();
  await upgrade(engine);
  /* And nothing that survived points at a row that is gone: SQLite's own check
     over every foreign key, which a row count cannot see. */
  assert.deepEqual(engine.db.pragma("foreign_key_check"), []);
  engine.db.close();
});

/* ---------------------------------------------------------------------------
   Postgres, in a scratch database of its own, under `npm run test:pg`.
--------------------------------------------------------------------------- */

/** Derived from the target, as `src/db/__live__/postgres.test.ts` argues. */
const SCRATCH = `${process.env.DATABASE_NAME ?? composeDatabase()}_upgrade`;

const skip = process.env.DATABASE_ADAPTER === "postgres"
  ? await prepareScratch(SCRATCH)
  : "the Postgres half runs under `npm run test:pg`";
if (skip && process.env.DATABASE_ADAPTER === "postgres") console.log(`# upgrade test skipped on Postgres — ${skip}`);

const client = skip ? undefined : clientFor(resolveDatabaseConfig(environment(SCRATCH)));
if (client) await client.connect();

after(async () => {
  if (client) await client.end();
  if (!skip) await dropScratch(SCRATCH);
});

function postgresEngine(): Engine {
  const c = client!;
  const engine: Engine = {
    chain: "migrations/postgres",
    driver: pgDriver(c),
    async exec(sql) { await c.query(sql); },
    async tables() {
      const { rows } = await c.query(
        `SELECT table_name AS name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
      );
      /* Sorted here rather than by the server: Postgres collates by locale and
         SQLite by byte, and the two lists are compared as plain arrays. */
      return (rows as { name: string }[]).map((r) => r.name).sort();
    },
    async columns(table) {
      const { rows } = await c.query(
        `SELECT column_name AS name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1`,
        [table],
      );
      return (rows as { name: string }[]).map((r) => r.name);
    },
    async count(table) {
      // `::int`: count(*) is bigint, which `pg` returns as a string.
      const { rows } = await c.query(`SELECT count(*)::int AS n FROM "${table}"`);
      return (rows[0] as { n: number }).n;
    },
    async column(table, column) {
      const { rows } = await c.query(`SELECT "${column}"::text AS v FROM "${table}"`);
      return (rows as { v: string }[]).map((r) => r.v).sort();
    },
  };
  return engine;
}

test("POSTGRES: 000039–000045 DROP THEIR TABLES AND COLUMNS AND NO OTHER ROW", { skip }, async () => {
  await upgrade(postgresEngine());
});
