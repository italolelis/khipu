/**
 * Wrapped snapshots (#152, ADR-0042): one reader's Wrapped year, frozen when they
 * pressed Wrap.
 *
 * WRITTEN ONCE, NEVER UPDATED, AND THE PORT HAS NO WAY TO SAY OTHERWISE. There is
 * an insert that refuses a year already wrapped and there is no update and no
 * delete, so "a snapshot is never changed" is a property of the interface rather
 * than of every caller's discipline. `insert` answers whether it wrote: a second
 * Wrap of a wrapped year is the conflict the API answers 409, and it is decided by
 * the unique index in ONE statement, so two Wraps racing cannot both land.
 *
 * THE JSON IS PARSED HERE, as `tax.ts`'s filed snapshot is, so the port speaks in
 * objects and the two dialects cannot disagree about a JSON type. It is `unknown`
 * on purpose: the shape belongs to `facts_version`, and only the reader for that
 * version (`src/lib/wrapped/facts.ts`) may say what it is.
 */

export type StoredWrappedSnapshot = {
  year: number;
  /** The Wrapped cutoff in force when it was wrapped, `MM-DD`. */
  cutoff: string;
  /** Unix seconds: when the reader pressed Wrap. */
  generatedAt: number;
  factsVersion: number;
  designVersion: string;
  benchmarks: unknown;
  inputsHash: string;
  facts: unknown;
  syncFailures: unknown;
};

export interface WrappedStore {
  /** The year's snapshot, or null when this reader has not wrapped it. */
  snapshot(year: number): Promise<StoredWrappedSnapshot | null>;
  /** The years this reader has wrapped, oldest first. */
  years(): Promise<number[]>;
  /** Store the year once. False, and nothing written, when the year is already wrapped. */
  insert(row: StoredWrappedSnapshot): Promise<boolean>;
}
