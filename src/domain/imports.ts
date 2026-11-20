/**
 * The two small tables an import writes besides the rows it is importing:
 * the balance a source reported, and the audit row for the run itself.
 *
 * THEY SHARE A FILE BECAUSE THEY SHARE A CALLER AND NOTHING ELSE. Both are
 * written once per import by `src/lib/sources/importer.ts` and by nothing else
 * in the codebase, and neither is read by anything that would justify a port
 * of its own — a `balances` aggregate with one write and no read would be a
 * declaration nothing verifies, which is the mistake `./global.ts` records
 * having avoided once already.
 *
 * A BALANCE IS OBSERVED ON A DATE, AND THE DATE IS NOT TODAY. `balance_as_of`
 * is the source's own observation date where it has one — an adapter that just
 * asked the bank observed the figure now, one reading a statement observed it
 * at that file's end date. This was unconditionally today's date, which dated a
 * July export as August and put the figure on the wrong month's curve.
 *
 * AN IMPORT'S WARNINGS ARE PART OF THE AUDIT ROW. AGENTS.md records why at
 * length: the Trade Republic adapter named the transaction types it could not
 * classify on the very first import, that sentence went into a toast and
 * nowhere else, and every counter beside it survived — so the import looked
 * fully accounted for and the one line saying the data might be wrong was the
 * one line not kept. It stayed unsaid for two years.
 */

/** One reported balance, on the day the source observed it. */
export type NewBalance = {
  accountId: string;
  /** `YYYY-MM-DD`, the SOURCE's observation date. Never assumed to be today. */
  date: string;
  balance: number;
};

/** The audit row for one import run. */
export type NewImport = {
  /** The adapter id the run came from. */
  source: string;
  accountId?: string | null;
  fileName?: string | null;
  rowsInserted?: number;
  rowsSkipped?: number;
  periodFrom?: string | null;
  periodTo?: string | null;
  note?: string | null;
  /** Graded warnings as JSON — `{ text, grade }[]`. See `sources/warnings.ts`. */
  warnings?: string | null;
  /**
   * When the run happened, unix seconds. Omit it and the schema's own default
   * stamps "now" — which is every production caller, and the reason this is
   * the one field on this type nothing in `src/lib/sources/` ever sets.
   *
   * khipu-private#147 (jobs lane): PRESENT SO A TEST CAN BACKDATE A RUN, the same reason
   * `JobWrites.create` takes `startedAt` rather than stamping its own clock —
   * `src/domain/jobs.ts` argues it. `src/lib/__tests__/imports.test.ts` needs
   * two runs at KNOWN, DIFFERENT instants to assert which one a reader sees as
   * "newest", and a row inserted through the port with no way to say when it
   * ran can only ever prove that ordering by testing it against itself.
   */
  ranAt?: number;
};

/**
 * One import's stored audit row, as a reader gets it back.
 *
 * DECLARED BECAUSE THE WARNINGS ARE READ BACK, which is the whole reason they
 * are stored. A write-only type would make the durability claim untestable.
 */
export type StoredImport = {
  id: number;
  userId: string;
  source: string;
  accountId: string | null;
  fileName: string | null;
  rowsInserted: number;
  rowsSkipped: number;
  periodFrom: string | null;
  periodTo: string | null;
  /** Seconds since the epoch, as an integer. Not milliseconds. */
  ranAt: number;
  note: string | null;
  warnings: string | null;
};

/** Reported balances, per account per day. Async everywhere. */
export interface BalanceWrites {
  /**
   * Record a balance, replacing any already held for the same account and day.
   *
   * REPLACING, NOT IGNORING. A source re-read on the same day has a fresher
   * figure than the one stored, and `DO NOTHING` would freeze the first answer
   * of the day for ever — the same trap AGENTS.md records for the importer and
   * that `./global.ts` § record records for FX.
   */
  record(balance: NewBalance): Promise<void>;
}

/** The import audit trail. Append-only: a run that happened cannot un-happen. */
export interface ImportWrites {
  /** Record that a run happened, and what it said. */
  record(entry: NewImport): Promise<StoredImport>;

  /**
   * This scope's runs, most recent first.
   *
   * NEWEST FIRST AND TIE-BROKEN ON `id`, because `ran_at` is a second and two
   * imports of two files finish within one. NULLs do not arise here — both
   * columns are `NOT NULL` — which matters because AGENTS.md records that NULLs
   * sort first on SQLite and last on Postgres, so an `ORDER BY` over a nullable
   * column returns the same rows in a different sequence on the two adapters.
   */
  list(filter?: { source?: string; limit?: number }): Promise<StoredImport[]>;
}
