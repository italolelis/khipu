#!/usr/bin/env tsx
/**
 * The migration files, generated from the two Drizzle schemas.
 *
 *   npm run migrations:generate     # write migrations/{sqlite,postgres}/
 *   npm run migrations:generated    # regenerate and fail if the files differ
 *
 * `migrations:check` is the OTHER one — it applies the chain to an empty
 * database and diffs the result against the declared schema, which is the
 * stronger claim and the one ADR-0004 asks for. This script's `--check` says
 * only that the committed files are what drizzle-kit derives from the schemas.
 *
 * WHY THIS EXISTS RATHER THAN A HAND-WRITTEN BASELINE. The baseline is 42
 * tables, 420 columns of which 56 are money floats, 25 sequence-backed primary
 * keys, 27 indexes and 67 foreign keys with their `ON DELETE` actions — twice,
 * once per dialect, because Drizzle ships `sqlite-core` and `pg-core` as
 * separate dialects with nothing linking them. Transcribing that by hand is
 * where errors live, and the errors it produces are the silent kind: a foreign
 * key that lost its `ON DELETE SET NULL` still creates, still passes a row
 * count, and only shows up as dangling children months later.
 * `scripts/schema-check.ts` exists because exactly that happened to
 * `categories.parent_id`.
 *
 * So `drizzle-kit generate` writes the SQL and this script is the plumbing
 * around it. Per ADR-0004, that is drizzle-kit's ONLY remaining job here:
 * golang-migrate applies these files in production and a small TypeScript
 * applier applies them for the test store, and Drizzle's own migration state
 * tracking is abandoned.
 *
 * IT GENERATES INTO A THROWAWAY DIRECTORY, WHICH IS THE WHOLE TRICK.
 * `drizzle-kit generate` diffs the schema against the last snapshot in its
 * output directory, and `drizzle/meta/` already holds a snapshot from the
 * `drizzle-kit push` era — so pointing it there yields an empty diff rather
 * than a baseline. Each dialect is generated into an empty directory under
 * `.tmp/` instead, which has no prior meta and therefore diffs against
 * nothing. `drizzle/meta/` is left exactly as it is: it is the record of what
 * push did, it is not the history of this chain, and rewriting it in place
 * would destroy the former to fake the latter.
 *
 * THE OUTPUT IS A PURE FUNCTION OF THE SCHEMAS, so `--check` can prove the
 * committed files are current by regenerating and comparing. That is a
 * different and weaker claim than the apply-to-an-empty-database diff check
 * ADR-0004 asks for, and it is the one that can be made with no server
 * anywhere: it says the files are what drizzle-kit derives from the schemas,
 * not that a database built from them has the shape the schemas describe.
 *
 * WHAT IT ADDS TO WHAT DRIZZLE-KIT PRODUCES, and why each one:
 *
 *   - The golang-migrate filename convention, `{version}_{title}.up.sql`, and a
 *     `.down.sql` beside it.
 *   - `--> statement-breakpoint` removed. Those sentinels are drizzle's own
 *     applier telling itself where to split; both appliers here run the file as
 *     one script, so a sentinel left in is a comment that reads like a contract.
 *   - No transaction statements, asserted rather than assumed. Both appliers
 *     wrap each file in one transaction, so a file that opened its own would
 *     either nest or commit early.
 *   - No identifier the Postgres server would truncate, also asserted. A name
 *     over `NAMEDATALEN - 1` bytes is shortened with a `NOTICE` and the apply
 *     still exits 0, so the check has to be here — nothing downstream of it
 *     can tell. See `src/db/sql-identifiers.ts`.
 *   - The `transaction_allocations` view, taken verbatim from
 *     `src/db/allocations.ts` rather than copied into this file. See
 *     `allocationsView` below.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getTableName, is } from "drizzle-orm";
import { getTableConfig as pgTableConfig, PgTable } from "drizzle-orm/pg-core";
import { getTableConfig as sqliteTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import sqliteConfig from "../drizzle.config";
import pgConfig from "../drizzle.config.pg";
import { syncAllocationsView } from "../src/db/allocations";
import * as sqliteSchema from "../src/db/schema";
import * as pgSchema from "../src/db/schema.pg";
import {
  candidateIdentifiers, overLongIdentifiers, POSTGRES_IDENTIFIER_LIMIT,
  withoutCommentsOrStrings,
} from "../src/db/sql-identifiers";

/**
 * The one version this script writes.
 *
 * Six digits zero-padded, which is golang-migrate's convention and is what
 * makes `000010` sort after `000009` in a plain directory listing — the applier
 * orders by the parsed number, but a human reading `ls` should get the same
 * answer.
 *
 * A SECOND MIGRATION DOES NOT COME THROUGH HERE. This script regenerates the
 * baseline from nothing, every time; an incremental migration is a diff against
 * the previous state, which means a persisted drizzle snapshot and a different
 * command. Writing that before there is a second migration to generate would be
 * guessing at its shape.
 */
const BASELINE = { version: "000001", title: "baseline" } as const;

/**
 * Which tables each table points at, out of one dialect's own schema file.
 *
 * READ PER DIALECT AND NOT ONCE, even though the two schemas describe the same
 * 42 tables and `src/db/schema-parity.ts` is the check that keeps it that way.
 * Deriving the Postgres drop order from the SQLite schema would make this file
 * a third place that assumes parity — and the point of a down migration is to
 * work on the day something has gone wrong, which is the day that assumption is
 * least safe. Each side reads its own declaration.
 */
type TableGraph = Map<string, string[]>;

function graphOf(schema: Record<string, unknown>, dialect: "sqlite" | "postgres"): TableGraph {
  const graph: TableGraph = new Map();
  for (const value of Object.values(schema)) {
    if (dialect === "sqlite" ? !is(value, SQLiteTable) : !is(value, PgTable)) continue;
    const name = getTableName(value as SQLiteTable | PgTable);
    const config = dialect === "sqlite"
      ? sqliteTableConfig(value as SQLiteTable)
      : pgTableConfig(value as PgTable);
    const targets = config.foreignKeys
      .map((fk) => getTableName(fk.reference().foreignTable))
      /* A self-reference — `categories.parent_id` — is a cycle to a
         topological sort and not a constraint on drop order: SQLite checks an
         immediate foreign key at the end of the statement, so the implicit
         `DELETE FROM` removes parents and children together. */
      .filter((target) => target !== name);
    graph.set(name, [...new Set(targets)]);
  }
  return graph;
}

type Dialect = {
  /** The directory under `migrations/`, and the word used in prose. */
  name: "sqlite" | "postgres";
  /** `drizzle-kit`'s own name for it, which is not always ours. */
  kitDialect: "sqlite" | "postgresql";
  /** The schema file, read from the drizzle config so it is declared once. */
  schema: string;
  /** That schema's foreign keys, for the drop order. */
  graph: TableGraph;
  /** `DROP TABLE` as this dialect wants it. */
  dropTable: (name: string) => string;
};

const DIALECTS: readonly Dialect[] = [
  {
    name: "sqlite",
    kitDialect: "sqlite",
    schema: sqliteConfig.schema as string,
    graph: graphOf(sqliteSchema, "sqlite"),
    /* NO CASCADE, BECAUSE SQLITE HAS NONE. `DROP TABLE` runs an implicit
       `DELETE FROM` with foreign keys enforced, so the order is what keeps the
       down migration from failing on a database that has rows in it. */
    dropTable: (n) => `DROP TABLE IF EXISTS \`${n}\`;`,
  },
  {
    name: "postgres",
    kitDialect: "postgresql",
    schema: pgConfig.schema as string,
    graph: graphOf(pgSchema, "postgres"),
    /* CASCADE, so the order is a courtesy rather than a correctness condition.
       It also takes the sequences behind the 25 `serial` primary keys, which are
       owned by their columns and have no separate `DROP` here. */
    dropTable: (n) => `DROP TABLE IF EXISTS "${n}" CASCADE;`,
  },
];

/** Where drizzle-kit is allowed to write. Gitignored, and removed after. */
const SCRATCH = ".tmp/migrations-generate";

/**
 * The view's DDL, asked of the module that owns it.
 *
 * `src/db/allocations.ts` builds the `CREATE VIEW` statement and stamps a
 * sha256 of its own body into a comment inside it. That marker is how
 * `syncAllocationsView` recognises a stale view on SQLite, and how
 * `scripts/schema-check.ts` recognises one from outside — so a copy of the body
 * in this file would be a second definition able to disagree with the first,
 * and the symptom of the disagreement would be every database rebuilding the
 * view on every connection for ever.
 *
 * NEITHER THE BODY NOR THE STATEMENT IS EXPORTED, so the statement is captured
 * rather than read: `syncAllocationsView` is handed a stand-in for a SQLite
 * connection that answers its readiness questions out of `src/db/schema.ts` and
 * records what it was asked to execute. The stand-in is a read-only mirror of
 * the declared schema, which means its answers are the ones a freshly baselined
 * database would give — a table or column the view needs and the schema does
 * not declare makes this throw here rather than produce a view that cannot be
 * queried.
 *
 * THE VIEW GOES INTO BOTH BASELINES, and it is only load-bearing in one of
 * them. On Postgres it is the whole story: `CREATE VIEW` validates the body, so
 * the detect-stale-and-replace machinery has no counterpart there and ADR-0004
 * says it must not be reachable from that adapter. On SQLite the baseline's copy
 * is redundant — `syncAllocationsView` runs at connection time and would create
 * it anyway — but it is not harmless-in-the-wrong-direction: the marker written
 * here is the same marker that module computes, so it reads the baselined view
 * as `current` and does nothing. Leaving it out of the SQLite file instead would
 * make the two baselines differ for no reason a reader could recover.
 */
function allocationsView(): string {
  const columns = new Map<string, string[]>();
  for (const value of Object.values(sqliteSchema)) {
    if (!is(value, SQLiteTable)) continue;
    columns.set(getTableName(value), sqliteTableConfig(value).columns.map((c) => c.name));
  }

  let statement: string | undefined;

  const mirror = {
    prepare(sql: string) {
      const pragma = /^\s*PRAGMA table_info\("?([^")]+)"?\)/.exec(sql);
      return {
        all: () => {
          if (pragma) return (columns.get(pragma[1]) ?? []).map((name) => ({ name }));
          if (sql.includes("type = 'table'")) return [...columns.keys()].map((name) => ({ name }));
          return [];
        },
        /* No view exists yet, which is what makes it rebuild rather than report
           itself current. */
        get: () => undefined,
      };
    },
    exec(sql: string) {
      if (/^\s*CREATE VIEW/i.test(sql)) statement = sql;
    },
  };

  const outcome = syncAllocationsView(mirror as never);
  if (outcome !== "created" || !statement) {
    throw new Error(
      `syncAllocationsView returned "${outcome}" against a mirror of src/db/schema.ts. `
      + "It creates the view only once every table and column its body reads is "
      + "declared, so either the schema is missing one of them or the function no "
      + "longer builds the view the way this script captures it.",
    );
  }

  return `${statement.trim()};`;
}

/**
 * The order in which tables can be dropped without tripping a foreign key.
 *
 * Children first: a table is emitted only after every table that references it.
 * Derived from the schema rather than written down, because a list of 42 table
 * names in dependency order is a list that goes stale on the next table and
 * goes stale silently — the down migration is the file nobody runs until the
 * day they need it.
 */
function dropOrder(graph: TableGraph): string[] {
  /* Parents first, then reversed. Visiting in sorted order keeps the output
     stable so that regenerating produces the same file. */
  const created: string[] = [];
  const done = new Set<string>();
  const visit = (name: string) => {
    if (done.has(name)) return;
    done.add(name);
    for (const target of graph.get(name) ?? []) visit(target);
    created.push(name);
  };
  for (const name of [...graph.keys()].sort()) visit(name);

  return created.reverse();
}

/**
 * What drizzle-kit wrote, with its sentinels taken out.
 *
 * `--> statement-breakpoint` appears two ways in one file — on its own line
 * after a `CREATE TABLE`, and welded onto the semicolon of a `CREATE INDEX` —
 * so both forms are removed and the result is checked rather than trusted.
 */
function strip(sql: string): string {
  const out = sql
    .replace(/^--> statement-breakpoint\r?\n/gm, "")
    .replace(/--> statement-breakpoint/g, "")
    .split("\n").map((line) => line.trimEnd()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (out.includes("statement-breakpoint")) {
    throw new Error("a `--> statement-breakpoint` sentinel survived stripping");
  }
  return out;
}

/**
 * The rules the appliers and the server depend on, asserted on the finished
 * text.
 *
 * Every one is an invariant of the file and not of the generator, so they are
 * checked where they can actually be wrong: after the view has been appended
 * and after anything this script prepended. A transaction statement smuggled
 * in by a future hand-edit fails here on the next `migrations:generated`.
 */
function assertApplicable(dialect: Dialect["name"], path: string, sql: string): void {
  /* THAT THE SCAN REACHED THE FILE, BEFORE ANYTHING IS CONCLUDED FROM IT.
     Every check below reduces to a search coming back empty, and so does a
     scan that lost its place and blanked the file — the two are spelled the
     same way, and the second one is a pass. `src/db/sql-identifiers.ts`
     refuses the constructs that used to cause that, which makes the lexer
     loud rather than silent, but it cannot know whether the text it was handed
     was SUPPOSED to declare anything. Only this function knows that, because
     it is only ever called on one of the four baseline files.

     `transaction_allocations` is the specific name because of WHERE it sits:
     the view is the LAST statement in every up file, appended after
     everything drizzle-kit wrote, so a tail that went missing takes it with
     it. The same guard two functions above is `tableCount === 0`, for the
     same reason and against the same kind of accident.

     IT ASSUMES THE BASELINE IS THE WHOLE CHAIN, which the refusal at the
     bottom of this file already enforces. A future incremental migration that
     touches neither the view nor any table would trip this, and wants its own
     answer rather than a looser guard here. */
  const identifiers = candidateIdentifiers(sql);
  if (!identifiers.includes("transaction_allocations")) {
    throw new Error(
      `${path}: the identifier scan came back without \`transaction_allocations\`, `
      + `having seen ${identifiers.length} identifier(s) in ${sql.length} characters. `
      + "That view is the last statement in every up file and the first in every down "
      + "file, so its absence means this text is not the migration it should be, or "
      + "the scan did not read all of it. Either way the checks below would pass by "
      + "finding nothing, which is how a 64-byte constraint name reached a server in "
      + "the first place. See `src/db/sql-identifiers.ts`.",
    );
  }

  const statements = withoutCommentsOrStrings(sql);
  const transaction = /\b(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|START TRANSACTION)\b/i.exec(statements);
  if (transaction) {
    throw new Error(
      `${path} contains \`${transaction[1]}\`. Both appliers wrap each migration in `
      + "one transaction, so a file that opens its own would either nest or commit "
      + "early — leaving the chain half-applied with nothing recording that.",
    );
  }
  if (statements.includes("schema_migrations")) {
    throw new Error(
      `${path} mentions \`schema_migrations\`. The applier owns that table; a `
      + "migration that creates it cannot be applied by the thing reading it.",
    );
  }

  /* POSTGRES ONLY, BECAUSE THE LIMIT IS POSTGRES'S. SQLite has no bound on an
     identifier's length, so asserting one over its baseline would be inventing
     a rule that dialect does not have. Nothing is lost by the asymmetry: the
     names the two files share — every table and column — are held equal by
     `src/db/schema-parity.ts`, so a column named past the limit fails here on
     the Postgres side whichever file it was added to first. The names that are
     NOT shared are the ones only this side has, which is exactly what is
     checked. */
  if (dialect !== "postgres") return;

  const overLong = overLongIdentifiers(sql);
  if (overLong.length) {
    throw new Error(
      `${path} declares ${overLong.length} identifier${overLong.length === 1 ? "" : "s"} `
      + `over Postgres's ${POSTGRES_IDENTIFIER_LIMIT}-byte limit:\n`
      + overLong.map((o) => `  ${o.bytes} bytes: ${o.identifier}`).join("\n")
      + "\n\nPostgres would TRUNCATE these and carry on — one NOTICE, exit 0, and a "
      + "database holding a name this file does not contain. Shorten it in "
      + "`src/db/schema.pg.ts` and regenerate; a `name:` on the constraint or index "
      + "is how a derived name gets shorter. Do not edit this file, which is "
      + "generated. See `src/db/sql-identifiers.ts` for what the divergence costs.",
    );
  }
}

const UP_HEADER = (d: Dialect, tables: number) => `/* ---------------------------------------------------------------------------
   The whole schema, from nothing — ${d.name}.

   ${tables} tables, their indexes, their unique constraints, their foreign
   keys with the actions the schema declares, and the
   \`transaction_allocations\` view. This is the bottom of the chain: it runs
   against an empty database and nothing precedes it.

   GENERATED, NOT TRANSCRIBED, and that is the point rather than a convenience.
   \`npm run migrations:generate\` runs \`drizzle-kit generate\` against
   \`${d.schema.replace(/^\.\//, "")}\` into an empty directory and writes the
   result here; the view is taken verbatim from \`src/db/allocations.ts\`, which
   owns it. Hand-writing this twice — once per dialect, with nothing linking the
   two Drizzle schemas — is where errors live, and they are the silent kind: a
   foreign key that lost its \`ON DELETE SET NULL\` still creates, still passes
   a row count, and surfaces as dangling rows months later.
   \`npm run migrations:generated\` regenerates and fails if this file has
   drifted from the schemas.${d.name === "sqlite" ? `
   \`npm run migrations:check\` is the stronger one: it applies this chain to
   an empty database and diffs the result against what
   \`${d.schema.replace(/^\.\//, "")}\` declares.` : `

   NOTHING IN THIS REPO HAS EVER EXECUTED THIS FILE, and that is worth knowing
   before trusting it. \`migrations:check\` applies the SQLITE chain only,
   because there is no Postgres to apply this one to yet. So the checks covering
   this file are static: \`migrations:generated\` above, and the table-by-table
   comparison against \`${d.schema.replace(/^\.\//, "")}\` that produced it.
   Neither has parsed the view body, which is the one place the dialects
   genuinely differ — Postgres resolves a \`UNION ALL\`'s branch types at
   \`CREATE VIEW\` and SQLite does not look. khipu-private#140 brings up a real server and is
   the first thing that will actually run this.`}

   EDIT THE SCHEMA, NOT THIS FILE.

   IT CARRIES NO TRANSACTION STATEMENTS, deliberately. golang-migrate in
   production and the TypeScript applier for the test store each wrap a
   migration in one transaction of their own, so a \`BEGIN\` here would either
   nest or commit early — and a file that commits early cannot be rolled back
   by the thing that thought it owned the transaction. \`schema_migrations\` is
   absent for the same reason: the applier owns it.
--------------------------------------------------------------------------- */
`;

const DOWN_HEADER = (d: Dialect) => `/* ---------------------------------------------------------------------------
   Back to an empty database — ${d.name}.

   The reverse of \`${BASELINE.version}_${BASELINE.title}.up.sql\`, generated by
   the same command from the same schema so the two cannot fall out of step. A
   down migration is the file nobody runs until the day they need it, which is
   the worst day to discover it names a table that was renamed two migrations
   ago.

   ${d.name === "sqlite"
    ? `THE ORDER IS THE CORRECTNESS CONDITION. SQLite has no \`CASCADE\` on
   \`DROP TABLE\`: it runs an implicit \`DELETE FROM\` with foreign keys
   enforced, so a parent dropped before its children fails on any database that
   has rows. Children come first, derived from the schema's foreign keys.`
    : `\`CASCADE\` DOES THE WORK, so the order below is a courtesy to the reader
   rather than a correctness condition. It also takes the sequences behind the
   \`serial\` primary keys, which are owned by their columns.`}

   The view goes first either way. It reads seven tables and depends on all of
   them.
--------------------------------------------------------------------------- */
`;

function build(d: Dialect): { up: string; down: string } {
  const out = join(SCRATCH, d.name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  execFileSync("npx", [
    "drizzle-kit", "generate",
    `--dialect=${d.kitDialect}`,
    `--schema=${d.schema}`,
    `--out=${out}`,
    `--name=${BASELINE.title}`,
  ], { stdio: ["ignore", "ignore", "inherit"] });

  const produced = readdirSync(out).filter((f) => f.endsWith(".sql"));
  if (produced.length !== 1) {
    throw new Error(
      `drizzle-kit wrote ${produced.length} files into an empty directory, expected 1. `
      + "A whole-schema baseline is one file; anything else means it diffed against "
      + "something.",
    );
  }

  const tables = strip(readFileSync(join(out, produced[0]), "utf8"));
  const tableCount = (tables.match(/^CREATE TABLE/gm) ?? []).length;
  if (tableCount === 0) throw new Error(`${d.name}: no CREATE TABLE in the generated SQL`);

  const up = `${UP_HEADER(d, tableCount)}\n${tables}\n\n${allocationsView()}\n`;
  const down = `${DOWN_HEADER(d)}\nDROP VIEW IF EXISTS transaction_allocations;\n\n${
    dropOrder(d.graph).map(d.dropTable).join("\n")}\n`;

  rmSync(out, { recursive: true, force: true });

  const stem = `migrations/${d.name}/${BASELINE.version}_${BASELINE.title}`;
  assertApplicable(d.name, `${stem}.up.sql`, up);
  assertApplicable(d.name, `${stem}.down.sql`, down);

  return { up, down };
}

const check = process.argv.includes("--check");
let differences = 0;

/* ---------------------------------------------------------------------------
   THIS SCRIPT ONLY DERIVES THE BASELINE, AND --check EXPIRES THE DAY THAT
   STOPS BEING THE WHOLE CHAIN.

   `drizzle-kit generate` is run against an empty output directory, so what it
   produces is always the whole schema from nothing. That is exactly right
   while `000001_baseline` IS the chain, and wrong the moment a second
   migration lands: regenerating from the current schemas would then produce a
   baseline that already includes migration 2's change, the committed
   `000001` would no longer match it, and `--check` would report drift in a
   file that is correct and already deployed. Following that report means
   rewriting history — the edit-the-past habit this chain exists to replace.

   So the condition is checked rather than assumed. Generating migration 2
   needs a persisted drizzle snapshot and an incremental path, which is not
   built: there is no second migration yet to shape it around, and guessing at
   one now would be speculative. This refusal is what says so, out loud, at the
   moment it starts to matter.
--------------------------------------------------------------------------- */
for (const d of DIALECTS) {
  const dir = join("migrations", d.name);
  if (!existsSync(dir)) continue;
  const others = readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.startsWith(`${BASELINE.version}_`));
  if (others.length) {
    console.error(
      `${dir} holds migrations beyond the baseline: ${others.join(", ")}.\n`
      + "This script derives the whole schema from nothing, so it can no longer say "
      + "what the committed baseline should contain — regenerating now would fold "
      + "later migrations back into it and ask you to rewrite a file that has already "
      + "been applied. Build the incremental path (a persisted drizzle snapshot) "
      + "before running this again.",
    );
    process.exit(1);
  }
}

for (const d of DIALECTS) {
  const dir = join("migrations", d.name);
  const { up, down } = build(d);

  for (const [suffix, want] of [["up", up], ["down", down]] as const) {
    const path = join(dir, `${BASELINE.version}_${BASELINE.title}.${suffix}.sql`);

    if (check) {
      const have = existsSync(path) ? readFileSync(path, "utf8") : null;
      /* On what is on disk, not on what was just generated. The generator's own
         output is asserted in `build`; this is the pass that catches a hand
         edit, and it runs before the comparison so that the reason a file fails
         is the specific one rather than "not what the schema generates". */
      if (have !== null) assertApplicable(d.name, path, have);
      if (have === want) continue;
      console.log(have === null
        ? `  ✗ ${path} does not exist`
        : `  ✗ ${path} is not what the schema generates`);
      differences++;
      continue;
    }

    mkdirSync(dir, { recursive: true });
    writeFileSync(path, want);
    console.log(`  ${path}`);
  }
}

rmSync(SCRATCH, { recursive: true, force: true });

if (!check) process.exit(0);

if (differences === 0) {
  console.log("  the committed migrations are what the schemas generate.");
} else {
  console.log(
    `\n${differences} difference${differences === 1 ? "" : "s"}. `
    + "Run `npm run migrations:generate` — and if that changes a migration that "
    + "has already been applied anywhere, the answer is a new migration, not an "
    + "edit to this one.",
  );
}
process.exit(differences === 0 ? 0 : 1);
