/**
 * Proving the migrated Postgres holds the history the SQLite file holds.
 *
 * WHY THIS IS A SEPARATE MODULE AND A SEPARATE COMMAND. It has to be runnable
 * against a database that was migrated an hour ago, or last week, by somebody
 * else, from a machine that never ran the copy — because the question "is the
 * production database actually complete" outlives the run that populated it.
 * Folding it into the copier would make the answer available exactly once, at
 * the moment an operator is least able to act on it.
 *
 * IT IS `AGENTS.md` § "Count the rows before and after" EXTENDED ACROSS TWO
 * DATABASES. That rule exists because `drizzle-kit push --force` once deleted
 * every transaction in the real database and reported "Changes applied" with
 * an exit code of 0; the loss was found much later by a UI test that happened
 * to assert a table was on screen. The failure mode is silent by nature — the
 * command succeeds, the schema is right, and the data is gone — so the check
 * cannot be "the app looks fine". It is `COUNT(*)` per table, compared
 * programmatically, in both directions.
 *
 * THE SEQUENCE ASSERTIONS ARE THE ONLY CHECK OF THEIR KIND THAT WILL EVER
 * EXIST HERE. SQLite has no sequences, so a sequence left behind is
 * structurally invisible to the test suite and to CI — there is no SQLite
 * behaviour that could differ. It surfaces as a duplicate-key error on the
 * first insert into that table, in production, possibly months later. That is
 * why this file checks two separate things about every sequence and not one.
 *
 * AND THE TWO ARE NOT THE SAME CHECK. "Above every live id" is what stops the
 * next insert colliding. "Above every id the source ever issued" is what
 * ADR-0004 actually asks for, and it is strictly stronger: `period_lines` and
 * `property_valuations` in the real database are EMPTY and have issued ids, so
 * a sequence left at 1 passes every collision test there is and then re-issues
 * ids the history has already used — in a schema whose stated design is that a
 * re-import can be recognised rather than merged.
 *
 * REFERENTIAL INTEGRITY IS CHECKED RATHER THAN INFERRED. The copier inserts
 * parents before children, so in principle nothing can dangle — and "in
 * principle" is the problem, because that claim rests on a topological sort
 * derived from the SOURCE's foreign keys while the constraints being satisfied
 * belong to the TARGET. If the two declarations ever disagree, the copy
 * succeeds, every row count matches, and a reference points at nothing. A row
 * count cannot see that, so all 67 edges are anti-joined here.
 *
 * NOTHING IT PRINTS COMES FROM READING A ROW. The obvious helpful thing to do
 * when a count differs is to show a sample of the rows, and it would put
 * balances, counterparties and an encrypted credential into a log. Table
 * names, column names, constraint names and counts are the whole vocabulary.
 */
import type DatabaseType from "better-sqlite3";
import {
  identifier,
  sourceCounts,
  targetTables,
  UNDEFINED_TABLE,
  type SequencePlan,
} from "./copy";
import type { PgConnection } from "./migrate";

/** A table whose row count does not agree across the two databases. */
export interface CountDifference {
  table: string;
  /** `undefined` when the source has no such table. */
  source: number | undefined;
  /** `undefined` when the target has no such table. */
  target: number | undefined;
}

/** One sequence, what it will issue next, and what it must stay clear of. */
export interface SequenceCheck {
  table: string;
  column: string;
  sequence: string;
  /** The id the next insert would be given. */
  nextValue: number;
  /** The highest id present, or `undefined` on an empty table. */
  maxLiveId: number | undefined;
  /** What `sqlite_sequence` recorded, or `undefined` if it had no row. */
  issued: number | undefined;
}

/** A single-column foreign key in the target. */
export interface ForeignKeyEdge {
  constraint: string;
  child: string;
  childColumn: string;
  parent: string;
  parentColumn: string;
}

/** An id actually taken from a sequence, proving the next write does not collide. */
export interface ProbedSequence {
  table: string;
  sequence: string;
  granted: number;
  maxLiveId: number | undefined;
}

/** Everything the verifier found. Empty everywhere is a pass. */
export interface VerificationReport {
  /** How many tables were compared, so a pass states its own scope. */
  tablesCompared: number;
  differences: CountDifference[];
  sequences: SequenceCheck[];
  dangling: { edge: ForeignKeyEdge; rows: number }[];
  /** How many foreign keys were anti-joined, so a pass states its own scope. */
  foreignKeysChecked: number;
  /** Constraints this verifier is not able to check, named so nobody assumes it did. */
  unchecked: string[];
  probed: ProbedSequence[];
}

/** A bigint from `pg` arrives as a string; every count in this file goes through here. */
function count(row: unknown): number {
  return Number((row as { n: string | number }).n);
}

/**
 * Every table whose count differs, in both directions.
 *
 * A SURPLUS IS A DIFFERENCE AND NOT A BONUS. The tempting form of this check
 * is "did everything arrive", and it passes a target holding the history
 * twice — which is precisely what re-running a copy into a populated target
 * produces. The copier refuses that, and this must be able to see it anyway:
 * a verifier that trusts another component's guard is not a second opinion.
 *
 * A TABLE PRESENT IN ONE DATABASE AND NOT THE OTHER IS REPORTED AS SUCH,
 * rather than compared as `undefined`. "The migration skipped a table" and
 * "the migration emptied a table" need different responses, and `undefined`
 * silently satisfies neither `=== 0` nor `!== 0` in a useful way.
 */
export function compareCounts(
  source: Map<string, number>,
  target: Map<string, number>,
): CountDifference[] {
  const differences: CountDifference[] = [];
  for (const [table, n] of source) {
    const found = target.get(table);
    if (found !== n) differences.push({ table, source: n, target: found });
  }
  for (const [table, n] of target) {
    if (!source.has(table)) differences.push({ table, source: undefined, target: n });
  }
  return differences;
}

/** `COUNT(*)` per table in the target. */
export async function targetCounts(
  pg: PgConnection,
  tables: string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const table of tables) {
    /* A MISSING RELATION RAISES 42P01 RATHER THAN RETURNING NO ROWS, and the
       first version of this checked `rows.length === 0` — a case Postgres
       cannot produce, because `count(*)` answers one row for every table that
       exists. So a table absent from the target used to exit with a raw driver
       error instead of the named difference this comment promised. Left out of
       the map, which is what makes `compareCounts` report it as an absent
       table rather than as a count of zero. */
    let rows: unknown[];
    try {
      ({ rows } = await pg.query(`SELECT count(*) AS n FROM ${identifier(table)}`));
    } catch (err) {
      if ((err as { code?: string }).code === UNDEFINED_TABLE) continue;
      throw err;
    }
    counts.set(table, count(rows[0]));
  }
  return counts;
}

/**
 * Every way a sequence can be wrong, in words.
 *
 * ORDERED AND EXCLUSIVE, so one sequence produces at most one complaint. A
 * sequence far below both the live maximum and the issued maximum is one
 * defect with one fix, and reporting it twice makes a report of 25 sequences
 * read as if half of them were broken.
 */
export function sequenceProblems(checks: SequenceCheck[]): string[] {
  const problems: string[] = [];
  for (const c of checks) {
    /* NaN FIRST, BECAUSE IT PASSES EVERYTHING ELSE. `last_value` comes back
       from `pg` as a bigint string; if that conversion is ever dropped or
       mis-typed, `Number(undefined)` is NaN and every comparison below is
       false — so the verifier would report a clean bill of health on a
       database it failed to read. A string, by contrast, fails safely: it
       coerces and reports the collision. */
    if (!Number.isFinite(c.nextValue)) {
      problems.push(
        `${c.sequence}: could not read what it will issue next (got ${c.nextValue}), so `
        + `whether an insert into ${c.table} would collide is unknown.`,
      );
      continue;
    }

    if (c.maxLiveId !== undefined && c.nextValue <= c.maxLiveId) {
      /* THE REMEDY IS NAMED, because the standalone verifier is the path this
         is most often read on — somebody checking a database they did not
         migrate — and being told what is wrong without being told what to run
         leaves them to guess. `--sequences` is idempotent and cannot move a
         sequence backwards, so it is safe advice to give without conditions. */
      problems.push(
        `${c.sequence}: will issue ${c.nextValue} next, and ${c.table}.${c.column} already `
        + `holds ${c.maxLiveId}. The next insert fails on the primary key. `
        + "Run `npm run migrate:data -- --sequences` to raise it.",
      );
      continue;
    }

    /* THE CHECK `max(id)` CANNOT MAKE. An empty table with ids in its past has
       no live maximum to collide with, so the collision test above passes a
       sequence sitting at 1 — and then the table re-issues ids its own history
       has used. ADR-0004 advances to the `sqlite_sequence` value for exactly
       this reason, and this is the assertion that the advancement happened. */
    if (c.issued !== undefined && c.issued >= 1 && c.nextValue <= c.issued) {
      problems.push(
        `${c.sequence}: will issue ${c.nextValue} next, but the source has already issued `
        + `ids up to ${c.issued} for ${c.table}. Ids would be reused. `
        + "Run `npm run migrate:data -- --sequences` to raise it.",
      );
    }
  }
  return problems;
}

/**
 * What each sequence will issue next, and the highest id it has to clear.
 *
 * `last_value` AND `is_called` ARE READ FROM THE SEQUENCE ITSELF, not from
 * `pg_sequences`, because that view does not expose `is_called` — and without
 * it `last_value` is ambiguous by exactly one. A fresh sequence reads
 * `last_value = 1, is_called = false` and will issue 1; an used one reads
 * `last_value = 1, is_called = true` and will issue 2. `pg_sequences` shows
 * NULL for the first of those, which is the one case a reader most needs to
 * tell apart from the second.
 */
export async function sequenceChecks(
  pg: PgConnection,
  resolved: (SequencePlan & { sequence: string })[],
): Promise<SequenceCheck[]> {
  const checks: SequenceCheck[] = [];
  for (const plan of resolved) {
    const state = await pg.query(
      `SELECT last_value, is_called FROM ${identifier(plan.sequence)}`,
    );
    const row = state.rows[0] as { last_value: string | number; is_called: boolean } | undefined;
    const last = Number(row?.last_value);
    const nextValue = row === undefined
      ? Number.NaN
      : row.is_called ? last + 1 : last;

    const max = await pg.query(
      `SELECT max(${identifier(plan.column)}) AS n FROM ${identifier(plan.table)}`,
    );
    const raw = (max.rows[0] as { n: string | number | null } | undefined)?.n;
    checks.push({
      table: plan.table,
      column: plan.column,
      sequence: plan.sequence,
      nextValue,
      // `max()` over no rows is SQL NULL, which is the honest "there is
      // nothing to collide with" and must not become 0.
      maxLiveId: raw === null || raw === undefined ? undefined : Number(raw),
      issued: plan.issued,
    });
  }
  return checks;
}

/**
 * Take one real id from every sequence, which is the acceptance criterion.
 *
 * "A write succeeds immediately after migration, into each table that has a
 * sequence." The literal reading is 25 inserts, and it was rejected: every one
 * needs values for its NOT NULL columns and valid parents for its foreign
 * keys, so it would mean 25 hand-built fixture rows of invented financial data
 * written into the database this exercise exists to protect.
 *
 * `nextval` IS THE SAME PROOF WITHOUT THE FIXTURES. The failure the criterion
 * is about is an insert with no explicit id taking `nextval(seq)` and
 * colliding with a row that already exists; asking the sequence for an id and
 * checking it clears the live maximum tests exactly that, on the real
 * sequence, with no row written.
 *
 * IT CONSUMES AN ID AND THAT IS FREE HERE. A sequence is non-transactional, so
 * this cannot be rolled back — 25 ids are spent per run. In a schema where
 * `transactions` has already discarded more than half the ids it issued, and
 * whose design says gaps are expected, that costs nothing. `--read-only` skips
 * it for anybody who would rather have the arithmetic alone.
 */
export async function probeNextIds(
  pg: PgConnection,
  checks: SequenceCheck[],
): Promise<ProbedSequence[]> {
  const probed: ProbedSequence[] = [];
  for (const c of checks) {
    const { rows } = await pg.query("SELECT nextval($1) AS n", [c.sequence]);
    probed.push({
      table: c.table,
      sequence: c.sequence,
      granted: count(rows[0]),
      maxLiveId: c.maxLiveId,
    });
  }
  return probed;
}

/** Every probe whose id would have landed on an existing row. */
export function probeProblems(probed: ProbedSequence[]): string[] {
  return probed
    .filter((p) => !Number.isFinite(p.granted)
      || (p.maxLiveId !== undefined && p.granted <= p.maxLiveId))
    .map((p) =>
      `${p.sequence}: the next id it actually issued was ${p.granted}, and `
      + `${p.table} already holds ${p.maxLiveId}. A write would fail.`);
}

/**
 * The target's single-column foreign keys, and the ones this cannot check.
 *
 * NAMED RATHER THAN SKIPPED. All 67 of the baseline's keys are single-column,
 * checked against the applied schema rather than assumed. A composite one
 * added later cannot be anti-joined by the query below, and a checker that
 * silently narrows its own scope is worse than an absent one: its green result
 * is read as coverage it does not have.
 */
export async function foreignKeyEdges(
  pg: PgConnection,
): Promise<{ edges: ForeignKeyEdge[]; unchecked: string[] }> {
  const { rows } = await pg.query(`
    SELECT c.conname                       AS conname,
           child.relname                   AS child,
           parent.relname                  AS parent,
           array_length(c.conkey, 1)       AS columns,
           child_col.attname               AS child_column,
           parent_col.attname              AS parent_column
      FROM pg_constraint c
      JOIN pg_namespace n      ON n.oid = c.connamespace
      JOIN pg_class child      ON child.oid = c.conrelid
      JOIN pg_class parent     ON parent.oid = c.confrelid
      LEFT JOIN pg_attribute child_col
             ON child_col.attrelid = c.conrelid  AND child_col.attnum  = c.conkey[1]
      LEFT JOIN pg_attribute parent_col
             ON parent_col.attrelid = c.confrelid AND parent_col.attnum = c.confkey[1]
     WHERE n.nspname = 'public' AND c.contype = 'f'
     ORDER BY child.relname, c.conname
  `);

  const edges: ForeignKeyEdge[] = [];
  const unchecked: string[] = [];
  for (const row of rows as {
    conname: string; child: string; parent: string; columns: string | number;
    child_column: string | null; parent_column: string | null;
  }[]) {
    if (Number(row.columns) !== 1 || !row.child_column || !row.parent_column) {
      unchecked.push(row.conname);
      continue;
    }
    edges.push({
      constraint: row.conname,
      child: row.child,
      childColumn: row.child_column,
      parent: row.parent,
      parentColumn: row.parent_column,
    });
  }
  return { edges, unchecked };
}

/** Rows whose reference points at nothing, per edge. */
export async function danglingReferences(
  pg: PgConnection,
  edges: ForeignKeyEdge[],
): Promise<{ edge: ForeignKeyEdge; rows: number }[]> {
  const found: { edge: ForeignKeyEdge; rows: number }[] = [];
  for (const edge of edges) {
    /* A NULL reference is not dangling — 13 of the 67 keys are `ON DELETE SET
       NULL` and an unset category is the ordinary state of a transaction
       nobody has classified. Without the `IS NOT NULL` this would report most
       of the history as broken. */
    const { rows } = await pg.query(
      `SELECT count(*) AS n`
      + ` FROM ${identifier(edge.child)} c`
      + ` LEFT JOIN ${identifier(edge.parent)} p`
      + ` ON p.${identifier(edge.parentColumn)} = c.${identifier(edge.childColumn)}`
      + ` WHERE c.${identifier(edge.childColumn)} IS NOT NULL`
      + ` AND p.${identifier(edge.parentColumn)} IS NULL`,
    );
    const n = count(rows[0]);
    if (n > 0) found.push({ edge, rows: n });
  }
  return found;
}

/** Whether a report is a pass. */
export function verificationFailed(report: VerificationReport): boolean {
  return report.differences.length > 0
    || report.dangling.length > 0
    /* AN EDGE THIS CANNOT CHECK IS A FAILURE, not a footnote. It used to be
       neither counted nor reported, so a verifier that had skipped a foreign
       key still printed "every foreign key in the target resolves" and exited
       0 — a green result read as coverage it did not have, which is the exact
       thing this file's header calls worse than an absent checker. Only
       composite keys are skippable today and the schema has none, so this can
       only fire on a change that added one; then it fails, and somebody
       decides deliberately. */
    || report.unchecked.length > 0
    || sequenceProblems(report.sequences).length > 0
    || probeProblems(report.probed).length > 0;
}

/**
 * The report as lines to print.
 *
 * Table names, column names, constraint names and counts only. A count of rows
 * is not a figure about anybody's money; a row is.
 */
export function describeVerification(report: VerificationReport): string[] {
  const lines: string[] = [];

  if (report.differences.length === 0) {
    lines.push(`row counts agree on all ${report.tablesCompared} tables`);
  } else {
    lines.push(`${report.differences.length} table(s) do not agree:`);
    for (const d of report.differences) {
      const source = d.source ?? "no such table";
      const target = d.target ?? "no such table";
      lines.push(`  ${d.table}: sqlite ${source}, postgres ${target}`);
    }
  }

  const problems = sequenceProblems(report.sequences);
  if (problems.length === 0) {
    lines.push(
      `${report.sequences.length} sequence(s) sit above every live id and above every id `
      + "the source has issued",
    );
  } else {
    lines.push(`${problems.length} sequence(s) are not where they should be:`);
    for (const p of problems) lines.push(`  ${p}`);
  }

  /* THE PROBE'S FINDINGS GET THEIR OWN HEADING rather than being appended to
     the arithmetic's list. They overlap almost entirely — a sequence that
     fails the arithmetic fails the probe — so printing both under one count
     read as "1 sequence is wrong" above two lines, which makes a reader look
     for a second sequence that does not exist. */
  const probeIssues = probeProblems(report.probed);
  if (report.probed.length > 0) {
    if (probeIssues.length === 0) {
      lines.push(
        `${report.probed.length} sequence(s) issued a fresh id clear of every existing row`,
      );
    } else {
      lines.push(`${probeIssues.length} sequence(s) issued an id that would not have been free:`);
      for (const p of probeIssues) lines.push(`  ${p}`);
    }
  }

  if (report.dangling.length === 0 && report.unchecked.length === 0) {
    /* THE COUNT IS IN THE LINE BECAUSE THE CLAIM IS ABOUT SCOPE. "Every
       foreign key resolves" was printed whether 67 edges had been checked or
       60, which makes the sentence true of whatever it happened to look at.
       Naming the number lets a reader compare it against the 67 the schema
       declares.

       AND IT IS WITHHELD ENTIRELY WHEN SOMETHING WAS SKIPPED. A clean
       foreign-key line printed beside a list of constraints nobody looked at
       is the sentence a reader takes away, and the one they should take away
       is the failure below. */
    lines.push(`all ${report.foreignKeysChecked} foreign keys checked, and every reference resolves`);
  } else if (report.dangling.length > 0) {
    lines.push(`${report.dangling.length} foreign key(s) have rows pointing at nothing:`);
    for (const d of report.dangling) {
      lines.push(
        `  ${d.edge.constraint}: ${d.rows} row(s) in ${d.edge.child}.${d.edge.childColumn} `
        + `with no ${d.edge.parent}.${d.edge.parentColumn}`,
      );
    }
  }

  if (report.unchecked.length > 0) {
    lines.push(
      `FAILED — ${report.unchecked.length} constraint(s) were NOT checked, because this `
      + `verifier cannot anti-join them: ${report.unchecked.join(", ")}. `
      + "Only a composite foreign key reaches this, and the schema had none when it was "
      + "written; extend `danglingReferences` to span multiple columns.",
    );
  }

  return lines;
}

/** Read both databases and judge. Writes nothing unless `probe` is set. */
export async function verifyMigration(
  db: DatabaseType.Database,
  pg: PgConnection,
  tables: string[],
  resolved: (SequencePlan & { sequence: string })[],
  options: { probe?: boolean } = {},
): Promise<VerificationReport> {
  /* THE UNION OF BOTH DATABASES' TABLES, NOT THE SOURCE'S LIST. Keyed on the
     source alone, `compareCounts`' target-only branch was unreachable: a table
     that exists only in Postgres was never counted, never compared and never
     reported, so surplus ROWS were caught and surplus TABLES were not. Its own
     test asserted a branch production could not get to. The union is what
     makes both directions real. */
  const inTarget = await targetTables(pg);
  const everyTable = [...new Set([...tables, ...inTarget])].sort();

  const differences = compareCounts(
    sourceCounts(db, everyTable),
    await targetCounts(pg, everyTable),
  );
  const sequences = await sequenceChecks(pg, resolved);
  const { edges, unchecked } = await foreignKeyEdges(pg);
  const dangling = await danglingReferences(pg, edges);
  const probed = options.probe ? await probeNextIds(pg, sequences) : [];

  return {
    tablesCompared: everyTable.length,
    differences,
    sequences,
    dangling,
    foreignKeysChecked: edges.length,
    unchecked,
    probed,
  };
}

/* ---------------------------------------------------------------------------
   A SNAPSHOT AGAINST ITS RESTORE: POSTGRES AGAINST POSTGRES.

   `verifyMigration` above compares a SQLite file with a Postgres, which is the
   cutover. The standing practice afterwards — snapshot with `pg_dump`, restore
   with `pg_restore`, docs/self-hosting/backups.md § Snapshot and restore — has two Postgres
   databases and no SQLite file, so it needs the same two questions asked of
   both: does every table hold as many rows, and will every sequence issue the
   id it would have issued. A restore that kept the rows and lost the sequence
   state is the quiet one: nothing collides until a table is written to.
--------------------------------------------------------------------------- */

/** One serial column's sequence, in the database it was read from. */
export interface SnapshotSequence {
  table: string;
  column: string;
  sequence: string;
  nextValue: number;
  maxLiveId: number | undefined;
}

/** What a database says about itself, in counts and ids and nothing else. */
export interface SnapshotFacts {
  counts: Map<string, number>;
  sequences: SnapshotSequence[];
}

/** `schema_migrations` is included here, unlike in a copy: a restore must carry it. */
export async function snapshotFacts(pg: PgConnection): Promise<SnapshotFacts> {
  const tables = [...new Set([...(await targetTables(pg)), "schema_migrations"])].sort();
  const counts = await targetCounts(pg, tables);

  const { rows } = await pg.query(
    "SELECT c.table_name AS t, c.column_name AS c,"
    + " pg_get_serial_sequence(quote_ident(c.table_name), c.column_name) AS s"
    + " FROM information_schema.columns c"
    + " WHERE c.table_schema = 'public' AND c.column_default LIKE 'nextval(%'"
    + " ORDER BY c.table_name, c.column_name",
  );
  const sequences: SnapshotSequence[] = [];
  for (const r of rows as { t: string; c: string; s: string | null }[]) {
    if (!r.s) continue;
    const sequence = r.s.includes(".") ? r.s.split(".").pop()! : r.s;
    const state = await pg.query(`SELECT last_value, is_called FROM ${identifier(sequence)}`);
    const st = state.rows[0] as { last_value: string | number; is_called: boolean };
    const max = await pg.query(`SELECT max(${identifier(r.c)}) AS n FROM ${identifier(r.t)}`);
    const raw = (max.rows[0] as { n: string | number | null }).n;
    sequences.push({
      table: r.t,
      column: r.c,
      sequence,
      nextValue: st.is_called ? Number(st.last_value) + 1 : Number(st.last_value),
      maxLiveId: raw === null || raw === undefined ? undefined : Number(raw),
    });
  }
  return { counts, sequences };
}

/** Every way the restore disagrees with its source, in words. Empty is a pass. */
export function compareSnapshots(source: SnapshotFacts, restore: SnapshotFacts): string[] {
  const problems: string[] = [];
  for (const d of compareCounts(source.counts, restore.counts)) {
    problems.push(
      `${d.table}: ${d.source ?? "absent"} in the source, ${d.target ?? "absent"} in the restore`,
    );
  }
  const restored = new Map(restore.sequences.map((s) => [s.sequence, s]));
  for (const s of source.sequences) {
    const r = restored.get(s.sequence);
    if (!r) {
      problems.push(`${s.sequence}: in the source, absent from the restore`);
    } else if (r.nextValue !== s.nextValue) {
      problems.push(
        `${s.sequence}: would issue ${s.nextValue} in the source and ${r.nextValue} in the restore`,
      );
    }
  }
  /* Ahead of every live id, in the restore alone: it is the database that will
     be written to next. Equal to the maximum is a collision, not a tie. */
  for (const r of restore.sequences) {
    if (r.maxLiveId !== undefined && r.nextValue <= r.maxLiveId) {
      problems.push(
        `${r.sequence}: would issue ${r.nextValue} but ${r.table}.${r.column} already holds ${r.maxLiveId}`,
      );
    }
  }
  return problems;
}
