/**
 * The job-progress table: work that outlives the request that started it.
 *
 * `src/lib/jobs.ts` carries the full argument for why this table exists at
 * all — a sync used to be an `await` inside a request, and closing the tab
 * lost the only record of whether it had finished. This file is the narrower
 * question: what the port needs to say to storage, once that argument is
 * settled.
 *
 * A REPOSITORY RATHER THAN THE REPORTING PORT, though every method here is a
 * "read" in the ordinary sense. `src/domain/store.ts` draws the line at joins
 * and cross-table derivation — "the six-table joins in rollup.ts belong to
 * nothing narrower than reporting" — and this table joins nothing. Every
 * method is a filtered, ordered, sometimes-limited read or write on the one
 * `jobs` table, which is exactly the shape `ImportWrites.list` and
 * `HoldingStore.list` already are. Routing it through `.sql` files instead
 * would buy nothing: there is no `bigint`, no `HAVING`, no derived column to
 * misname.
 *
 * `sweepStale` AND `start`'S SINGLE-FLIGHT CHECK ARE NOT ON THIS PORT, AND
 * THAT IS A DECISION RATHER THAN AN OMISSION. Both are business rules — "how
 * long with no heartbeat counts as dead", "a running job of this kind and
 * target refuses a second" — and the port's job is to make the query
 * possible, not to decide when to run it. `findRunning` and the plain CRUD
 * below are the primitives; `src/lib/jobs.ts` composes them inside
 * `scope.store.transaction` for the same reason `src/lib/categories.ts`'s
 * merge composes several aggregate calls there rather than declaring a
 * `mergeCategories` port method — the transaction boundary is the caller's to
 * draw, because only the caller knows which calls must land together.
 *
 * TIMESTAMPS ARE PASSED IN, NEVER COMPUTED HERE. `src/lib/sources/
 * credentials.ts` sets this precedent already — `markSynced` computes
 * `Math.floor(Date.now() / 1000)` at the call site and hands the port a
 * plain number. An adapter calling `Date.now()` itself would make "when did
 * this happen" depend on which adapter answered, which is exactly the kind
 * of divergence `store-parity.test.ts` exists to catch and a wall clock
 * cannot be pinned in a test.
 */

export type JobStatus = "running" | "done" | "failed" | "interrupted";

/** One row of the job table, as a reader gets it back. */
export type StoredJob = {
  id: number;
  kind: string;
  target: string | null;
  status: JobStatus;
  phase: string | null;
  done: number;
  total: number | null;
  message: string | null;
  /** Unix seconds. Not milliseconds — see `src/lib/jobs.ts` § nowSec. */
  startedAt: number;
  finishedAt: number | null;
  /** What the job produced, as JSON text; NULL until it finishes, and again once it expires. */
  result: string | null;
  /** Unix seconds after which `result` is cleared; NULL exactly when `result` is. */
  resultExpiresAt: number | null;
};

/** A finished job's result as storage keeps it: JSON text and the second it stops being kept. */
export type JobResult = { payload: string; expiresAt: number };

/** What claiming a job needs. Always lands with `status: "running"`. */
export type NewJob = {
  kind: string;
  target: string | null;
  phase: string;
};

/** What a heartbeat may update, besides the heartbeat itself. */
export type JobBeat = {
  phase?: string;
  done?: number;
  total?: number;
};

/** The write side for jobs. Async everywhere; see `./accounts.ts`. */
export interface JobWrites {
  /**
   * Mark every long-silent RUNNING job of this scope `interrupted`.
   *
   * TAKES THE CUTOFF RATHER THAN A DURATION, so that "how long counts as
   * dead" — `STALE_AFTER_SECONDS` in `src/lib/jobs.ts` — stays a decision
   * the caller can see and this method cannot drift from by computing its
   * own clock. Returns how many rows changed, which is the caller's own
   * signal for whether anything needed sweeping.
   */
  sweepStale(cutoff: number, message: string): Promise<number>;

  /**
   * The running job of this kind and target, if one exists.
   *
   * THE SINGLE-FLIGHT CHECK'S OWN READ, called inside a transaction alongside
   * `create` below so the check and the insert cannot straddle two clicks.
   * `target === null` asks a different question from `target === "bunq"` —
   * a price refresh has no target and a source sync always does — so this
   * takes the value as given rather than coalescing it to an empty string.
   */
  findRunning(kind: string, target: string | null): Promise<StoredJob | undefined>;

  /** Claim a job. Always inserted as `running`, with the current heartbeat. */
  create(job: NewJob, startedAt: number): Promise<StoredJob>;

  /** Jobs currently running, most recently started first. */
  listActive(): Promise<StoredJob[]>;

  /** The most recent jobs, running or not, most recently started first. */
  listRecent(limit: number): Promise<StoredJob[]>;

  /**
   * Report progress and prove the job is still alive.
   *
   * `undefined` FIELDS OF `patch` ARE LEFT ALONE, `beatAt` ALWAYS MOVES. A
   * heartbeat during a long fetch usually names only `phase` — see
   * `src/app/internal/prices/refresh/route.ts` — and must not blank `done` or
   * `total` a moment ago set by the same run.
   */
  beat(id: number, patch: JobBeat, beatAt: number): Promise<void>;

  /** Mark a job done or failed, and clear its in-progress phase. */
  finish(
    id: number, status: "done" | "failed", message: string, at: number, result?: JobResult,
  ): Promise<void>;

  /** One job of this scope, by id; undefined for an id that is not here or not this user's. */
  find(id: number): Promise<StoredJob | undefined>;

  /**
   * Clear every result whose `expiresAt` is at or before `now`, and its expiry
   * with it. TAKES THE CLOCK AS A PARAMETER like every method here. Returns how
   * many rows it cleared.
   */
  expireResults(now: number): Promise<number>;

  /**
   * Clear finished rows: every one of them, or a named subset.
   *
   * NAMED IDS ARE NOT FILTERED BY STATUS, matching what this replaces exactly
   * — a caller naming ids is expected to have already decided which rows are
   * safe to drop. The unfiltered form (`forget()`) is the one path that must
   * never touch a running job, and it is the one Settings actually calls.
   */
  forget(ids?: number[]): Promise<void>;
}
