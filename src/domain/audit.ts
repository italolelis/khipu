/* ---------------------------------------------------------------------------
   The audit log, as the domain sees it. ADR-0010 § Audit.

   `record` TAKES THE TIME FROM THE CALLER, as `./jobs.ts` does, so an adapter
   never reads a clock and a test can say when a write happened.

   THERE IS NO UPDATE AND NO DELETE, on purpose: a log a caller can edit is a
   second place for a figure to be wrong. The only way a row leaves is the
   user's own cascade.

   `list` EXISTS FOR THE SCREEN THAT SHOWS A TOKEN WHAT IT DID (and for tests);
   it is newest first and bounded, because the log is kept indefinitely and no
   caller wants all of it.
--------------------------------------------------------------------------- */

/** One row. `actor` is the Actor's kind; `actorId` says which, when many exist. */
export type AuditEntry = {
  id: number;
  actor: string;
  actorId: string | null;
  operation: string;
  /** `<resource>:<id>`, or null when the Operation names no single target. */
  target: string | null;
  /** Unix seconds. */
  recordedAt: number;
};

export type NewAuditEntry = Omit<AuditEntry, "id">;

export interface AuditWrites {
  /** Append one row. Runs inside whatever transaction the store is bound to. */
  record(entry: NewAuditEntry): Promise<void>;
  /** The newest rows first, at most `limit`. */
  list(limit: number): Promise<AuditEntry[]>;
  /** What one token (or other many-of-a-kind actor) did, newest first, at most `limit`. */
  listByActor(actorId: string, limit: number): Promise<AuditEntry[]>;
  /**
   * Every distinct target one Operation has written, unbounded and unordered.
   *
   * UNBOUNDED ON PURPOSE, and the only unbounded read of the log: the question it answers
   * is "has anybody ever touched this row by hand" (ADR-0026 step 1), and a bounded page
   * would answer it for the recent rows only. It returns the targets and nothing else, so
   * what a caller can hold is a list of short strings, however long the log is.
   */
  targetsOf(operation: string): Promise<string[]>;
}
