/**
 * Transactions, as the domain sees them.
 *
 * THIS IS THE AGGREGATE THAT DECIDES WHETHER THE PORT IS THE RIGHT SHAPE, so
 * it is the one khipu-private#142 implements rather than a simpler one. Two reasons.
 *
 * ONE, THE GRAIN. AGENTS.md: "Transactions are the grain. Aggregates are
 * derived on read, never stored." So every figure the app shows is a report
 * over this table, and the reporting port in `./reporting.ts` exists because
 * those reports are not repository methods — `spendByCategoryByMonthWithSplits`
 * is an abstraction announcing that it is the wrong shape.
 *
 * TWO, THE UPSERT. `upsert` below is where one of the two recorded dialect
 * divergences actually lands. AGENTS.md § Traps → Persistence: "Upserts report
 * `changes > 0` whether they inserted or updated. Snapshot the existing keys
 * first if you want to count new rows honestly." Postgres does not agree, and
 * the honest answer there is a different one — so the port promises the ANSWER
 * (`inserted`) and lets each adapter reach it its own way, which is the thing
 * a port is for. `src/storage/sqlite/index.ts` and
 * `src/storage/postgres/index.ts` each carry the argument for their half.
 *
 * Row shape declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why.
 */

/** One movement of money. Append-only: this table is never rewritten in place. */
/**
 * What kind of share movement a row is, when its source said. `transfer` is a
 * delivery or corporate action (shares change place, nothing is paid for them);
 * `trade` is a buy or a sell. Absent means "not said", never "not a transfer".
 */
export type ShareMovement = "trade" | "transfer";

/**
 * WHY a row is flagged internal, so the writers that refresh the flag can tell their
 * own marks from each other's (ADR-0008: a flag with no author is a second source of
 * truth no event can safely refresh).
 *
 *   adapter   the source's own structure said so (a known IBAN, an Amex settlement)
 *   rule      an approved Rule marks it internal
 *   netting   `netTransfers` paired it with a leg in another account
 *   own_name  its counterparty is the owner's own name and no peer exists (a declared
 *             gap: money moved to an account Khipu does not hold)
 *
 * `netting` and `own_name` are rebuilt from scratch on every `netTransfers` run
 * (ADR-0029); the other three are never cleared by it.
 *   manual    a person set it. Nothing automatic may overwrite it, and the importer's
 *             conflict clause enforces that in both storage adapters.
 *
 * NULL for a row that is not internal, and for every row written before the column.
 * ONE EXCEPTION: a bank outflow into a broker is saving, so a pair makes it countable
 * while it keeps the `adapter`/`rule` reason it was flagged under — the evidence the
 * pair stands on, which the next rebuild needs (`authoredFlags` in `lib/transfers.ts`).
 */
export type InternalReason = "adapter" | "netting" | "rule" | "own_name" | "manual";

/**
 * The Route that delivered a row: the Source's own API, a Statement the reader
 * uploaded, or an Aggregator (GLOSSARY § Route, ADR-0015). Wider than a
 * Connection's `Route` (`./connections.ts`) because a Statement is a Route with no
 * Connection row.
 */
export const ROW_ROUTES = ["api", "aggregator", "statement"] as const;
export type RowRoute = (typeof ROW_ROUTES)[number];

export type Transaction = {
  id: number;
  userId: string;
  accountId: string;
  /** `YYYY-MM-DD`. A date, and deliberately not a timestamp. */
  date: string;
  /** Signed: negative is money leaving. Sell quantities arrive already signed. */
  amount: number;
  currency: string;
  description: string;
  counterparty: string | null;
  /**
   * The source's own id for this movement. Half of the idempotency key.
   *
   * AGENTS.md: "Import is idempotent on `(account_id, external_id)`. Never
   * synthesise an id from a row index — a different export range shifts every
   * index."
   */
  externalId: string;
  categoryId: string | null;
  isInternal: boolean;
  /** Who flagged it internal; null when it is not. `InternalReason`. */
  internalReason: InternalReason | null;
  transferPeerAccountId: string | null;
  securityId: string | null;
  quantity: number | null;
  pricePerShare: number | null;
  /** `trade` | `transfer`; null when the source did not say. `db/schema.ts` § movement. */
  movement: ShareMovement | null;
  ruleId: number | null;
  /** A human chose this category, so no rule may overwrite it. */
  manualCategory: boolean;
  isManual: boolean;
  subscriptionId: number | null;
  subscriptionLocked: boolean;
  note: string | null;
  /** Seconds since the epoch, as an integer. Not milliseconds. */
  importedAt: number;
  /* --- #47 --- */
  /** Tax at source: the `externalId` of the payment in this account it was taken from. `db/schema.ts` § tax_of. */
  taxOf: string | null;
  /** The country that levied it, only when the Source stated it. */
  taxCountry: string | null;
  /** The Security a dividend or distribution was paid on. Never a share movement. */
  paidOn: string | null;
  /* --- end #47 --- */
  /* --- #150 --- */
  /** ISO 3166-1 alpha-2, only when the Source stated where the payment was made. `db/schema.ts` § country. */
  country: string | null;
  /* --- end #150 --- */
  /* --- #151 --- */
  /** What a foreign payment charged, signed as `amount`, in `originalCurrency`. Both or neither. `db/schema.ts` § originalAmount. */
  originalAmount: number | null;
  /** ISO 4217, never the row's own `currency`. */
  originalCurrency: string | null;
  /* --- end #151 --- */
  /**
   * The Route that delivered it (#84). NULL on rows from before the column, which
   * read as the Source adapter's own Route; `lib/sources/spans.ts` resolves it.
   */
  route: RowRoute | null;
};

/**
 * What a caller supplies to record one.
 *
 * `externalId` IS REQUIRED, unlike most of this, because the idempotency key
 * cannot have a default. An importer that omitted it would get one row per run
 * of the same statement, which is the failure the whole table is shaped around.
 */
export type NewTransaction = {
  accountId: string;
  date: string;
  amount: number;
  description: string;
  externalId: string;
  currency?: string;
  counterparty?: string | null;
  categoryId?: string | null;
  isInternal?: boolean;
  internalReason?: InternalReason | null;
  transferPeerAccountId?: string | null;
  securityId?: string | null;
  quantity?: number | null;
  pricePerShare?: number | null;
  movement?: ShareMovement | null;
  ruleId?: number | null;
  manualCategory?: boolean;
  isManual?: boolean;
  subscriptionId?: number | null;
  subscriptionLocked?: boolean;
  note?: string | null;
  importedAt?: number;
  /* --- #47 --- */
  taxOf?: string | null;
  taxCountry?: string | null;
  paidOn?: string | null;
  /* --- end #47 --- */
  /* --- #150 --- */
  country?: string | null;
  /* --- end #150 --- */
  /* --- #151 --- */
  originalAmount?: number | null;
  originalCurrency?: string | null;
  /* --- end #151 --- */
  /** Set on insert only; the conflict clause never rewrites it. */
  route?: RowRoute | null;
};

/**
 * Whether a row was created, and the row.
 *
 * `inserted` IS THE PORT'S WHOLE REASON FOR EXISTING ON THIS METHOD. The
 * importer reports "12 new, 340 already present", and both adapters can answer
 * that — but neither can answer it the way the other does. Returning a driver's
 * `changes` count instead would return a number that means something different
 * per adapter while looking identical, which is precisely what a port is
 * supposed to make impossible.
 */
export type Upserted = {
  transaction: Transaction;
  inserted: boolean;
};

/** The write side for transactions. Async everywhere; see `./accounts.ts`. */
export interface TransactionWrites {
  /**
   * Record one, failing if `(accountId, externalId)` is already taken.
   *
   * For the paths that MEAN a new row — a manual entry, a split's sibling —
   * where a silent update would be a bug. Everything importing uses `upsert`.
   */
  create(transaction: NewTransaction): Promise<Transaction>;

  /**
   * Record one, or refresh the one already keyed the same way.
   *
   * IT REFRESHES RATHER THAN IGNORING, which is the third trap in AGENTS.md §
   * Persistence: "An import must refresh the facts it owns. Only updating one
   * field on conflict freezes rows under an earlier, worse mapping forever."
   * The facts the importer owns are the ones it read out of the statement —
   * date, amount, description, counterparty. It does NOT touch a category a
   * human set, nor price enrichment a later sync added, which is why the
   * update list below is a list and not a spread.
   */
  upsert(transaction: NewTransaction): Promise<Upserted>;

  /**
   * One transaction this scope owns, or `undefined`.
   *
   * THE OWNERSHIP IS THE POINT AND NOT A SIDE EFFECT. A caller that has an id
   * from a form has an id somebody typed, and the answer for another user's
   * transaction must be indistinguishable from the answer for one that does not
   * exist — `src/lib/scope.ts` § requireOwned. `setSplits` is the first caller
   * and reads the parent through this before it validates a set of parts.
   */
  find(id: number): Promise<Transaction | undefined>;

  /** Transactions this scope owns, most recent date first. */
  list(filter?: { accountId?: string; limit?: number }): Promise<Transaction[]>;

  /**
   * Delete one, scoped to this owner. khipu-private#148.
   *
   * RESOLVES WHETHER OR NOT A ROW WAS THERE, `AccountWrites.remove`'s reason: a
   * delete is the one write whose absent-row case is not an error, because a
   * double click or a stale tab calling it twice must not throw on the second
   * try.
   *
   * WHICH ROWS MAY BE DELETED AT ALL IS NOT THIS METHOD'S DECISION. An
   * imported row is re-created by the next sync regardless of what happens to
   * it here, so `src/app/transactions/actions.ts` refuses to call this for
   * anything but a hand-entered row — checked against `find`'s own `isManual`
   * — rather than the port refusing on the caller's behalf. The same split
   * `reclassify` draws between what the port can express and what the caller
   * decides.
   */
  remove(id: number): Promise<void>;

  /**
   * Add what an asset purchase bought to a transaction that already exists. khipu-private#146.
   *
   * THREE COLUMNS, AND DELIBERATELY NOT THE AMOUNT. This is the crypto import's
   * whole reason for existing outside the generic importer: the debit that
   * bought the coin belongs to the bank adapter, and the point is to add three
   * columns to it rather than write a second row beside it. The BANK is
   * authoritative for what left the account and the exchange's export is
   * authoritative only for what it bought — rewriting the amount here would let
   * a rounding difference in the export silently restate a real debit.
   *
   * AND THESE ARE EXACTLY THE THREE `IMPORTER_OWNS` REFUSES TO TOUCH, which is
   * not a coincidence but the same decision from the other side. A re-import of
   * the bank statement must not clear them — that is khipu-private#146's "price enrichment
   * is not overwritten by a re-import" — so the importer's conflict clause omits
   * them and this method is the only thing that writes them onto a row it did
   * not create.
   *
   * THERE ARE TWO GUARDS AND EITHER ALONE IS SUFFICIENT, which is worth writing
   * down because it means neither one on its own can be proved by breaking it.
   * `IMPORTER_OWNS` excludes these three keys, AND `importerFacts` drops any key
   * whose incoming value is `undefined` — which is what the importer passes for
   * a column a bank statement knows nothing about. Widening `IMPORTER_OWNS`
   * therefore leaves the enrichment standing, and was checked to: it takes
   * widening the list AND restoring the importer's pre-#146 `?? null` spelling,
   * which asserts emptiness rather than saying nothing, before
   * `importer.test.ts` § PRICE ENRICHMENT SURVIVES A RE-IMPORT goes red. It
   * does then, on both adapters, and nothing else in the file moves.
   *
   * REJECTS ON A ROW THIS SCOPE DOES NOT OWN, rather than silently writing
   * nothing: `src/lib/scope.ts` § requireOwned argues it, and the reconciler
   * hands over an id it read from a candidate list, so a no-op would look
   * exactly like a trade that reconciled.
   */
  enrich(id: number, facts: {
    /** `coin:BTC`, or an ISIN. Namespaced by `securityKeyFor`'s rule. */
    securityId: string;
    quantity: number;
    pricePerShare: number;
  }): Promise<void>;

  /**
   * Move a transaction to another account and external id, or restate what it books, keeping the row.
   *
   * FOR A REPAIR THAT MUST NOT CHANGE WHICH ROW IT IS. The id is what the lot ledger breaks a
   * same-day tie by, and the reader's splits, manual filing, rule and subscription hang off
   * it, so delete-and-insert would reorder the first and cascade away the rest. Only the
   * columns an import decides are written: where the row lives, the source's key for it, and the
   * money, trade and internal facts that follow from a different mapping. An optional column left
   * out is left as it is. Nothing the reader set is touched.
   *
   * THE (accountId, externalId) KEY IS THE CALLER'S TO CLEAR. Another row already holding it
   * makes this reject, as `create` does, rather than merge: which of two rows survives is a
   * decision about what a reader has done to each, and not one a storage method can make.
   *
   * REJECTS ON A ROW OR AN ACCOUNT THIS SCOPE DOES NOT OWN, for `reclassify`'s reason.
   */
  rehome(id: number, to: {
    accountId: string;
    externalId: string;
    amount: number;
    currency: string;
    pricePerShare: number | null;
    movement: ShareMovement | null;
    description: string;
    securityId?: string | null;
    quantity?: number | null;
    isInternal?: boolean;
    internalReason?: InternalReason | null;
  }): Promise<void>;

  /**
   * Restate what a transaction COUNTS AS, for both halves of a transfer. khipu-private#146.
   *
   * FOUR COLUMNS, AND NOT A GENERAL `update`. `src/lib/transfers.ts` is the
   * only caller: it recognises both halves of a movement between the reader's
   * own accounts and marks them so the money is not counted twice. What it
   * changes is what a row MEANS, never what it says — a general patch would let
   * it rewrite `amount` or `date`, which are `IMPORTER_OWNS`'s and are the
   * statement's facts. Making the wrong thing unwritable is how the rest of
   * this port is built.
   *
   * `transferPeerAccountId` IS VALIDATED AND NOT MERELY BOUND, WHICH IS THE
   * WHOLE REASON THIS METHOD HAS A GUARD. It is a foreign key to `accounts.id`
   * and therefore says the account EXISTS and nothing about whose it is — the
   * same gap `requireOwnedAccount` exists for on `create` and `upsert`, and the
   * one that let a scope write a transaction into another user's account on
   * BOTH adapters until a review found it. A peer id from outside this scope
   * would put a pointer to a stranger's account on the reader's row, and every
   * report that follows the peer would then read across the boundary. So the
   * transaction must be this scope's AND so must the peer.
   *
   * REJECTS RATHER THAN WRITING NOTHING, for `src/lib/scope.ts` § requireOwned's
   * reason: a silent no-op on somebody else's row looks exactly like an edit
   * that did not stick, and looks in a log like nothing happened at all.
   */
  reclassify(id: number, patch: {
    /** Whether this row is money that only moved, and so not spending. */
    isInternal?: boolean;
    /**
     * Who says so. SETTING `isInternal: false` WITHOUT NAMING A REASON CLEARS IT,
     * in both adapters: a reason on a row that is not internal is a stale author
     * for a decision that no longer exists, and `manual` in particular would keep
     * protecting a flag that is gone.
     */
    internalReason?: InternalReason | null;
    /** Null for a row that is internal — there is nothing to categorise. */
    categoryId?: string | null;
    /** The account on the other side. MUST belong to this scope. */
    transferPeerAccountId?: string | null;
    /** Which rule assigned the category, where one did. */
    ruleId?: number | null;
    /**
     * A human chose this category, so no rule may overwrite it. wip/147-ai-goals.
     *
     * ADDED FOR `src/app/ai/actions.ts` § acceptCategories, which used to set
     * this column with a raw `scope.db.update`. The protection AGENTS.md gives
     * a category a person picked applies just as much to one accepted from an
     * AI suggestion — `reapplyRules` skips any row where this is true, so
     * leaving it unset here would let the next rule sweep re-file what the
     * reader had just approved.
     */
    manualCategory?: boolean;
  }): Promise<void>;

  /* --- khipu-private#145 ---------------------------------------------------------------
     THE TWO BULK CATEGORY WRITES, AND THEY ARE DIFFERENT SHAPES BECAUSE THEY
     ANSWER DIFFERENT QUESTIONS.

     `recategorise` is a merge: every row filed under any of these categories
     moves to one destination, and the set is identified by the OLD category
     rather than by row id. One statement, whatever the row count.

     `applyCategories` is a rule sweep: the decision is per row and was made in
     TypeScript, because a rule is a JavaScript regular expression and neither
     SQLite's `LIKE` nor Postgres's `~` is that dialect — `./rules.ts` carries
     the argument. So the ids come back down with their answers.
  ----------------------------------------------------------------------- */

  /**
   * Move every transaction filed under any of these categories to another.
   *
   * `intoId` IS NULL WHEN THE MERGE HAS NO DESTINATION, which leaves those
   * transactions uncategorised. That is a legitimate answer and the one
   * `ON DELETE SET NULL` would reach anyway; doing it here rather than by
   * cascade is what lets the whole merge be one set of statements a reader can
   * follow, instead of three plus a side effect the schema performs later.
   *
   * IT DOES NOT TOUCH THE SPLITS, AND THAT IS A RECORDED BUG RATHER THAN A
   * DIVISION OF LABOUR. `src/lib/categories.ts` calls `splits.recategorise`
   * beside this one because a category used only as one half of a split is
   * counted by the preview — `Reporting.categoryRows()` counts through the
   * allocations view — and the first version of the merge updated
   * `transactions` and `rules` and left `transaction_splits` to its own
   * `SET NULL`. The preview said "3 transactions move to Fees", one was half of
   * a notary invoice, and that half came out uncategorised. Nothing errored;
   * the destination was simply short.
   */
  recategorise(fromIds: string[], intoId: string | null): Promise<void>;

  /**
   * Write back what a rule sweep decided, row by row.
   *
   * ONLY WHAT MOVED, and the caller is answerable for that. Handing over every
   * transaction with its unchanged category would be twelve thousand no-op
   * updates on a table the rollup reads, and it would make the count the sweep
   * reports — "312 transactions re-filed" — impossible to derive from what was
   * written.
   *
   * ONE UNIT OF WORK, so a sweep cannot half-apply. Both adapters run these
   * inside a transaction of their own: a partially-swept history has rows filed
   * by a rule that no longer covers them, and nothing on any screen
   * distinguishes that from a rule that never fired. Note what the atomicity
   * does NOT extend to on SQLite — `../storage/sqlite/index.ts` § transaction
   * states it — and that it is bounded by SQLite being the test store.
   *
   * `ruleId` IS WRITTEN BESIDE `categoryId` AND NEVER LEFT BEHIND. It is the
   * audit trail: a row whose category came from a rule names the rule, and a
   * row released by a deleted rule has to lose both together or the screen
   * shows a reason that no longer exists.
   */
  applyCategories(
    changes: ReadonlyArray<{ id: number; categoryId: string | null; ruleId: number | null }>,
  ): Promise<void>;

  /* --- wip/147-subs: the three subscription-attach writes -----------------
     ALL THREE WRITE `subscription_id` AND/OR `subscription_locked`, WHICH ARE
     COLUMNS OF THIS TABLE AND NOT OF `subscriptions`. `src/domain/subscriptions
     .ts` argues why the attach operation lives here rather than growing a
     second write path onto the same columns from `SubscriptionWrites` — the
     same division `recategorise` already makes between this file and
     `./rules.ts`. */

  /**
   * Point a subscription at many charges at once, skipping any a human has
   * locked.
   *
   * WITHOUT THE LOCK PREDICATE THIS UNDOES A CORRECTION SILENTLY. Locking
   * records a decision about where a charge belongs — including a decision
   * that it belongs nowhere — and a bulk re-attach that ignored it would make
   * every manual correction temporary until the next detection run.
   */
  attachToSubscription(subscriptionId: number, transactionIds: number[]): Promise<void>;

  /**
   * Attach or detach ONE charge by hand, and lock it.
   *
   * ALWAYS LOCKS, EVEN WHEN DETACHING — passing `null` is a reader saying
   * "not this one", which the automatic matcher must respect exactly as much
   * as an attachment. Locking only on attach would leave a deliberate
   * detachment reversible by the very process it was meant to override.
   */
  pinToSubscription(transactionId: number, subscriptionId: number | null): Promise<void>;

  /**
   * Release every charge pointing at a subscription, unsetting both the id
   * and the lock.
   *
   * CALLED BEFORE A SUBSCRIPTION IS DELETED, so the transactions survive as
   * ordinary bank history rather than as rows locked against a tracker that no
   * longer exists. `ON DELETE SET NULL` would clear the id on its own; it
   * cannot clear the lock, which is why this is a method here rather than
   * something the foreign key already does.
   */
  releaseSubscription(subscriptionId: number): Promise<void>;
  /* --- end wip/147-subs ----------------------------------------------- */
}
