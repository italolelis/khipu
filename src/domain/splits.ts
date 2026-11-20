/**
 * Where a transaction's money actually went, when it went to more than one place.
 *
 * THE PORT CARRIES THE WRITE AND NOT THE RULE. `src/db/allocations.ts` owns
 * everything that decides whether a set of splits is admissible — at least two
 * parts, none of them zero, all in the same direction as the parent, and summing
 * to the parent to the cent. Those are domain rules and they are identical on
 * both adapters, so putting them in the adapter would be writing them twice and
 * letting them disagree. What is dialect-specific is the write itself, and this
 * is the shape of it.
 *
 * `replace` IS ONE METHOD AND NOT THREE, AND THAT IS THE DECISION IN THIS FILE.
 * The write is three statements — delete the old parts, insert the new ones, and
 * null the parent's own category because the allocations now carry it — and they
 * have to be one transaction. Exposing them separately would let a caller land
 * the delete and lose the insert, which leaves a transaction with NO allocations
 * and its own category already cleared: it drops out of every category total
 * silently, by exactly the amount somebody cared enough about to split.
 *
 * PASSING AN EMPTY LIST IS THE UNDO. The parts are removed and the transaction
 * goes back to being its own single allocation, exactly as the view describes
 * it. It deliberately does NOT restore the parent's category, because nothing
 * recorded what it was — the caller is expected to set one if it wants one, and
 * inventing a plausible answer here is how a figure moves without being asked.
 *
 * Row shape declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why.
 */

/** One part of a split transaction. */
export type TransactionSplit = {
  id: number;
  userId: string;
  transactionId: number;
  /** Null for a part the reader has not filed yet. */
  categoryId: string | null;
  /** Signed, and always the same direction as the parent. */
  amount: number;
  note: string | null;
};

/** What a caller supplies for one part. */
export type NewSplit = {
  categoryId: string | null;
  amount: number;
  note?: string | null;
};

export interface SplitWrites {
  /**
   * Replace a transaction's parts, or clear them. One transaction, three writes.
   *
   * The parent must belong to this scope. It is checked in the same statement
   * that finds it, so a split against somebody else's transaction is
   * indistinguishable from one against a transaction that does not exist —
   * rejected rather than resolving, for `src/lib/scope.ts`'s reason.
   */
  replace(transactionId: number, splits: NewSplit[]): Promise<void>;

  /** A transaction's parts, oldest first. Empty when it is not split. */
  list(transactionId: number): Promise<TransactionSplit[]>;

  /* --- khipu-private#145 -------------------------------------------------------------- */

  /**
   * Move every part filed under any of these categories to another.
   *
   * THE HALF OF A MERGE THAT WAS MISSED, AND IT COST A FIGURE. A category used
   * only as one half of a split has history — `Reporting.categoryRows()` counts
   * through the allocations view, so the preview has always counted it — and the
   * first merge updated `transactions` and `rules` and left this table to its
   * own `ON DELETE SET NULL`. The preview said "3 transactions move to Fees",
   * one of them was half of a notary invoice, and that half came out
   * uncategorised instead. Nothing errored; the destination was simply short by
   * the amount somebody had cared enough about to split.
   *
   * SO IT IS ON THIS PORT AND NOT FOLDED INTO
   * `TransactionWrites.recategorise`. They are two tables, and a method that
   * wrote both would be a method whose name named one of them.
   */
  recategorise(fromIds: string[], intoId: string | null): Promise<void>;

  /**
   * One part, by its OWN id, or `undefined`. Added by khipu-private#144.
   *
   * NOT ANSWERABLE FROM `list`, WHICH IS WHY IT EXISTS. `property_costs.split_id`
   * arrives from the client through a server action, and validating it means
   * asking "is this allocation the reader's" with nothing but the allocation's
   * id — a caller is allowed to name a split without naming its parent. Looking
   * it up in the parent's list instead would make the check depend on the client
   * having supplied a matching `transactionId`, which is the one thing it is
   * there to stop trusting. `src/lib/property/index.ts` § checkLinks is the
   * caller, and its comment records that these two fields were a cross-tenant
   * handle until something checked them.
   */
  find(id: number): Promise<TransactionSplit | undefined>;
}
