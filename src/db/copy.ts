/**
 * Copying the SQLite history into Postgres, row for row.
 *
 * WHY THIS COPIES ROWS AND DOES NOT RE-IMPORT FROM SOURCE. Re-importing would
 * mint a fresh id for every row and re-derive every rule and enrichment, which
 * leaves no way to tell a migration bug from a re-derivation difference — a
 * total that moved would be equally explicable by "the copy dropped rows" and
 * by "a rule matches differently now", and the whole point of the exercise is
 * to be able to say which. ADR-0004 rejects it outright and this file is what
 * that rejection buys: the target is supposed to be byte-for-byte the same
 * history, so a row count that differs is unambiguously a defect.
 *
 * IT TALKS TO BOTH DATABASES DIRECTLY AND OWNS NO REPOSITORY, deliberately and
 * temporarily. The read/write ports arrive in khipu-private#142; this landing first is what
 * lets the scariest step in the whole change be rehearsed repeatedly now
 * instead of attempted once at cutover. A port would also be the wrong shape
 * for it — the ports are per-aggregate and scoped to a user, and this needs
 * every column of every table including the ones no aggregate owns.
 *
 * THE TABLE ORDER IS TOPOLOGICAL BECAUSE NONE OF THE 67 FOREIGN KEYS IS
 * DEFERRABLE. That was checked against the applied baseline rather than
 * assumed, and it forecloses the tidiest option: `SET CONSTRAINTS ALL
 * DEFERRED` affects only constraints declared `DEFERRABLE`, so on this schema
 * it is silently a no-op. Insertion order is therefore the only thing that can
 * satisfy them, and `subscriptions` — which sorts AFTER `transactions` and is
 * referenced by it — is the row that makes a plain loop over `sqlite_master`
 * fail on the first transaction.
 *
 * AND THE TWO WAYS TO AVOID ORDERING WERE BOTH REJECTED FOR THE SAME REASON.
 * `session_replication_role = replica` switches the foreign-key triggers off
 * for the session, and dropping and re-adding the 67 constraints re-validates
 * them at the end. Both need a superuser — so neither works against a self-hosted deployment
 * Postgres handing the app an ordinary role — and, worse, both turn a
 * referential problem into a silent one. With the constraints live, a bad
 * reference is reported by Postgres at the row that has it, naming the column.
 * That is the best diagnostic available and it costs a topological sort.
 *
 * WHAT THE ORDER IS NOT ALLOWED TO BE IS THE PROOF. `PRAGMA
 * foreign_key_check` reports the real source clean today, but "the rows went
 * in in an order that worked" is not the same claim as "every reference in the
 * target resolves", and a row count cannot tell them apart. `./verify.ts`
 * re-checks all 67 edges against the target with anti-joins, independently of
 * how the rows got there.
 *
 * ONE TRANSACTION AROUND EVERYTHING, WHICH IS WHAT MAKES THE REFUSAL HONEST.
 * A copy that could abort half way would leave "the target has rows in it"
 * meaning "the migration ran, or it did not, and nobody can tell which" — at
 * which point the operator's only safe move is to drop the database. Either
 * the whole history is there or none of it is, so a populated target is
 * unambiguous evidence that the copy already succeeded and can be refused.
 *
 * VALUES ARE PASSED THROUGH UNTOUCHED, INCLUDING SQLITE'S 0 AND 1 FOR
 * BOOLEANS, and that is measured rather than hoped for. `node-postgres` sends
 * a parameter as text with an unspecified type oid, so the server parses it in
 * the destination column's own type — and boolean input accepts "0" and "1".
 * The obvious alternative is a type map: read `information_schema.columns`,
 * find the 12 boolean columns, coerce those. It was rejected as a third
 * declaration of the schema's types, to be kept in step with the two that
 * already exist, doing work the server does correctly.
 *
 * NOTHING HERE LOGS A VALUE. Several of these tables hold encrypted
 * credentials and adapter session state, and all of them hold one person's
 * finances; to this file they are columns. Progress is reported as table names
 * and row counts, which is the whole of what an operator needs to see.
 */
import type DatabaseType from "better-sqlite3";
import type { PgConnection } from "./migrate";

/** A copy that cannot proceed, as distinct from a connection that failed. */
export class DataCopyError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "DataCopyError";
  }
}

/**
 * Tables present in a target that are never copied into it.
 *
 * `schema_migrations` is the applier's own bookkeeping and belongs to the
 * TARGET: `npm run migrate:pg` has just written the version it built, and
 * copying the source's row over it would either overwrite that with a SQLite
 * chain version or — on the real database, which has no such table — silently
 * do nothing. The two chains are numbered independently and there is no
 * reading under which one database's migration state is the other's.
 */
export const NEVER_COPIED = ["schema_migrations"];

/**
 * How many autoincrement sequences the schema is supposed to have.
 *
 * ASSERTED AT RUNTIME AND NOT ONLY IN A TEST. `sequencePlans` is the single
 * source of WHICH tables have sequences — the copier and the verifier both
 * read it — so a plan that silently loses a table is set and checked
 * identically and the verifier reports 24 of 24 correct. There is nothing
 * inside the agreement that can notice, which is the same structural blindness
 * that makes the sequence checks the only ones of their kind in the repository.
 * A count declared here and compared on every run is the outside observer.
 *
 * ADR-0004 counted 25 of the 42 tables; `health_scores` (migration 3, ADR-0008)
 * made it 26 of 43, and ADR-0010's `api_audit` (migration 4) 27 of 44; `personal_access_tokens` (migration 5, a text key) adds a table and no sequence; `consents` (migration 27, #79) has a serial id and makes it 28 (`consent_states` is keyed on a hash); `route_comparisons` (migration 30, #85) has a serial id and makes it 29; dropping `financing_events` (migration 41, #179) takes it back to 28; dropping `advice` (migration 43, #174) takes it to 27; dropping `ai_calls` (migration 45, #180) takes it to 26. If a migration legitimately adds or removes one, this number
 * changes in the same commit — which is the point.
 */
export const EXPECTED_SEQUENCES = 26;

/** Postgres's bind-parameter ceiling: the wire protocol counts them in a uint16. */
const MAX_BIND_PARAMETERS = 65535;

/** Rows per `INSERT`, so a batch of a narrow table is not a million values wide. */
const MAX_BATCH_ROWS = 500;

/**
 * A table and column whose ids come from a sequence, and where that sequence
 * should be left standing.
 */
export interface SequencePlan {
  table: string;
  column: string;
  /**
   * What `sqlite_sequence` records, or `undefined` when the table has never
   * held a row and therefore has no entry there at all.
   */
  issued: number | undefined;
  /** The `setval` to issue: a value, and whether it counts as already used. */
  setTo: { value: number; isCalled: boolean };
}

/** What a completed copy did, as counts. */
export interface CopyResult {
  tables: { table: string; rows: number }[];
  totalRows: number;
}

/**
 * The one place a driver error becomes text for a human to read.
 *
 * IT RETURNS `.message` AND DELIBERATELY NOT THE WHOLE ERROR, because on a
 * failed `INSERT` Postgres puts the offending row in `err.detail` — literally
 * `Failing row contains (...)`, every column of it. On these tables that is a
 * balance, a counterparty, or an encrypted credential, and `console.error(err)`
 * or a structured logger's `JSON.stringify` would put it in a log file. The
 * scripts' data safety currently rests on their happening to print `.message`;
 * routing every report through here makes it a mechanism instead of a habit,
 * and `copy.test.ts` asserts it against an error shaped like a real one.
 *
 * `err.message` ITSELF IS SAFE AND THAT WAS CHECKED, not assumed: `pg` builds
 * it from the server's primary message, which names the constraint, the column
 * and the table and never a value. `detail`, `where` and `internalQuery` are
 * the fields that carry data, and none of them is read here.
 */
export function reportableError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Quote an identifier, and refuse anything that is not one.
 *
 * Table and column names cannot be bound as parameters, so they are the one
 * thing in this file that is interpolated into SQL. They come from the
 * source's own catalogue, so this is a guard rather than a sanitiser — its job
 * is to make sure that stays true, because the failure it prevents is a value
 * arriving here one day and being concatenated like a name.
 */
export function identifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new DataCopyError(
      `${JSON.stringify(name)} is not an identifier this copier will put into SQL.`,
    );
  }
  return `"${name}"`;
}

/** How many rows of a table this wide fit in one `INSERT`. */
export function batchRows(columns: number): number {
  /* At least one, always. A batch size of 0 — which is what the division
     alone gives for an impossibly wide table — is an infinite loop, and a
     hang is a worse failure than any error message. */
  return Math.max(1, Math.min(MAX_BATCH_ROWS, Math.floor(MAX_BIND_PARAMETERS / columns)));
}

/** Base tables in the source, views and bookkeeping excluded. */
function baseTables(db: DatabaseType.Database): string[] {
  const rows = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all() as { name: string }[];
  return rows.map((r) => r.name).filter((name) => !NEVER_COPIED.includes(name));
}

/** Every foreign key between two different tables, as child → parent. */
function tableEdges(db: DatabaseType.Database, tables: Set<string>): [string, string][] {
  const edges: [string, string][] = [];
  for (const child of tables) {
    const keys = db.prepare(
      `SELECT "table" AS parent FROM pragma_foreign_key_list(?)`,
    ).all(child) as { parent: string }[];
    for (const { parent } of keys) {
      // A self-reference constrains the order of ROWS, not of tables, and
      // leaving it in here would make every such table its own cycle.
      if (parent === child) continue;
      if (tables.has(parent)) edges.push([child, parent]);
    }
  }
  return edges;
}

/**
 * The source's tables, each after every table it references.
 *
 * A CYCLE IS AN ERROR RATHER THAN A SHORTER LIST. There is no cycle in the
 * schema today. If one is added, the tempting implementation — emit whatever
 * the sort can reach and stop — reports success having copied 40 of 42 tables,
 * and the missing two are only visible in the verifier afterwards. Refusing
 * names the tables involved while the reader is still looking at the migration.
 */
export function copyableTables(db: DatabaseType.Database): string[] {
  const tables = baseTables(db);
  const remaining = new Set(tables);
  const edges = tableEdges(db, remaining);

  const parentsOf = new Map<string, Set<string>>(tables.map((t) => [t, new Set()]));
  for (const [child, parent] of edges) parentsOf.get(child)!.add(parent);

  const order: string[] = [];
  const placed = new Set<string>();
  while (remaining.size > 0) {
    /* Alphabetically among the tables that are ready, so the order is stable
       run to run: a copy whose table order moved between two runs would make
       two logs impossible to diff, which is the only way anybody reads them. */
    const ready = [...remaining]
      .filter((t) => [...parentsOf.get(t)!].every((p) => placed.has(p)))
      .sort();

    if (ready.length === 0) {
      throw new DataCopyError(
        "the source's foreign keys contain a cycle, so there is no order in which these "
        + `tables can be inserted: ${[...remaining].sort().join(", ")}. `
        + "None of the target's foreign keys is DEFERRABLE, so insertion order is the "
        + "only thing that can satisfy them and this copy cannot proceed.",
      );
    }

    for (const table of ready) {
      order.push(table);
      placed.add(table);
      remaining.delete(table);
    }
  }
  return order;
}

/**
 * The id and parent columns of a table that references itself, if it does.
 *
 * `categories` is the only one in this schema, and it is not a curiosity: 9 of
 * its rows in the real database have a parent with a HIGHER rowid, so natural
 * order fails the constraint on the first of those 9.
 */
export function selfReference(
  db: DatabaseType.Database,
  table: string,
): { id: string; parent: string } | undefined {
  const keys = db.prepare(
    `SELECT "table" AS parent, "from" AS child_column, "to" AS parent_column
       FROM pragma_foreign_key_list(?)`,
  ).all(table) as { parent: string; child_column: string; parent_column: string | null }[];

  const self = keys.find((k) => k.parent === table);
  if (!self) return undefined;
  /* `to` is null when the key references the parent's primary key implicitly,
     which is how a `REFERENCES categories(id)` on the rowid alias can arrive. */
  const id = self.parent_column ?? primaryKeyColumn(db, table);
  if (!id) {
    throw new DataCopyError(
      `${table} references itself but names no column to order its rows by.`,
    );
  }
  return { id, parent: self.child_column };
}

/** The single-column primary key of a table, or `undefined` if it has none. */
function primaryKeyColumn(db: DatabaseType.Database, table: string): string | undefined {
  const pk = (db.prepare(`SELECT name, pk FROM pragma_table_info(?)`).all(table) as
    { name: string; pk: number }[]).filter((c) => c.pk > 0);
  return pk.length === 1 ? pk[0]!.name : undefined;
}

/**
 * Rows reordered so that a parent always precedes its children.
 *
 * A ROW WHOSE PARENT IS NOT IN THE SET IS STILL EMITTED, and that is the one
 * decision here worth arguing about. It will fail the foreign key on the
 * target, which is correct — a dangling reference is a real defect and
 * Postgres naming the column is the clearest report of it available. What this
 * must not do is quietly drop the row, because then the only trace is a row
 * count that differs at the very end of the run, which says nothing about
 * which row or why.
 */
export function orderByParent<T extends unknown[]>(
  rows: T[],
  idAt: number,
  parentAt: number,
): T[] {
  const present = new Set(rows.map((r) => r[idAt]));
  const emitted = new Set<unknown>();
  const ordered: T[] = [];
  let remaining = rows;

  while (remaining.length > 0) {
    const ready: T[] = [];
    const waiting: T[] = [];
    for (const row of remaining) {
      const parent = row[parentAt];
      const blocked = parent !== null && parent !== undefined
        && present.has(parent) && !emitted.has(parent)
        // A row that is its own parent can never be unblocked by waiting.
        && parent !== row[idAt];
      (blocked ? waiting : ready).push(row);
    }

    if (ready.length === 0) {
      throw new DataCopyError(
        `${remaining.length} rows form a cycle through their parent column, so there is `
        + "no order in which they satisfy a self-referencing foreign key.",
      );
    }

    for (const row of ready) {
      ordered.push(row);
      emitted.add(row[idAt]);
    }
    remaining = waiting;
  }
  return ordered;
}

/**
 * One plan per autoincrement table, whether or not `sqlite_sequence` knows it.
 *
 * DERIVED FROM THE SCHEMA AND THEN JOINED TO `sqlite_sequence`, WHICH IS THE
 * WHOLE POINT. ADR-0004 and the ticket both say 25 sequences; the real
 * database's `sqlite_sequence` has 23 rows, because SQLite writes that row on a
 * table's FIRST insert and two of the 25 have never held one. Reading the
 * sequence table would have produced 23 plans, left two sequences untouched,
 * and recorded nothing about the decision.
 *
 * A MISSING ROW AND A RECORDED ZERO ARE THE SAME ANSWER, and the real database
 * has one of each. Both mean "this table has never issued an id", both leave
 * the sequence at its own start, and neither can be expressed as a value:
 * `setval(seq, 0)` is an error, because a sequence's domain begins at 1. So the
 * state is said with `is_called` — `setval(seq, 1, false)`, which is literally
 * what `CREATE SEQUENCE` leaves behind, making the call a no-op against a fresh
 * target and a repair against one a half-finished run had already moved.
 */
export function sequencePlans(db: DatabaseType.Database): SequencePlan[] {
  const issued = new Map(
    (db.prepare("SELECT name, seq FROM sqlite_sequence").all() as
      { name: string; seq: number }[]).map((r) => [r.name, r.seq]),
  );

  const plans: SequencePlan[] = [];
  for (const table of baseTables(db)) {
    const sql = (db.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).get(table) as { sql: string | null } | undefined)?.sql;
    /* AUTOINCREMENT in the DDL is the authority, not the presence of a
       `sqlite_sequence` row — that is the 23-versus-25 difference. It is also
       not the column's declared type: a text primary key is `PRIMARY KEY` too,
       and 17 of the 42 tables have one. */
    if (!sql || !/\bAUTOINCREMENT\b/i.test(sql)) continue;

    const column = primaryKeyColumn(db, table);
    if (!column) {
      throw new DataCopyError(
        `${table} is declared AUTOINCREMENT but has no single-column primary key, so `
        + "there is no column whose sequence could be advanced.",
      );
    }

    const recorded = issued.get(table);
    plans.push({
      table,
      column,
      issued: recorded,
      setTo: recorded !== undefined && recorded >= 1
        ? { value: recorded, isCalled: true }
        : { value: 1, isCalled: false },
    });
  }
  return plans;
}

/** `COUNT(*)` per table in the source. */
export function sourceCounts(
  db: DatabaseType.Database,
  tables: string[],
): Map<string, number> {
  /* A TABLE THE SOURCE DOES NOT HAVE IS LEFT OUT, not counted as 0. The
     caller may be comparing over the UNION of both databases' tables, so it
     can legitimately ask about a table that exists only in the target — and
     `undefined` is what makes `compareCounts` report "no such table" rather
     than a difference between 0 and 7. */
  const present = new Set(
    (db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).all() as { name: string }[]).map((r) => r.name),
  );

  const counts = new Map<string, number>();
  for (const table of tables) {
    if (!present.has(table)) continue;
    const row = db.prepare(`SELECT count(*) AS n FROM ${identifier(table)}`).get() as { n: number };
    counts.set(table, row.n);
  }
  return counts;
}

/** Postgres's code for "relation does not exist". */
export const UNDEFINED_TABLE = "42P01";

/**
 * The target's own base tables, so a table the source lacks is still seen.
 *
 * WITHOUT THIS THE VERIFIER'S SCOPE IS THE SOURCE'S SCOPE, which means a table
 * that exists only in the target is never looked at — not counted, not
 * compared, and not noticed by the re-run refusal. Surplus ROWS were caught
 * and surplus TABLES were not, and a checker that quietly narrows its own
 * scope is the failure this module's own comments warn about.
 */
export async function targetTables(pg: PgConnection): Promise<string[]> {
  const { rows } = await pg.query(
    "SELECT table_name AS name FROM information_schema.tables"
    + " WHERE table_schema = 'public' AND table_type = 'BASE TABLE'"
    + " ORDER BY table_name",
  );
  return (rows as { name: string }[])
    .map((r) => r.name)
    .filter((name) => !NEVER_COPIED.includes(name));
}

/**
 * Which of the target's tables already hold rows.
 *
 * This is the whole of the re-run refusal's evidence, and it is trustworthy
 * only because the copy is one transaction: a populated table cannot be the
 * wreckage of a half-finished run.
 */
export async function populatedTargetTables(
  pg: PgConnection,
  tables: string[],
): Promise<{ table: string; rows: number }[]> {
  const found: { table: string; rows: number }[] = [];
  for (const table of tables) {
    /* A MISSING RELATION RAISES 42P01, IT DOES NOT RETURN NO ROWS, and the
       first version of this guarded for the wrong one. `count(*)` answers
       exactly one row for any table that EXISTS, including an empty one — so
       there is no zero-row case to handle, and a table absent from the target
       arrives here as an error from the driver. Skipped rather than raised,
       because "the target has no such table" is not a reason to refuse a copy
       INTO it; it is a difference, and `compareCounts` is what reports it. */
    let rows: unknown[];
    try {
      ({ rows } = await pg.query(`SELECT count(*) AS n FROM ${identifier(table)}`));
    } catch (err) {
      if ((err as { code?: string }).code === UNDEFINED_TABLE) continue;
      throw err;
    }
    /* `count(*)` IS A BIGINT AND `pg` HANDS IT BACK AS A STRING rather than
       narrowing a 64-bit integer to a double on the reader's behalf — the same
       conversion `pgDriver.read` needs for `version`. Left as a string it is
       truthy and `> 0` compares by coercion, so the refusal would appear to
       work and the count in its message would read `"0"`. */
    const n = Number((rows[0] as { n: string | number }).n);
    if (n > 0) found.push({ table, rows: n });
  }
  return found;
}

/** The column names of a source table, in the source's own order. */
function columnsOf(db: DatabaseType.Database, table: string): string[] {
  return (db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as
    { name: string }[]).map((c) => c.name);
}

/**
 * Copy the named tables from the source into the target, in one transaction.
 *
 * The tables are copied in the order given, which is the caller's job to get
 * right — `copyableTables` is what produces one that satisfies the target's
 * foreign keys.
 */
export async function copyRows(
  db: DatabaseType.Database,
  pg: PgConnection,
  tables: string[],
  options: { onTable?: (table: string, rows: number) => void } = {},
): Promise<CopyResult> {
  const result: CopyResult = { tables: [], totalRows: 0 };

  await pg.query("BEGIN");
  try {
    for (const table of tables) {
      const columns = columnsOf(db, table);
      if (columns.length === 0) {
        throw new DataCopyError(`${table} has no columns in the source.`);
      }
      const quoted = columns.map(identifier);

      /* Read as arrays rather than objects, with the column list written out.
         `SELECT *` would leave the value order dependent on the source's
         column order agreeing with the list in the INSERT, which is exactly
         the kind of agreement that holds until a column is added. */
      const select = `SELECT ${quoted.join(", ")} FROM ${identifier(table)}`;
      let rows = db.prepare(select).raw(true).all() as unknown[][];

      const self = selfReference(db, table);
      if (self) {
        const idAt = columns.indexOf(self.id);
        const parentAt = columns.indexOf(self.parent);
        if (idAt === -1 || parentAt === -1) {
          throw new DataCopyError(
            `${table} references itself through ${self.parent} → ${self.id}, and one of `
            + "those columns is not in the table.",
          );
        }
        rows = orderByParent(rows, idAt, parentAt);
      }

      const perBatch = batchRows(columns.length);
      for (let at = 0; at < rows.length; at += perBatch) {
        const batch = rows.slice(at, at + perBatch);
        const values: unknown[] = [];
        const tuples = batch.map((row) => {
          const placeholders = row.map((value) => {
            values.push(value);
            return `$${values.length}`;
          });
          return `(${placeholders.join(", ")})`;
        });
        await pg.query(
          `INSERT INTO ${identifier(table)} (${quoted.join(", ")}) VALUES ${tuples.join(", ")}`,
          values,
        );
      }

      result.tables.push({ table, rows: rows.length });
      result.totalRows += rows.length;
      options.onTable?.(table, rows.length);
    }
    await pg.query("COMMIT");
  } catch (err) {
    /* Postgres has already aborted the transaction, so this ROLLBACK is what
       gets the connection back into a state anything else can use — without
       it every later query answers "current transaction is aborted", including
       the ones an error report wants to make. */
    await pg.query("ROLLBACK");
    throw err;
  }
  return result;
}

/** A plan joined to the name Postgres actually gave the sequence. */
export type ResolvedSequence = SequencePlan & { sequence: string };

/** Where one sequence ended up, and which of the three floors decided it. */
export interface SequenceAdvance {
  sequence: string;
  table: string;
  /** The highest id the source ever issued, or 0 if it issued none. */
  recorded: number;
  /** The highest id in the target's rows, or 0 on an empty table. */
  liveMax: number;
  /** The highest id the sequence had already issued before this ran. */
  sequenceWas: number;
  /** The highest id issued after this ran. Never below `sequenceWas`. */
  setTo: number;
  /** `setval` was actually issued. False means the sequence was already high enough. */
  raised: boolean;
  /** The target's own rows were above the source's record. */
  raisedByLiveRows: boolean;
}

/**
 * Ask Postgres what each sequence is called, rather than building the name.
 *
 * `serial` names its sequence `<table>_<column>_seq`, and string-building that
 * is right until it is not: Postgres truncates a generated name at 63 bytes
 * and disambiguates collisions with a suffix, and `ALTER SEQUENCE ... RENAME`
 * leaves the ownership intact while changing the name. `pg_get_serial_sequence`
 * follows the column's actual dependency, so it cannot disagree with the
 * database it is being asked about.
 *
 * A NULL ANSWER IS AN ERROR AND NOT AN EMPTY LIST. It means the column the
 * source declares AUTOINCREMENT has no sequence attached in the target — a
 * `serial` that arrived as a plain `integer`. Nothing else in the repository
 * would catch that: the schema parity test compares the two DECLARATIONS, and
 * inserts with explicit ids, which is all this migration does, work perfectly
 * against a column with no default. It fails on the first write the app makes.
 */
export async function resolveSequences(
  pg: PgConnection,
  plans: SequencePlan[],
): Promise<ResolvedSequence[]> {
  const resolved: ResolvedSequence[] = [];
  for (const plan of plans) {
    const { rows } = await pg.query("SELECT pg_get_serial_sequence($1, $2) AS name", [
      plan.table,
      plan.column,
    ]);
    const name = (rows[0] as { name: string | null } | undefined)?.name;
    if (!name) {
      throw new DataCopyError(
        `${plan.table}.${plan.column} is AUTOINCREMENT in the source but has no sequence in `
        + "the target, so nothing would assign it an id. Check that the column is `serial` "
        + "in migrations/postgres and that the chain has been applied.",
      );
    }
    /* Returned schema-qualified, e.g. `public.transactions_id_seq`. The schema
       is dropped so the name passes `identifier`, which is what keeps it out
       of interpolated SQL as anything but a single quoted name. */
    resolved.push({ ...plan, sequence: name.includes(".") ? name.split(".").pop()! : name });
  }
  return resolved;
}

/**
 * Advance every sequence to the value the source recorded.
 *
 * NOT IN THE COPY'S TRANSACTION, AND IT CANNOT BE. A sequence is
 * non-transactional in Postgres by design: `setval` is not undone by a
 * rollback. Putting it inside the copy's transaction would therefore be a lie
 * about atomicity — the rows would roll back and the sequences would not — so
 * it runs afterwards, deliberately, and the verifier is what catches a process
 * that died in between. `scripts/migrate-data.ts --sequences` re-runs just
 * this step for exactly that case.
 *
 * IT IS IDEMPOTENT. Every call sets an absolute value read from the source, so
 * running it twice leaves the same state as running it once — which is what
 * makes re-running it a safe repair rather than a second guess.
 */
export async function advanceSequences(
  pg: PgConnection,
  resolved: ResolvedSequence[],
): Promise<SequenceAdvance[]> {
  const advances: SequenceAdvance[] = [];
  for (const plan of resolved) {
    /* THIS RAISES A SEQUENCE AND CANNOT LOWER ONE. That is the whole contract,
       it is why the message in `sequenceProblems` can recommend `--sequences`
       without knowing anything about the target's state, and it took two goes
       to get right.

       WHY IT MUST NEVER LOWER. `--sequences` deliberately skips the
       populated-target refusal, because the state it exists for is a target
       that ALREADY HOLDS the history — a run that died between the copy's
       COMMIT and these calls. `setval` is non-transactional, so a lowering is
       not undone by anything.

       THE FLOOR HAS THREE INPUTS AND THE THIRD ONE WAS MISSING.

         1. what `sqlite_sequence` recorded — the ids the source issued
         2. `max(id)` in the target — the ids the target's rows occupy
         3. WHERE THE SEQUENCE ITSELF ALREADY IS

       With only the first two, a sequence sitting ahead of its own rows was
       pulled back down to `max(id)`. That reads like a corner case and is the
       NORMAL STATE of this schema: a long-lived database can have issued 28,683 ids
       for 10,000 surviving rows. ADR-0004 chooses `sqlite_sequence` over
       `max(id)` precisely so that ids stay monotonic across re-imports and
       dedupes — so after cutover every rolled-back insert and every dedupe
       advances the Postgres sequence past its rows, and a repair that ignored
       input 3 would hand those ids straight back out. Nothing collides, so
       nothing fails; ids issued once are simply issued twice, in the schema
       whose stated design is that they are not.

       THE `setval` IS SKIPPED ENTIRELY WHEN IT WOULD NOT RAISE, rather than
       being called with a value equal to the current one. A `CASE` in the
       target list short-circuits, so the volatile call does not run on the
       branch that is not taken — which means a concurrent `nextval` cannot be
       clobbered by a write this function decided it did not need to make.

       THE `seq.issued` IN THE `GREATEST` AND THE `CASE` GUARD ARE TWO
       INDEPENDENT DEFENCES, AND BOTH STAY. Removing either one leaves the
       tests green — that was measured, not guessed, by deleting each in turn —
       because either alone is enough to stop a lowering. Deleting BOTH fails
       two live tests, which is the only combination that does. So the next
       reader will correctly observe that one of them is redundant, and the
       reason to keep it anyway is that this is the operation whose failure
       mode is silent: no error, no failed check, just ids handed out twice.
       A second guard on that costs one `GREATEST` argument.

       ONE STATEMENT, so there is no read-then-write window of its own. The
       sequence is read through an interpolated `identifier` because
       `last_value`/`is_called` live on the sequence RELATION and cannot be
       reached through the `regclass` parameter `setval` takes; `pg_sequences`
       does not expose `is_called`, and without it `last_value` is ambiguous by
       exactly one.

       `GREATEST(v, 1)` AND `v >= 1` ARE THE ZERO CASE. A sequence's domain
       starts at 1, so `setval(seq, 0)` is an error rather than a way to say
       "nothing has been issued". That state is said with `is_called = false`,
       which is what `CREATE SEQUENCE` leaves behind.

       AND THE SOURCE FLOOR IS 0, NOT 1, FOR A SEQUENCE THAT HAS ISSUED
       NOTHING. `setTo` describes the intended end state — `{ value: 1,
       isCalled: false }` — while the floor is "the highest id ever issued",
       which for a table that has issued none is zero. Passing 1 made `v >= 1`
       true and set `is_called`, so a fresh sequence handed out 2 and id 1 was
       skipped forever. The 23-versus-25 live test caught that. */
    const floor = plan.setTo.isCalled ? plan.setTo.value : 0;

    const { rows } = await pg.query(
      `WITH live AS (`
      + `  SELECT coalesce(max(${identifier(plan.column)}), 0) AS m FROM ${identifier(plan.table)}`
      + `), seq AS (`
      + `  SELECT GREATEST(`
      + `    CASE WHEN is_called THEN last_value ELSE last_value - 1 END, 0`
      + `  ) AS issued FROM ${identifier(plan.sequence)}`
      + `), target AS (`
      + `  SELECT live.m, seq.issued, GREATEST($2::bigint, live.m, seq.issued) AS v`
      + `    FROM live, seq`
      + `) `
      + `SELECT coalesce(`
      + `    CASE WHEN v > issued THEN setval($1, GREATEST(v, 1), v >= 1) END,`
      + `    issued`
      + `  ) AS set_to,`
      + `  m AS live_max, issued AS seq_issued, (v > issued) AS raised`
      + ` FROM target`,
      [plan.sequence, floor],
    );

    const row = rows[0] as {
      set_to: string | number;
      live_max: string | number;
      seq_issued: string | number;
      raised: boolean;
    } | undefined;
    if (row === undefined) {
      throw new DataCopyError(
        `advancing ${plan.sequence} returned nothing, so it is unknown where it now sits.`,
      );
    }

    const liveMax = Number(row.live_max);
    const sequenceWas = Number(row.seq_issued);
    const setTo = Number(row.set_to);

    /* THE POST-CONDITION, CHECKED RATHER THAN ASSUMED. The only way to reach
       this is a `nextval` from another session landing between the read and
       the write, which is possible because a sequence is non-transactional
       and no lock is taken. Raised loudly because the alternative is silent id
       reuse, and the fix is a sentence an operator can act on. */
    if (setTo < sequenceWas) {
      throw new DataCopyError(
        `${plan.sequence} was at ${sequenceWas} and is now at ${setTo}, so this repair `
        + "lowered it. That is only possible if something wrote to the database while it "
        + "ran. Stop the application and run it again — ids below the old position may "
        + "already have been issued twice.",
      );
    }

    advances.push({
      sequence: plan.sequence,
      table: plan.table,
      recorded: floor,
      liveMax,
      sequenceWas,
      setTo,
      raised: row.raised,
      /* Reported because it means something specific: the target has rows with
         ids above anything the SQLite file knows about, which is only possible
         if something has been writing to Postgres since the copy. On a cutover
         that is a surprise worth reading about. */
      raisedByLiveRows: liveMax > floor,
    });
  }
  return advances;
}
