/**
 * State provision: income the state will pay from a date. khipu-private#63.
 *
 * THIS PORT HAS NO VALUE IN IT, ON PURPOSE. A state entitlement has no pot
 * behind it, so there is no balance to hold; a `StoredStateProvision` carries an
 * `amount` PER `period` and the day it starts, and nothing a net-worth reader
 * could mistake for a worth. It is a store of its own rather than a kind of
 * `./pensions.ts` row because that row's `currentValue` is mapped into the read
 * model `netWorth` sums; keeping this out of that shape is what makes "never a
 * balance" a fact about the data rather than a rule somebody has to remember.
 * Nothing in `db/queries.ts` reads this store.
 *
 * `list()` TAKES NO WINDOW: a handful of entitlements typed in by hand, bounded
 * by the reader and not by imported history (`./oneoffs.ts` argues the same).
 */

export type StatePeriod = "month" | "year";

/** One state entitlement, as the reader recorded it. */
export type StoredStateProvision = {
  id: string;
  userId: string;
  name: string;
  /** Income per `period`, in `currency`. Always positive. */
  amount: number;
  period: string;
  /** `YYYY-MM-DD` the income begins. */
  startsOn: string;
  currency: string;
  note: string | null;
};

/** What a caller supplies to record one. */
export type NewStateProvision = {
  id: string;
  name: string;
  amount: number;
  period: StatePeriod;
  startsOn: string;
  currency: string;
  note?: string | null;
};

export interface StateProvisionStore {
  /** Every entitlement this scope has recorded. */
  list(): Promise<StoredStateProvision[]>;
  /** Record one, replacing whatever this scope holds under the same id. */
  upsert(row: NewStateProvision): Promise<StoredStateProvision>;
  /** This scope's entitlement, or `undefined`; another reader's is indistinguishable from none. */
  find(id: string): Promise<StoredStateProvision | undefined>;
  /** Remove one. Resolves whether or not a row was there. */
  remove(id: string): Promise<void>;
}
