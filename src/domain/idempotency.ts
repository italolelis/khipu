/* ---------------------------------------------------------------------------
   Idempotency keys, as the domain sees them. ADR-0009; the table is
   `idempotency_keys` and the only caller is the Operation wrapper.

   `record` REPORTS WHETHER IT INSERTED instead of throwing on a clash, because a
   clash is the one outcome that means something: another request holding the
   same key committed first (or is about to), and the wrapper turns that into
   "still in flight" and rolls its own write back. A port that threw would make
   every adapter's unique-violation a different exception to recognise.

   TIME COMES FROM THE CALLER, as `./audit.ts` does. Unix seconds. The adapter
   never decides what "expired" means; `deleteCreatedBefore` is handed a cutoff.
--------------------------------------------------------------------------- */

export type StoredIdempotency = {
  operation: string;
  key: string;
  /** SHA-256 of the Operation's canonical input, lowercase hex. */
  fingerprint: string;
  /** The Operation's output, as JSON text. */
  response: string;
  createdAt: number;
};

export interface IdempotencyWrites {
  find(operation: string, key: string): Promise<StoredIdempotency | undefined>;
  /** True when inserted, false when the (operation, key) already existed. */
  record(entry: StoredIdempotency): Promise<boolean>;
  remove(operation: string, key: string): Promise<void>;
  /** Drop every row created at or before `cutoff`. */
  deleteCreatedBefore(cutoff: number): Promise<void>;
}
