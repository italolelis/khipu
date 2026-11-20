/**
 * A month somebody typed off a paper statement, and the lines in it.
 *
 * ONE AGGREGATE, TWO TABLES, AND THAT IS WHY `create` TAKES THE LINES. A period
 * with no lines is skipped by the rollup entirely, so a caller that wrote the
 * header and then failed to write the lines has produced a row that is not
 * merely incomplete but invisible. Handing both to one method lets the adapter
 * put them in one transaction, which is the only place that guarantee can live.
 *
 * `period_lines` HAS NO CATEGORY ID COLUMN AND IS NOT GETTING ONE. khipu-private#71's last
 * acceptance criterion was "no migration to the rollup or to reconstructed
 * months", and the reason is in the rows themselves: somebody sat with a PDF
 * and typed "Coffee" months before the category called Coffee existed. There is
 * no id to store. The name is the only join available, which is why
 * `Reporting.categoryNodes()` exists and why `findByName` is in the rollup
 * rather than in SQL.
 *
 * WHICH IS ALSO WHY THE READS ARE HERE AND NOT ON THE REPORTING PORT. The
 * rollup wants every period and every line, whole, so it can decide per month
 * whether a hand-entered aggregate is still the better record than the imported
 * transactions beside it — `coversSources` shadowing, the subtlest correctness
 * rule in that file. Filtering it down in SQL would fork that logic into two
 * dialects, so the rows come back as rows and the rule stays in one place.
 *
 * Row shapes declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why.
 */

/** A month, as stored. The rollup merges it with whatever was imported. */
export type StoredPeriod = {
  id: string;
  userId: string;
  /** `YYYY-MM`. What the rollup matches a month on — never `id`, which is a UUID. */
  key: string;
  label: string;
  shortLabel: string | null;
  startDate: string | null;
  endDate: string | null;
  /** `full` or `partial`. Anything else reads as `full`, which the rollup narrows. */
  coverage: string;
  coverageNote: string | null;
  note: string | null;
  /** In the reader's own currency, as typed. Not converted, because it was never a transaction. */
  netIncome: number;
  source: string;
  /**
   * A synthesised period — an average, say — rather than a month.
   *
   * Listed first by the rollup and excluded from the month list, because it is
   * not a month and a picker offering it as one is offering nonsense.
   */
  isDerived: boolean;
  /**
   * Comma-separated institutions this aggregate already accounts for.
   *
   * THE WHOLE DOUBLE-COUNTING DEFENCE IS THIS COLUMN. The reconstructed months
   * were built from several statements at once as one set of totals, and an
   * aggregate cannot be partially unpicked — so a source listed here has its
   * transactions treated as drill-down detail rather than as extra spend. Once
   * every listed source is imported the aggregate is superseded and dropped,
   * which is what makes the arrangement self-healing.
   */
  coversSources: string | null;
};

/** One line of a reconstructed month. */
export type StoredPeriodLine = {
  id: number;
  userId: string;
  periodId: string;
  /** Free text, as typed. There is no id, and that is argued above. */
  category: string;
  /** THE BUCKET THAT WAS TYPED, which the rollup must not correct. */
  bucket: string;
  amount: number;
  note: string | null;
};

/** What a caller supplies to record a month. */
export type NewPeriod = {
  key: string;
  label: string;
  netIncome: number;
  shortLabel?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  coverage?: string;
  coverageNote?: string | null;
  note?: string | null;
  source?: string;
  isDerived?: boolean;
  coversSources?: string | null;
};

/** What a caller supplies for one of its lines. */
export type NewPeriodLine = {
  category: string;
  bucket: string;
  amount: number;
  note?: string | null;
};

/** The period aggregate: its header, its lines, and the reads the rollup needs. */
export interface PeriodWrites {
  /**
   * Record a month and its lines together, in one transaction.
   *
   * Returns the stored header, so a caller can name the id it was given. An
   * empty `lines` array is allowed and is what a caller that has only the
   * month's net income has; the rollup will skip it until a line exists.
   */
  create(period: NewPeriod, lines?: NewPeriodLine[]): Promise<StoredPeriod>;

  /**
   * Record a month and its lines, replacing whatever this scope already has
   * under the same key rather than creating a second one. khipu-private#149.
   *
   * KEYED ON `(user_id, key)` FOR THE HEADER AND `(period_id, category)` PER
   * LINE, because those are the natural keys `scripts/seed.ts` — its only
   * caller — already matched on before this existed, over a raw connection.
   * That script reads a legacy JSON export and must be safe to run twice over
   * the same file: `create` alone cannot promise that, because
   * `periods_user_key` is a real unique index and a second `create()` for a
   * month already on file throws rather than updating it.
   *
   * `key` AND `category` ARE NEVER IN THE UPDATED SET, on either the header or
   * a line, because they ARE the identity a re-run matches on — rewriting them
   * on conflict would be indistinguishable from silently creating a second
   * month under the first one's row. Nor are `source` or `coversSources`: the
   * latter is AGENTS.md's own anti-double-count key, set by the app rather than
   * by a legacy import, and restating it on every re-seed risks blanking a
   * value the rollup now depends on. Only label, short label, coverage and its
   * note, a free note, the month's income and `isDerived` move on the header;
   * bucket and amount move on a line.
   *
   * A LINE'S `note` IS WRITTEN ON INSERT AND NEVER ON UPDATE, matching what
   * `scripts/seed.ts` did by hand before this method existed — the file being
   * re-seeded carries no per-line note, so restating it on every conflict would
   * blank a note added by hand between two runs.
   *
   * RETURNS THE STORED HEADER, exactly as `create` does. Nothing in
   * `scripts/seed.ts` needs to know whether a given month was inserted or
   * updated — it counts periods seeded, not periods created — so this does not
   * return an `Upserted`: AGENTS.md's own trap about an upsert reporting
   * `changes > 0` either way is a reason not to invent a count nobody reads,
   * not a reason to paper over it with the wrong one.
   */
  upsert(period: NewPeriod, lines?: NewPeriodLine[]): Promise<StoredPeriod>;

  /** Every period this scope owns, derived ones included. */
  list(): Promise<StoredPeriod[]>;

  /**
   * Every period line this scope owns, across every period.
   *
   * ALL OF THEM IN ONE READ, because the rollup already holds all the periods
   * and folds the lines onto them in memory — one query rather than one per
   * month, which on a real database is fifty-seven of them.
   */
  lines(): Promise<StoredPeriodLine[]>;
}
