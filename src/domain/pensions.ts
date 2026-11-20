/**
 * Reported pensions: a figure the provider publishes and nothing else. khipu-private#147.
 *
 * `upsert` WAS THE ONE WRITE, ADDED IN khipu-private#149, for `scripts/seed.ts`. khipu-private#60 gives the
 * reader a way to record, edit and remove one in the Retirement reading, so
 * `find` and `remove` join it: the Service reads the stored row, merges the
 * change and upserts it, which keeps a partial edit from clearing the fields a
 * form never sends (the projection columns, the note).
 *
 * A "REPORTED PENSION" IN `GLOSSARY.md`'S OWN WORDS: "an insurance wrapper, or
 * a scheme that sends a statement once a year… nothing can refresh it." This
 * table is that figure, one row per plan. A `Funded pension` — retirement
 * money held as Holdings — is priced like any other position and does not
 * live here; counting one twice, once here and once as a Holding, is exactly
 * the double count `GLOSSARY.md` names the distinction to prevent.
 *
 * `list()` TAKES NO WINDOW, for the same reason `./oneoffs.ts` gives: a
 * pension is bounded by how many plans a reader has typed in by hand, not by
 * imported history.
 */

/** One reported pension, as the provider's last statement said it. */
export type StoredPension = {
  id: string;
  userId: string;
  name: string;
  /** e.g. `private`, `state`, in the reader's own words — never validated. */
  kind: string | null;
  currentValue: number;
  monthlyContribution: number | null;
  projectedValue: number | null;
  /** `YYYY-MM-DD`, or null. */
  retirementDate: string | null;
  /** `YYYY-MM-DD` the provider gave `currentValue` for, or null when none was given. */
  valueDate: string | null;
  note: string | null;
};

/** What a caller supplies to record one, keyed on its OWN id. See `upsert`. */
export type NewPension = {
  id: string;
  name: string;
  kind?: string | null;
  currentValue: number;
  monthlyContribution?: number | null;
  projectedValue?: number | null;
  /** `YYYY-MM-DD`, or null. */
  retirementDate?: string | null;
  valueDate?: string | null;
  note?: string | null;
};

/** Pensions, read and written for the scope the port was built for. */
export interface PensionStore {
  /** Every pension this scope has recorded. */
  list(): Promise<StoredPension[]>;

  /**
   * Record a pension, replacing whatever this scope already holds under the
   * same id. khipu-private#149.
   *
   * KEYED ON THE CALLER'S OWN `id`, UNLIKE EVERY OTHER `create` ON THIS PORT.
   * Every other repository mints a surrogate id and hands it back; this table's
   * id is a legacy export's own value, because `scripts/seed.ts` — the only
   * caller — must be safe to run twice over the same file and there is nothing
   * else to match a stored plan against. Minting a fresh id every run would
   * duplicate every plan on a second seed rather than replace it.
   *
   * EVERY SUPPLIED FIELD IS OVERWRITTEN ON CONFLICT, unlike `periods.upsert`:
   * there is no column here the one caller does not fully restate every run —
   * the export names a plan's whole row, not a patch over one already on file.
   */
  upsert(pension: NewPension): Promise<StoredPension>;

  /**
   * This scope's pension, or `undefined`. Another reader's is indistinguishable
   * from one that does not exist — `./transactions.ts` § find argues why.
   */
  find(id: string): Promise<StoredPension | undefined>;

  /** Remove a pension. Resolves whether or not a row was there. */
  remove(id: string): Promise<void>;
}
