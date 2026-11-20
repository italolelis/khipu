import { is, SQL } from "drizzle-orm";
import {
  getTableConfig as pgTableConfig, PgDialect, PgTable,
} from "drizzle-orm/pg-core";
import {
  getTableConfig as sqliteTableConfig, SQLiteSyncDialect, SQLiteTable,
} from "drizzle-orm/sqlite-core";

/* ---------------------------------------------------------------------------
   Do the two schema definitions say the same thing?

   `src/db/schema.ts` and `src/db/schema.pg.ts` describe the same 42 tables.
   Drizzle ships its dialects with separate table builders, so neither file can
   be derived from the other and nothing links them — which means the default
   behaviour of two files that size is to drift, and per ADR-0004 the place the
   drift surfaces is a self-hosted deployment with a real financial history in it, because CI
   will never run a Postgres.

   IT COMPARES DECLARATIONS AND NOT DATABASES, which is the whole reason it can
   be the check that closes that gap. `scripts/schema-check.ts` asks a different
   question — "is the real database what the schema says" — and needs the real
   database to answer it. This one reads the shape straight out of the two
   Drizzle table objects in process, so it needs no Postgres, no SQLite file and
   no network. The two scripts therefore stay separate commands over one
   comparator rather than one command: `schema:check` is about production
   drifting from a declaration, `schema:parity` is about two declarations
   drifting from each other, and a reader running the first with no database to
   hand should not be told about the second.

   THE INPUTS ARE PARAMETERS, NOT IMPORTS. A comparator that can only be pointed
   at the real pair cannot be tested, and a comparator that cannot be tested is
   one that has never been shown to fail — which for a check like this is the
   likely state rather than a remote one. `schema-parity.test.ts` feeds it
   synthetic two-column tables, one class of divergence at a time.

   "MISSING IS A FAILURE, EXTRA IS A REMARK" DOES NOT CARRY OVER from
   `schema-check.ts`, deliberately. That rule earns its place comparing a
   declaration against a live database, where an extra index is usually a
   leftover somebody added by hand. Here both sides are declarations and parity
   is symmetric: a column that exists only on Postgres is exactly as much of a
   defect as one that exists only on SQLite, because one adapter would then be
   reading a shape the other cannot produce. Both directions are failures and
   there are no remarks.

   WHAT IT CANNOT SEE is worth writing down, because ADR-0004 already says it
   and a reader will otherwise assume more coverage than exists: this checks
   SHAPE. It has nothing to say about semantics. SQLite resolving a bare column
   in `HAVING` to the source column rather than the SELECT alias, and upserts
   reporting a change whether they inserted or updated, are both real
   divergences that pass this cleanly.
--------------------------------------------------------------------------- */

/**
 * One way in which the two schemas disagree.
 *
 * `subject` is the column, index, constraint or foreign key, or null when the
 * whole table is the finding. Kept structured rather than pre-formatted so a
 * test can assert on the table and the column without matching prose.
 */
export type Difference = {
  table: string;
  subject: string | null;
  detail: string;
};

/* ---------------------------------------------------------------------------
   THE TYPE MAP, AND IT IS DELIBERATELY SMALL.

   This is where a lazy comparator becomes a check that passes for ever, so the
   rules are enumerated rather than inferred and AN UNMAPPED PAIRING IS A
   FAILURE. Whoever adds the first column of a new type is told to extend this
   map, by name, rather than silently getting no coverage for it.

   IT KEYS OFF DRIZZLE'S COLUMN CLASS, NOT OFF THE SQL TYPE NAME, and that is
   the one non-obvious decision here. `integer("active", { mode: "boolean" })`
   and `integer("sort_order")` are both `integer` in SQLite's own type name, and
   they are not interchangeable: the first arrives in JavaScript as a boolean
   and the second as a number. ADR-0004 rests on both adapters returning the
   same types for the same column, so a boolean column transliterated as a
   Postgres `integer` — which typechecks, and which reads back as 0 and 1 — has
   to fail. Comparing `getSQLType()` would call it a match.
--------------------------------------------------------------------------- */
const TYPE_MAP: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  /* Text is text. NOT `varchar(n)` or `char(n)`: a length limit is a constraint
     SQLite cannot express, so adding one on one side only is a write that
     succeeds against the test store and is rejected in production. */
  SQLiteText: { PgText: "text" },
  /* SQLite integers are 64-bit, so `bigint` is as faithful as `integer` for a
     column that might outgrow 2^31. `PgBigInt53` is drizzle's number-mode
     bigint; the bigint-mode one would return a JavaScript BigInt and is
     therefore NOT compatible, for the same reason `numeric` is not. */
  SQLiteInteger: { PgInteger: "integer", PgBigInt53: "bigint" },
  /* The 25 autoincrement integer primary keys. A sequence-backed column, and
     nothing else: a bare `integer` primary key on Postgres accepts an insert
     that supplies an id and fails on every insert that does not, which is most
     of them. See the header of `src/db/schema.pg.ts`. */
  "SQLiteInteger+autoincrement": { PgSerial: "serial", PgBigSerial53: "bigserial" },
  /* The 56 money columns. `double precision` and deliberately NOT `numeric`:
     ADR-0004 keeps money as a float so that a figure moving during the data
     migration means a migration bug and nothing else, and `pg` returns
     `numeric` as a string, which would have the two adapters hand callers
     different types for the same column. */
  SQLiteReal: { PgDoublePrecision: "double precision" },
  /* `integer(…, { mode: "boolean" })` against a real Postgres boolean. Both
     read back as a JavaScript boolean, which is the property that matters. */
  SQLiteBoolean: { PgBoolean: "boolean" },
  /* A Statement's bytes (khipu-private#249): a SQLite blob read back as a Buffer, against a
     Postgres `bytea`, which `pg` also returns as a Buffer. drizzle can only
     declare `bytea` as a custom column, so this pairing is the one custom
     column type this map accepts. */
  SQLiteBlobBuffer: { PgCustomColumn: "bytea" },
};

/**
 * Defaults that are written differently in the two dialects and mean the same
 * thing.
 *
 * There is exactly one, and it is the `unixepoch()` timestamp default on
 * twenty columns. Postgres has no such builtin, so the transliteration is
 * `extract(epoch from now())::integer` — which keeps the column an INTEGER
 * holding seconds since the epoch, because the column's meaning must not
 * change. A `timestamptz` would have been the better Postgres schema and the
 * wrong transliteration: every reader of these columns does integer
 * arithmetic on them, and `src/lib/jobs.ts` compares `beat_at` against
 * `Date.now() / 1000`.
 *
 * Anything else that differs textually is reported. A second entry here should
 * carry the same kind of reasoning.
 */
const DEFAULT_EQUIVALENTS: ReadonlyArray<readonly [string, string]> = [
  ["(unixepoch())", "(extract(epoch from now())::integer)"],
];

/** What a column with a generated default looks like on either side. */
const GENERATED = "<generated>";
/** An application-side `$defaultFn`, which no dialect knows about. */
const APPLICATION = "$defaultFn()";

/**
 * The same SQL written two ways, reduced to one.
 *
 * Only ever applied to rendered SQL — index predicates and SQL defaults — and
 * never to a literal default, so that a difference between `"EUR"` and `"eur"`
 * is still a difference.
 */
const normalise = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

type ColumnShape = {
  /** The dialect's own type name. For the message, not for the comparison. */
  sqlType: string;
  /** Drizzle's column class, which is what `TYPE_MAP` keys off. */
  columnType: string;
  /** With `+autoincrement` appended where SQLite says so. */
  typeKey: string;
  notNull: boolean;
  /** Rendered, or null for no default at all. */
  default: string | null;
  /** A column-level `.unique()`. `users.auth0_sub` is the only one. */
  unique: boolean;
};

type IndexShape = { columns: string[]; unique: boolean; where: string | null };

/**
 * `DESC` / `NULLS FIRST` on an index column, as a suffix for the shape above.
 *
 * ASYMMETRIC BY NATURE, which is why it is compared at all. Drizzle's SQLite
 * dialect has no `.desc()` on an index column — the builder simply does not
 * exist — so an ordering declared on the Postgres side cannot be expressed on
 * the other one, and comparing clean would report a schema the test store is
 * incapable of holding as a match.
 */
function orderingOf(column: unknown): string {
  const config = (column as { indexConfig?: { order?: string; nulls?: string } }).indexConfig;
  const order = config?.order ?? "asc";
  const nulls = config?.nulls ?? "last";
  /* THE DEFAULT ORDERING IS NOT AN ORDERING. Drizzle's Postgres builder fills
     `indexConfig` in on every index column, so an untouched `.on(t.x)` arrives
     as `{order: "asc", nulls: "last"}` — and reporting that as a difference
     against a SQLite index, which carries nothing, failed all 27 indexes in
     this schema on the first run of this comparison. Ascending with nulls last
     is what both stores do when nobody says otherwise, so it renders as
     silence and anything else renders as itself. */
  if (order === "asc" && nulls === "last") return "";
  return ` ${order} nulls ${nulls}`;
}

type TableShape = {
  columns: Map<string, ColumnShape>;
  /**
   * The named Postgres schema this table lives in, or null for the default.
   *
   * Always null on the SQLite side, which has no such concept — so a Postgres
   * table moved into `pgSchema("somewhere")` compared clean against the SQLite
   * table of the same name, and the two stores would have been holding the
   * same rows at two different addresses.
   */
  schema: string | null;
  /**
   * In declaration order, composite or not — the COLUMNS and not the name.
   *
   * So a primary key named on one side only compares clean, which is what
   * lets `property_proposal_dismissals` carry an explicit shorter name on the
   * Postgres side alone (khipu-private#163). Contrast `uniqueConstraints` below, where the
   * name IS the key and the same move would have to be made twice.
   */
  primaryKey: string[];
  /** By index name, which is the only stable identity an index has. */
  indexes: Map<string, IndexShape>;
  /**
   * Table-level `unique(...)` constraints, by name.
   *
   * WHICH MAKES THE NAME PART OF THE COMPARISON, unlike `primaryKey` above:
   * renaming one of these on one side reads as a constraint missing from that
   * side and an extra one on the other. That matters for the one reason a
   * constraint here ever gets renamed — Postgres truncates an identifier over
   * 63 bytes, so an over-long derived name has to be shortened (see
   * `src/db/sql-identifiers.ts`) — and shortening a unique constraint's name
   * therefore has to land on BOTH dialects in one commit. A primary key does
   * not, which is the asymmetry that is easy to generalise the wrong way.
   */
  uniqueConstraints: Map<string, string[]>;
  /**
   * `check(...)` constraints, by name, with the expression rendered.
   *
   * NEITHER SCHEMA HAS ONE TODAY, and comparing them anyway is the point: an
   * empty comparison costs nothing and the first check added to one side only
   * is otherwise invisible here. A constraint enforced in production and not in
   * the test store is a write the suite accepts and production rejects.
   */
  checks: Map<string, string>;
  /**
   * Keyed by what it points at rather than by what it does, so that a foreign
   * key which kept its target and lost its `ON DELETE` reads as one difference
   * naming both actions rather than as a missing one and an extra one. That
   * distinction is the entire reason `scripts/schema-check.ts` exists.
   */
  foreignKeys: Map<string, string>;
};

/* Drizzle renders a `sql` fragment through a dialect, and the two dialects
   agree about the fragments this schema contains — `"categories"."parent_id"
   IS NULL` comes out identically from both. Instantiated once each; neither
   holds a connection. */
const sqliteDialect = new SQLiteSyncDialect();
const pgDialect = new PgDialect();

const renderSqlite = (fragment: SQL) => sqliteDialect.sqlToQuery(fragment).sql;
const renderPg = (fragment: SQL) => pgDialect.sqlToQuery(fragment).sql;

/**
 * What this column defaults to, as one comparable string.
 *
 * The `undefined`-with-`hasDefault` case is a generated value: SQLite's
 * `AUTOINCREMENT` rowid and a Postgres `serial`'s `nextval` both present that
 * way, and they are each other's counterpart, so both render as `<generated>`.
 */
function defaultOf(
  column: { hasDefault: boolean; default: unknown; defaultFn: unknown },
  render: (fragment: SQL) => string,
): string | null {
  /* THE FUNCTION'S SOURCE, not just the fact that there is one. Returning a
     bare `APPLICATION` token here compared every application default equal to
     every other: `$defaultFn(() => crypto.randomUUID())` against
     `$defaultFn(() => "always-the-same")` was no difference at all, on the
     five id columns that mint their own uuid. Nothing generates one file from
     the other, so the only evidence that the two mint ids the same way is that
     the two expressions READ the same.

     Strict on purpose, and the strictness is cheap: both sides are hand-written
     in this repo, so a reformatting that makes these two disagree is a
     reformatting of one file and not the other, which is the thing being looked
     for. Whitespace and case are normalised; nothing else is. */
  if (column.defaultFn) return `${APPLICATION} ${normalise(String(column.defaultFn))}`;
  if (!column.hasDefault) return null;
  if (column.default === undefined) return GENERATED;
  if (is(column.default, SQL)) return normalise(render(column.default));
  return JSON.stringify(column.default);
}

/**
 * What both dialects hang off an index builder.
 *
 * Declared here because drizzle does not export the type: the builders are
 * `SQLiteIndexBuilder` and `PgIndexBuilder`, whose `config` property is
 * internal. The shape is identical in the two dialects, which is the only
 * reason one reader serves both.
 *
 * IT IS REACHED THROUGH A CAST, so a drizzle upgrade that renamed a field here
 * would NOT break the compile — it would leave every index comparing as
 * `undefined` against `undefined`, which is the silent-pass failure this file
 * otherwise refuses. The synthetic index cases in `schema-parity.test.ts` are
 * what catch it: each one asserts a specific divergence IS reported, so a
 * reader that stopped reading fails them.
 */
type IndexConfig = {
  name: string;
  columns: unknown[];
  unique?: boolean;
  where?: SQL;
};

function indexShape(
  config: IndexConfig,
  render: (fragment: SQL) => string,
): [string, IndexShape] {
  return [config.name, {
    /* An index over a `sql` expression rather than a column has no name to
       report; rendered so the two sides can still be compared. */
    columns: config.columns.map((c) =>
      is(c, SQL)
        ? normalise(render(c))
        : String((c as { name: string }).name) + orderingOf(c)),
    unique: Boolean(config.unique),
    where: config.where ? normalise(render(config.where)) : null,
  }];
}

/** The SQLite tables in a module namespace, by table name. */
export function sqliteTablesOf(schema: Record<string, unknown>): Map<string, TableShape> {
  const out = new Map<string, TableShape>();
  for (const value of Object.values(schema)) {
    if (!is(value, SQLiteTable)) continue;
    const config = sqliteTableConfig(value);

    const columns = new Map<string, ColumnShape>();
    for (const column of config.columns) {
      /* `autoIncrement` is not on the public column type, and it is the one
         flag that decides whether a Postgres sequence is required. */
      const autoIncrement = Boolean((column as { autoIncrement?: boolean }).autoIncrement);
      columns.set(column.name, {
        sqlType: column.getSQLType(),
        columnType: column.columnType,
        typeKey: autoIncrement ? `${column.columnType}+autoincrement` : column.columnType,
        notNull: column.notNull,
        default: defaultOf(column, renderSqlite),
        unique: column.isUnique,
      });
    }

    out.set(config.name, {
      columns,
      // SQLite has one namespace per file, so there is nothing to name.
      schema: null,
      primaryKey: config.primaryKeys.length
        ? config.primaryKeys[0]!.columns.map((c) => c.name)
        : config.columns.filter((c) => c.primary).map((c) => c.name),
      indexes: new Map(config.indexes.map((i) =>
        indexShape((i as unknown as { config: IndexConfig }).config, renderSqlite))),
      uniqueConstraints: new Map(config.uniqueConstraints.map((u) =>
        [u.name!, u.columns.map((c) => c.name)] as const)),
      checks: new Map(config.checks.map((c) =>
        [c.name, normalise(renderSqlite((c as unknown as { value: SQL }).value))] as const)),
      foreignKeys: new Map(config.foreignKeys.map((fk) => {
        const reference = fk.reference();
        return [referenceKey(
          reference.columns.map((c) => c.name),
          sqliteTableConfig(reference.foreignTable).name,
          reference.foreignColumns.map((c) => c.name),
        ), actionsOf(fk)] as const;
      })),
    });
  }
  return out;
}

/** The Postgres tables in a module namespace, by table name. */
export function pgTablesOf(schema: Record<string, unknown>): Map<string, TableShape> {
  const out = new Map<string, TableShape>();
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const config = pgTableConfig(value);

    const columns = new Map<string, ColumnShape>();
    for (const column of config.columns) {
      columns.set(column.name, {
        sqlType: column.getSQLType(),
        columnType: column.columnType,
        typeKey: column.columnType,
        notNull: column.notNull,
        default: defaultOf(column, renderPg),
        unique: column.isUnique,
      });
    }

    out.set(config.name, {
      columns,
      schema: config.schema ?? null,
      primaryKey: config.primaryKeys.length
        ? config.primaryKeys[0]!.columns.map((c) => c.name)
        : config.columns.filter((c) => c.primary).map((c) => c.name),
      indexes: new Map(config.indexes.map((i) =>
        indexShape((i as unknown as { config: IndexConfig }).config, renderPg))),
      uniqueConstraints: new Map(config.uniqueConstraints.map((u) =>
        [u.name!, u.columns.map((c) => c.name)] as const)),
      checks: new Map(config.checks.map((c) =>
        [c.name, normalise(renderPg((c as unknown as { value: SQL }).value))] as const)),
      foreignKeys: new Map(config.foreignKeys.map((fk) => {
        const reference = fk.reference();
        return [referenceKey(
          reference.columns.map((c) => c.name),
          pgTableConfig(reference.foreignTable).name,
          reference.foreignColumns.map((c) => c.name),
        ), actionsOf(fk)] as const;
      })),
    });
  }
  return out;
}

const referenceKey = (columns: string[], table: string, foreignColumns: string[]) =>
  `(${columns.join(", ")}) -> ${table}(${foreignColumns.join(", ")})`;

/**
 * The actions, and the fallback matters.
 *
 * Drizzle leaves `onDelete` and `onUpdate` undefined when the declaration does
 * not name one, and both dialects then apply SQL's `NO ACTION`. Comparing the
 * raw undefined would make an explicit `no action` on one side read as a
 * difference from an implicit one on the other, which is noise; spelling them
 * both out is what makes the comparison about behaviour.
 */
const actionsOf = (fk: { onDelete?: string; onUpdate?: string }) =>
  `ON DELETE ${fk.onDelete ?? "no action"} ON UPDATE ${fk.onUpdate ?? "no action"}`;

/** Are these two defaults the same default, allowing for dialect spelling? */
const sameDefault = (sqlite: string | null, pg: string | null) =>
  sqlite === pg
  || DEFAULT_EQUIVALENTS.some(([s, p]) => s === sqlite && p === pg);

/**
 * Every way in which the two schemas disagree, or an empty array.
 *
 * Both arguments are module namespaces — anything that is not a table of the
 * expected dialect is ignored, so `relations` declarations and exported types
 * pass through harmlessly.
 */
export function compareSchemas(
  sqliteSchema: Record<string, unknown>,
  pgSchema: Record<string, unknown>,
): Difference[] {
  const sqliteTables = sqliteTablesOf(sqliteSchema);
  const pgTables = pgTablesOf(pgSchema);
  const out: Difference[] = [];
  const say = (table: string, subject: string | null, detail: string) =>
    out.push({ table, subject, detail });

  for (const table of [...sqliteTables.keys()].sort()) {
    if (!pgTables.has(table)) {
      say(table, null, `table is missing from the postgres schema`);
    }
  }
  for (const table of [...pgTables.keys()].sort()) {
    if (!sqliteTables.has(table)) {
      say(table, null, `table is missing from the sqlite schema`);
    }
  }

  for (const table of [...sqliteTables.keys()].sort()) {
    const left = sqliteTables.get(table)!;
    const right = pgTables.get(table);
    if (!right) continue;

    /* The address before the shape: a table in a named Postgres schema is not
       the same object as the SQLite table of that name, whatever its columns
       say. */
    if (right.schema !== null) {
      say(table, null, `table lives in the postgres schema "${right.schema}", which has no sqlite counterpart`);
    }

    /* ------------------------------ columns ------------------------------ */
    for (const [name, column] of left.columns) {
      const other = right.columns.get(name);
      if (!other) {
        say(table, name, `column is missing from the postgres schema`);
        continue;
      }

      const allowed = TYPE_MAP[column.typeKey];
      if (!allowed) {
        say(table, name,
          `no rule for the sqlite type ${column.columnType} (${column.sqlType}), `
          + `paired here with postgres ${other.columnType} (${other.sqlType}) — `
          + `extend TYPE_MAP in src/db/schema-parity.ts rather than leaving this `
          + `column uncovered`);
      } else if (!(other.columnType in allowed)) {
        say(table, name,
          `type is incompatible: sqlite ${column.sqlType} (${column.columnType}) `
          + `must be ${Object.values(allowed).join(" or ")} on postgres, not `
          + `${other.sqlType} (${other.columnType})`);
      }

      if (column.notNull !== other.notNull) {
        say(table, name, `nullability differs: ${column.notNull ? "NOT NULL" : "nullable"} `
          + `on sqlite, ${other.notNull ? "NOT NULL" : "nullable"} on postgres`);
      }

      if (!sameDefault(column.default, other.default)) {
        say(table, name, `default differs: ${column.default ?? "none"} on sqlite, `
          + `${other.default ?? "none"} on postgres`);
      }

      if (column.unique !== other.unique) {
        say(table, name, `a column-level unique constraint exists only on `
          + `${column.unique ? "sqlite" : "postgres"}`);
      }
    }
    for (const name of right.columns.keys()) {
      if (!left.columns.has(name)) {
        say(table, name, `column is missing from the sqlite schema`);
      }
    }

    /* ---------------------------- primary key ---------------------------- */
    if (left.primaryKey.join(", ") !== right.primaryKey.join(", ")) {
      say(table, null, `primary key differs: (${left.primaryKey.join(", ")}) on sqlite, `
        + `(${right.primaryKey.join(", ")}) on postgres`);
    }

    /* ------------------------------ indexes ------------------------------ */
    for (const [name, expected] of left.indexes) {
      const actual = right.indexes.get(name);
      if (!actual) {
        say(table, name, `index is missing from the postgres schema`);
        continue;
      }
      if (expected.columns.join(", ") !== actual.columns.join(", ")) {
        say(table, name, `index columns differ: (${expected.columns.join(", ")}) on sqlite, `
          + `(${actual.columns.join(", ")}) on postgres`);
      }
      if (expected.unique !== actual.unique) {
        say(table, name, `index is unique only on ${expected.unique ? "sqlite" : "postgres"}`);
      }
      if (expected.where !== actual.where) {
        say(table, name, `partial index predicate differs: ${expected.where ?? "none"} `
          + `on sqlite, ${actual.where ?? "none"} on postgres`);
      }
    }
    for (const name of right.indexes.keys()) {
      if (!left.indexes.has(name)) {
        say(table, name, `index is missing from the sqlite schema`);
      }
    }

    /* ------------------------ unique constraints ------------------------- */
    for (const [name, columns] of left.uniqueConstraints) {
      const actual = right.uniqueConstraints.get(name);
      if (!actual) {
        say(table, name, `unique constraint is missing from the postgres schema`);
      } else if (columns.join(", ") !== actual.join(", ")) {
        say(table, name, `unique constraint columns differ: (${columns.join(", ")}) `
          + `on sqlite, (${actual.join(", ")}) on postgres`);
      }
    }
    for (const name of right.uniqueConstraints.keys()) {
      if (!left.uniqueConstraints.has(name)) {
        say(table, name, `unique constraint is missing from the sqlite schema`);
      }
    }

    /* ------------------------------- checks ------------------------------ */
    for (const [name, expression] of left.checks) {
      const actual = right.checks.get(name);
      if (!actual) {
        say(table, name, `check constraint is missing from the postgres schema`);
      } else if (expression !== actual) {
        say(table, name, `check constraint differs: ${expression} on sqlite, `
          + `${actual} on postgres`);
      }
    }
    for (const name of right.checks.keys()) {
      if (!left.checks.has(name)) {
        say(table, name, `check constraint is missing from the sqlite schema`);
      }
    }

    /* ---------------------------- foreign keys --------------------------- */
    for (const [reference, actions] of left.foreignKeys) {
      const actual = right.foreignKeys.get(reference);
      if (!actual) {
        say(table, reference, `foreign key is missing from the postgres schema`);
      } else if (actions !== actual) {
        say(table, reference, `foreign key actions differ: ${actions} on sqlite, `
          + `${actual} on postgres`);
      }
    }
    for (const reference of right.foreignKeys.keys()) {
      if (!left.foreignKeys.has(reference)) {
        say(table, reference, `foreign key is missing from the sqlite schema`);
      }
    }
  }

  return out;
}

/**
 * The differences, grouped by table, in the shape `scripts/schema-check.ts`
 * prints — `✗` for a failure, one table heading, one line per finding. Shared
 * so that a difference read in a test failure and the same difference read from
 * `npm run schema:parity` are the same sentence.
 */
export function formatDifferences(differences: Difference[]): string {
  const lines: string[] = [];
  let current: string | null = null;
  for (const d of differences) {
    if (d.table !== current) {
      lines.push(`  ${d.table}`);
      current = d.table;
    }
    lines.push(`    ✗ ${d.subject ? `${d.subject}: ` : ""}${d.detail}`);
  }
  return lines.join("\n");
}
