import { readWarnings, toCheck, type ImportWarning } from "@/lib/sources/warnings";
import type { Scope } from "@/lib/scope";
import { getAdapter } from "@/lib/sources/registry";

/* ---------------------------------------------------------------------------
   What has been imported, and what each run said about it.

   THE FIGURE IS A COUNT OF STATEMENTS, NOT OF TRANSACTIONS ADDED. Rows added is
   the tempting number and it is the wrong one twice over: Cashflow already
   reports what those rows amount to, so a second total of the same movements on
   another route is one figure the reader has to reconcile against another; and
   it would count a re-import of an overlapping month as nothing, which is
   correct about rows and reads as a failed import. A Statement is the thing this
   route is for — the reader's own artefact, one per file they carried here — so
   it is the thing counted.

   AND ONLY A STATEMENT COUNTS. `imports` holds one row per RUN, and an API sync
   writes one too — same table, no file name. Counting those would put connected
   syncs behind the word Statement, which `GLOSSARY.md § How data gets in` defines
   as a file the reader exported themselves. `file_name IS NOT NULL` is what tells
   the two apart, and the note under the figure is the newest of the same set: a
   count of one thing dated by another is how a portfolio's return ends up
   printed under a net-worth heading.

   THE HISTORY BELOW IS EVERY RUN, file-fed or not, and that asymmetry is
   deliberate. Since warnings became durable this list is the only place the app
   admits that something looked wrong, and hiding a connected source's warnings
   to make the table agree with the headline would delete the one record that
   matters to keep two numbers looking tidy.

   THE COUNT IS COUNTED, NEVER MEASURED OFF THE WINDOW. `runs` is the most recent
   `RECENT_RUNS` and `rows.length` would therefore report a cap as a total — the
   defect `AGENTS.md § A paginated table is paginated by the DATABASE` exists to
   describe, where a tab labelled "all 2000" hid 80% of the history.

   khipu-private#147 (jobs lane): `runs` READS THROUGH `store.imports.list`, THE SAME CRUD
   METHOD THE IMPORTER ALREADY WROTE THROUGH, and the statement count and last
   date read through `store.reports.importSummary` — a genuine aggregate
   (`count`, `max`) rather than a filtered list, which is why it sits on the
   reporting port and not on `ImportWrites`; `src/domain/reporting.ts` § that
   method argues the line. Neither read is a join, so neither needed to move
   further than the port that was already there.
--------------------------------------------------------------------------- */

/**
 * How many runs the history reading receives.
 *
 * A WINDOW BECAUSE RUNS ACCRUE WITH TIME. An Import is one a month by hand, but
 * every automatic sync writes a row as well, so this set is bounded by how long
 * you have banked rather than by anybody's effort — the growth test in
 * `AGENTS.md`. Fifty is years of monthly Imports, and the figure above the table
 * is a `COUNT`, so the window can never be mistaken for the total.
 */
const RECENT_RUNS = 50;

export type ImportRun = {
  id: number;
  ranAt: number;
  source: string;
  /** The source's name, as a reader would say it. Absent for a source no
   *  adapter claims any more, which then shows as its id. */
  sourceLabel?: string;
  fileName: string | null;
  rowsInserted: number | null;
  periodFrom: string | null;
  periodTo: string | null;
  note: string | null;
  warnings: ImportWarning[];
};

export type ImportReading = {
  /** The most recent runs, newest first. A window — see `RECENT_RUNS`. */
  runs: ImportRun[];
  /**
   * Statements imported, ever. `0` on a first run, which is the honest mark: the
   * answer is none, not unknown — see `views/NoData.tsx`.
   */
  statements: number;
  /** Unix seconds of the newest Statement import, or null when there is none. */
  lastStatement: number | null;
  /** Stored warnings graded `check` across the runs above. */
  needChecking: number;
};

export async function importReading(scope: Scope): Promise<ImportReading> {
  const rows = await scope.store.imports.list({ limit: RECENT_RUNS });
  const runs = rows.map((r): ImportRun => ({
    id: r.id, ranAt: r.ranAt, source: r.source, sourceLabel: getAdapter(r.source)?.name,
    fileName: r.fileName,
    rowsInserted: r.rowsInserted, periodFrom: r.periodFrom, periodTo: r.periodTo,
    note: r.note,
    // Through `readWarnings`, which is where a row written by an older shape
    // of the column is dropped rather than taking the route down with it.
    warnings: readWarnings(r.warnings),
  }));

  const totals = await scope.store.reports.importSummary();

  return {
    runs,
    statements: totals.statements,
    lastStatement: totals.lastStatement,
    needChecking: needChecking(runs),
  };
}

/**
 * WHICH KIND OF STATEMENT a run was, read from the name of the file it came
 * from: the name with its extension, digits, brackets and separators removed,
 * so `Account.csv` and `Account (1).csv` are one kind and `Transactions.csv`
 * another, and a bank's dated export (`Umsatzanzeige_<iban>_<date>.csv`) is the
 * same kind every time. A run with no file — an API sync — is the empty kind.
 *
 * DERIVED, NOT STORED, because the `imports` row has no such column and this
 * change adds no migration; it is a heuristic and says so. The failure it
 * leaves is an over-count, never a hidden warning: a reader who gives every
 * export a different name keeps each file's warnings on the tile until a file
 * of the same name replaces it.
 */
export function statementKind(fileName: string | null | undefined): string {
  if (!fileName) return "";
  return fileName
    .replace(/\.[^.]*$/, "")
    .toLowerCase()
    .replace(/[^a-zäöüß]+/g, " ")
    .trim();
}

/**
 * Warnings worth a person's time, counted from the LATEST run of each source
 * AND STATEMENT KIND.
 *
 * IT SUMMED EVERY RUN, and a standing problem is raised again on every sync —
 * so Trading 212's key lacking the account scope was counted once per sync,
 * and the tile read twenty-nine for three issues synced often. An older run's
 * warning has either been repeated by the latest one or has gone away; either
 * way the latest run is what is true now. The history table below still lists
 * every run, for whoever wants to see when something started.
 *
 * THEN IT KEPT ONE RUN PER SOURCE, which was too coarse the other way: Degiro
 * takes two Statements (Account and Transactions) through one source, so
 * uploading the second hid the first's warnings — the one place the app says an
 * imported figure may be wrong, silenced by an unrelated file arriving later.
 */
export function needChecking(
  runs: ReadonlyArray<Pick<ImportRun, "source" | "ranAt" | "warnings"> & Partial<Pick<ImportRun, "fileName">>>,
): number {
  const latest = new Map<string, Pick<ImportRun, "ranAt" | "warnings">>();
  for (const r of runs) {
    const key = `${r.source}|${statementKind(r.fileName)}`;
    const seen = latest.get(key);
    if (!seen || r.ranAt > seen.ranAt) latest.set(key, r);
  }
  return [...latest.values()].reduce((n, r) => n + toCheck(r.warnings).length, 0);
}
