/**
 * Work expenses (#58, spec #55, ADR-0037): the Transactions a reader confirmed they
 * spent for their job, and the model's proposals about the rest.
 *
 * ONE ROW PER TRANSACTION, WHATEVER ITS STATE. "A Transaction is at most one Work
 * expense" is a uniqueness rule on `(user, transaction)`, and the row that
 * carries a REJECTED proposal is the same row a later confirmation takes over, so
 * "never offered again" and "at most one" are one fact rather than two that could
 * disagree. A proposal and a confirmation differ in `state`, nothing else.
 *
 * ONLY `confirmed` IS A WORK EXPENSE (GLOSSARY). A `proposed` row counts for
 * nothing: no marker, no listing as a Work expense, no refusal of a Property's
 * claim. A `rejected` row is a memory that a model's proposal was declined, kept
 * so a later run does not offer the same purchase again.
 *
 * A `screened` ROW IS THE MEMORY THAT A TRANSACTION WAS SENT AND A MODEL NAMED NOTHING (#62).
 * "Only Transactions never sent before are sent" needs a record of the ones that came back
 * empty, which are most of them, and a row of its own state is that record: the same
 * uniqueness rule makes "sent at most once" and "at most one Work expense" one fact, and
 * no new table is needed. It carries no kind, no line and no reasoning, counts for nothing
 * and is listed nowhere; the reader's own mark takes the row over like any other.
 *
 * WHAT IS STORED IS THE READER'S WORD AND THE MODEL'S REASONING, NEVER A FIGURE.
 * The deduction is arithmetic over the Transaction and recomputed on every read
 * (AGENTS.md: arithmetic is never done by a model, and a stored result that no
 * event refreshes drifts from its own transactions). `workShare` is a fraction in
 * (0, 1] with no default: a laptop also used privately is declared at the share
 * the reader states, and Khipu never assumes everything was for work.
 *
 * `itemKind` IS A STRING KEY HERE and the German pack's closed list gives it its
 * values later; this layer neither knows nor checks the list, so a country that
 * declares a different one needs no change to the table.
 *
 * Every list here is paged by the database: a row exists per Transaction the
 * reader marks, so it grows with the history, not with effort (AGENTS.md § A
 * paginated table is paginated by the DATABASE).
 */

export type WorkExpenseState = "proposed" | "confirmed" | "rejected" | "screened";

/** Who authored the PROPOSAL. A reader's own mark has no model behind it. */
export type WorkExpenseAuthor = "READER" | "MODEL";

export type StoredWorkExpense = {
  transactionId: number;
  /**
   * The Tax year of the Transaction's date, DERIVED on every read from the joined Transaction and never from the
   * `year` column, which is a copy taken at write time that a re-import changing the date would leave stale.
   */
  year: number;
  state: WorkExpenseState;
  /** A key the pack declares. Null only on a proposal or rejection that named none. */
  itemKind: string | null;
  /** The Form line a proposal named; null for a reader's own mark. */
  formLine: string | null;
  /** A fraction in (0, 1], null until the reader confirms; never defaulted. */
  workShare: number | null;
  /** Whole years; null means the pack's table decides. The reader's override, never a model's. */
  usefulLifeYears: number | null;
  author: WorkExpenseAuthor;
  /** The model's one-sentence reason, shown beside its proposal. Null for a reader's own mark. */
  basis: string | null;
  /** The proposal run that produced it, so a run's output can be told apart. Null for a reader's mark. */
  runId: string | null;
  /** ISO timestamp of the last change of state. */
  setAt: string;
};

/** A stored row with the Transaction facts the list shows, joined so a page is one read. */
export type WorkExpenseRow = StoredWorkExpense & {
  date: string;
  description: string;
  counterparty: string | null;
  /** Signed, as the Transaction holds it: a purchase is negative. */
  amount: number;
  currency: string;
};

export interface WorkExpenseStore {
  /** The row for one Transaction in any state, or null. */
  find(transactionId: number): Promise<StoredWorkExpense | null>;
  /** Write one whole, replacing this scope's row for the Transaction (the Transaction is the key). */
  save(row: StoredWorkExpense): Promise<void>;
  /**
   * Write the row only if the Transaction has none, in ONE statement (`ON CONFLICT DO NOTHING`), and say whether it
   * did. For the proposal job, which must never replace a row the reader wrote while the model was reading: a
   * `find` then `save` is two statements outside a transaction, and on Postgres the reader's confirm can land
   * between them and be overwritten by the job's `screened`.
   */
  insertIfAbsent(row: StoredWorkExpense): Promise<boolean>;
  /** Delete this scope's row for the Transaction. Nothing to delete is not an error. */
  remove(transactionId: number): Promise<void>;
  /**
   * One page of a Tax year's rows in one state, newest purchase first (date, then Transaction
   * id, both descending), with the count of the WHOLE set (never the page). `after` is the
   * keyset form for a caller that walks by cursor: the rows strictly after that position,
   * `offset` ignored.
   */
  page(
    year: number, state: WorkExpenseState,
    window: { limit: number; offset: number; after?: { date: string; transactionId: number } | null },
  ): Promise<{ rows: WorkExpenseRow[]; total: number }>;
  /**
   * EVERY confirmed Work expense whose Transaction is dated on or before `to`, oldest first. For the
   * Tax pack, which needs the whole set: an item bought in 2023 and spread over five years has a slice
   * in 2025, so a year's rules cannot read only that year's rows. Not paged on purpose: a row exists
   * only because the reader confirmed one, so it grows with their effort and not with the history.
   */
  confirmedThrough(to: string): Promise<WorkExpenseRow[]>;
  /** The Tax year of each CONFIRMED Work expense among these Transactions: the marker the list draws. */
  confirmedAmong(transactionIds: number[]): Promise<Array<{ transactionId: number; year: number }>>;
}
