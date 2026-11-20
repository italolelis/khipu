/**
 * Recurring commitments, as the domain sees them: one table, and the writes on
 * it. khipu-private#147.
 *
 * A REPOSITORY WITH A `list()`, LIKE `./rules.ts` AND UNLIKE `./budgets.ts`.
 * The line between the two is growth, the same test `./property.ts` states for
 * its own whole-table reads: `subscriptions` is bounded by how many recurring
 * things a person actually has — a hundred-odd rows at the outside — and never
 * grows with the transaction history the way a report over it would. So the row
 * itself is a repository method, exactly as `RuleWrites.list()` is; what reads
 * the TRANSACTION HISTORY on this feature's behalf — which charges are eligible
 * for detection, which are already attached, which sit unclaimed for the manual
 * picker — is unbounded by the same test property's reporting split states, and
 * lives on `Reporting` instead. `./reporting.ts` § SubscriptionCharge carries
 * that half.
 *
 * THE ATTACH WRITES ARE NOT HERE, AND THAT IS THE ONE THING WORTH DEFENDING.
 * `subscription_id` and `subscription_locked` are columns of `transactions`,
 * not of this table — attaching a charge changes what a TRANSACTION points at,
 * the same way `TransactionWrites.reclassify` changes what a transaction counts
 * as. Declaring an `attach` method here would mean two repositories writing the
 * same table through two different ports, which is exactly the shape
 * `./rules.ts` and `./transactions.ts` refuse between them for the category
 * merge: `RuleWrites.recategorise` repoints rules, `TransactionWrites
 * .recategorise` repoints transactions, and `Store.transaction()` is what
 * makes the two one unit. `TransactionWrites` gains the same three methods for
 * the same reason here — see that file.
 *
 * Row shape declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why this layer describes the domain rather than Drizzle.
 */

/** One recurring commitment, as stored. `src/lib/subscriptions/index.ts` is
 * what turns it into something a screen can read: the charges attached to it
 * win over `amount` and `anchorOn` where they exist, so the row alone is only
 * ever the fallback the reader typed. */
export type StoredSubscription = {
  id: number;
  userId: string;
  name: string;
  /** `merchantKey|currency` from the detector, or null for one added by hand. */
  matchKey: string | null;
  /** subscription | bill | insurance | membership | other */
  kind: string;
  /** trial | active | ended | ignored */
  status: string;
  categoryId: string | null;
  accountId: string | null;
  /** Positive, or null when only the attached charges know the price. */
  amount: number | null;
  currency: string;
  /** weekly | fortnightly | monthly | quarterly | half-yearly | yearly */
  cycle: string;
  anchorOn: string | null;
  startedOn: string | null;
  endedOn: string | null;
  noticeDays: number;
  minTermMonths: number | null;
  cancelAtTermOnly: boolean;
  /** monthly | term | none — what happens once the minimum term runs out. */
  rollover: string;
  trialEndsOn: string | null;
  trialAmount: number | null;
  annualPrice: number | null;
  cancelUrl: string | null;
  reference: string | null;
  providerContact: string | null;
  /** Host for the logo, e.g. "example.com". Never guessed from the name. */
  domain: string | null;
  /** you | assistant — who supplied the contract terms. */
  termsSource: string;
  termsNote: string | null;
  note: string | null;
  /** Seconds since the epoch, as an integer. Not milliseconds. */
  createdAt: number;
  updatedAt: number;
};

/** What a caller supplies to record one. */
export type NewSubscription = {
  name: string;
  matchKey?: string | null;
  kind?: string;
  status?: string;
  categoryId?: string | null;
  accountId?: string | null;
  amount?: number | null;
  currency?: string;
  cycle?: string;
  anchorOn?: string | null;
  startedOn?: string | null;
  endedOn?: string | null;
  noticeDays?: number;
  minTermMonths?: number | null;
  cancelAtTermOnly?: boolean;
  rollover?: string;
  trialEndsOn?: string | null;
  trialAmount?: number | null;
  annualPrice?: number | null;
  cancelUrl?: string | null;
  reference?: string | null;
  providerContact?: string | null;
  domain?: string | null;
  note?: string | null;
  termsSource?: string;
  termsNote?: string | null;
};

export type SubscriptionPatch = Partial<NewSubscription>;

/** The write side for subscriptions. Async everywhere; see `./accounts.ts`. */
export interface SubscriptionWrites {
  /**
   * Every subscription this scope owns, insertion order.
   *
   * NOT SORTED BY ANYTHING THE READER WOULD NOTICE, because
   * `src/lib/subscriptions/index.ts` sorts the finished rows by annual cost —
   * a figure this table does not hold, since the charges may outrank it. A
   * sort here would be a guarantee nothing reads and the next caller would be
   * the one to lean on it by mistake.
   */
  list(): Promise<StoredSubscription[]>;

  create(input: NewSubscription): Promise<StoredSubscription>;

  /**
   * The subscription already matching this key, or `undefined`.
   *
   * THE UNIQUE INDEX IS THE GUARANTEE. `subscriptions_user_match` is unique on
   * `(user_id, match_key)`, so confirming the same proposal twice has to
   * UPDATE the row it already made rather than grow a duplicate —
   * `acceptProposal` in `src/lib/subscriptions/index.ts` reads this before
   * deciding which. The same shape as `EmployerWrites.findByName`, one file
   * along.
   */
  findByMatchKey(matchKey: string): Promise<StoredSubscription | undefined>;

  /**
   * Change one this scope owns, and return it as stored.
   *
   * Rejects on an absent or foreign row, for the reason `requireOwned` in
   * `src/lib/scope.ts` gives: a silent no-op on somebody else's row looks
   * exactly like an edit that did not stick.
   */
  update(id: number, changes: SubscriptionPatch): Promise<StoredSubscription>;

  /**
   * Remove the row. The charges are not this method's business.
   *
   * `subscription_id` IS `SET NULL` ON DELETE, so a plain delete would already
   * release every charge the foreign key allows to survive — but the LOCK does
   * not travel with the id, and a cascade cannot clear it. A row a reader
   * locked by hand would stay locked against a subscription that no longer
   * exists, which is invisible until the next reattach silently refuses to
   * touch it. `src/lib/subscriptions/index.ts` § deleteSubscription calls
   * `TransactionWrites.releaseSubscription` first, inside `Store.transaction()`,
   * for exactly that reason — this method only ever removes a row already
   * released.
   */
  remove(id: number): Promise<void>;
}
