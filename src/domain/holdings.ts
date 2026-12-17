/**
 * Positions, and the one method that makes them a snapshot rather than a log.
 *
 * `replace` IS THE WHOLE POINT OF THIS PORT. AGENTS.md § Non-negotiables:
 * "Holdings are a snapshot; transactions are append-only. Positions are
 * replaced per source on import. Appending them triplicates the portfolio,
 * which happened." An `insert` and a `deleteFor` exposed separately would let a
 * caller append — and the failure is not an error, it is a portfolio three
 * times its real size, which looks like a good year. So the delete and the
 * insert are one method and there is no other way to write this table.
 *
 * IT TAKES THE ACCOUNTS TO CLEAR AND NOT A SOURCE PREFIX. The importer used to
 * delete by matching account ids against `'<source>-%'`, which is not a user
 * boundary: it deleted ANOTHER user's positions for the same source, with no
 * error and nothing on screen to show it. The account ids are resolved above
 * this port, each one already checked against the scope, and the delete carries
 * `user_id` as well — belt and braces, because this is the method that deletes.
 *
 * AND CLEARING IS SEPARATE FROM INSERTING IN ONE DIRECTION ONLY: `replace` with
 * an empty list of accounts inserts without deleting anything, because a
 * position with no account — a holding outside any institution — has no account
 * to be scoped by and must not be swept up by another source's import.
 *
 * khipu-private#177: A REPLACE THAT DOES NAME ACCOUNTS CAN STILL CARRY ROWS WITH NO ACCOUNT
 * OF THEIR OWN. Those used to survive every re-import forever, because the
 * account-scoped delete above never reaches a row with no account — a
 * re-import of the same, unchanged file added a second copy of the same
 * position on top of the first, on every run. Each adapter now also clears, by
 * IDENTITY — `(name, isin)`, the closest this table has to one without a
 * source column — whichever of its OWN previously-stored account-less rows
 * the incoming batch is about to replace. That is narrower than the
 * account-scoped delete: a position dropped from a later export (sold to
 * zero) still lingers, because nothing in the new batch names it to match
 * against. See the two adapters' `replace()` for the full argument, and
 * `src/lib/sources/importer.ts` for where an account-less holding comes from.
 *
 * `value` IS COST BASIS AND `marketValue` IS MARKET VALUE. AGENTS.md is
 * explicit that these are never conflated: most broker exports carry no
 * prices, and `coalesce(market_value, value)` presenting cost as a valuation
 * with nothing on screen to say so is the failure `src/lib/sources/enrichment.ts`
 * exists to prevent.
 *
 * Row shape declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why.
 */

/** One position, as stored. A snapshot: this row is rewritten, never amended. */
export type Holding = {
  id: number;
  userId: string;
  /** Null for a position that belongs to no institution. It still sums. */
  accountId: string | null;
  name: string;
  isin: string | null;
  /** COST BASIS. Never a valuation — see the block above. */
  value: number;
  shares: number | null;
  costBasis: number | null;
  /** What it IS, which is what routes a coin to the crypto price provider. */
  assetClass: string | null;
  geography: string | null;
  /** `YYYY-MM-DD`. When this snapshot was taken. */
  asOf: string | null;
  marketValue: number | null;
  marketValueAsOf: string | null;
  /** `provider`, `source` or `manual`. A manual figure outranks a computed one. */
  marketValueSource: string | null;
  /** The broker's own ticker, verbatim, because it encodes the exchange. */
  symbolHint: string | null;
};

/**
 * What a caller supplies for one.
 *
 * `value` IS REQUIRED BECAUSE THE COLUMN IS `NOT NULL` IN BOTH SCHEMAS, and a
 * default of zero here would be a cost basis of nothing asserted by the port
 * rather than read from a source.
 */
export type NewHolding = {
  accountId: string | null;
  name: string;
  value: number;
  isin?: string | null;
  shares?: number | null;
  costBasis?: number | null;
  assetClass?: string | null;
  geography?: string | null;
  asOf?: string | null;
  marketValue?: number | null;
  marketValueAsOf?: string | null;
  marketValueSource?: string | null;
  symbolHint?: string | null;
};

/** What a price sync writes onto a position it has valued. */
export type Valuation = {
  marketValue: number;
  /** The date of the close the value was computed from, never today's date. */
  marketValueAsOf: string;
  marketValueSource: string;
};

/** Positions, read and written. Async everywhere; see `./accounts.ts`. */
export interface HoldingStore {
  /**
   * Every position this scope holds, oldest id first.
   *
   * A REPOSITORY READ AND NOT A REPORT, on `./reporting.ts`'s own dividing
   * line: one table, no joins, nothing derived. The price sync folds these rows
   * into securities and the importer reads the enrichment off them, and both
   * want the whole row rather than an aggregate over it.
   *
   * THE FILTER IS APPLIED IN SQL AND NOT BY THE CALLER, because the account set
   * is how the importer scopes a delete and a read that returned everything
   * would be a different set from the one about to be replaced — which is
   * precisely the window `src/lib/sources/enrichment.ts` reads in.
   */
  list(filter?: { accountIds?: string[]; assetClass?: string }): Promise<Holding[]>;

  /**
   * Replace the positions held in these accounts with these rows. One unit.
   *
   * THE DELETE AND THE INSERTS ARE ONE TRANSACTION, because landing the delete
   * and losing the inserts is a portfolio of nothing — which reads on screen as
   * a reader who has sold everything rather than as an import that failed.
   *
   * `accountIds` IS WHAT GETS CLEARED; the rows may name other accounts or
   * none. The two are separate parameters rather than derived from each other
   * because a source can stop reporting an account it used to report, and that
   * account's positions have to go.
   */
  replace(accountIds: string[], holdings: NewHolding[]): Promise<void>;

  /**
   * Replace EVERY position this scope holds with these rows. One unit.
   *
   * A SECOND METHOD RATHER THAN `replace([], rows)`, AND THE DIFFERENCE IS NOT
   * COSMETIC. An empty `accountIds` above deliberately deletes almost nothing —
   * it is what stops one source's import sweeping up a different source's
   * account-less positions — so a caller wanting a clean sweep cannot spell it
   * that way, and the version that tried would have left behind exactly the rows
   * it meant to remove.
   *
   * THE ONLY CALLER IS `scripts/seed.ts`, carrying a whole manual portfolio over
   * from the JSON file that predates the database. That file is the complete
   * statement of those positions, so a holding deleted from it must disappear —
   * otherwise a re-seed leaves a position on the net-worth screen that its own
   * source no longer claims exists, which is a wrong figure nothing on the page
   * can contradict.
   *
   * IT IS NOT THE IMPORTER'S METHOD AND MUST NOT BECOME IT. A source adapter
   * knows about its own accounts and nothing else; the one that called this
   * would delete every other institution's positions on every sync. AGENTS.md
   * states the invariant it would break: "Holdings are a snapshot; transactions
   * are append-only… Positions are replaced PER SOURCE on import."
   */
  replaceAll(holdings: NewHolding[]): Promise<void>;

  /**
   * Write a computed valuation onto one position this scope owns.
   *
   * NOT PART OF `replace`, AND NOT A GENERAL UPDATE. The price sync values a
   * position that already exists and touches exactly these three columns —
   * `src/lib/prices/sync.ts` § valueHoldings decides WHETHER to, including
   * declining to overwrite a figure a human typed. A wider patch would let a
   * sync rewrite a share count, and a correct price times a wrong quantity is
   * the confidently wrong number this whole column exists to keep separable.
   */
  value(id: number, valuation: Valuation): Promise<void>;

  /**
   * Clear a position's market value, but only while a PRICE PROVIDER wrote it.
   *
   * FOR A DELIBERATE, ONE-OFF REPAIR, NEVER FOR THE PRICE SYNC. `value` cannot express a
   * clear and `setManualValue` must not be used for one. The sync does not call this: the
   * close a stored value was made from cannot be told after the fact, so clearing on a
   * guess erases real valuations. The `market_value_source = 'provider'` condition is in
   * the WHERE clause rather than checked beforehand, so a figure the reader typed
   * between the read and this write survives it.
   */
  clearProviderValue(id: number): Promise<void>;

  /*  -- wip/147-portfolio -- */
  /**
   * Set or clear a position's market value BY HAND, from `src/app/portfolio/actions.ts`.
   *
   * NOT `value` ABOVE, THOUGH THE COLUMNS ARE THE SAME THREE. That method's
   * `Valuation` is a computed figure and has no null case — the sync always has
   * a price or does not call it at all. A reader clearing a figure they typed in
   * is a real, distinct action: `null` here nulls all three columns, which
   * `value` cannot express and must not be made to, or a caller passing a
   * half-built `Valuation` by mistake would silently blank a sync-computed figure
   * instead of failing to type-check.
   *
   * NO OWNERSHIP THROW, MATCHING WHAT THIS REPLACED. The settings form already
   * scopes the id to this reader in its WHERE clause; a row belonging to nobody
   * this scope owns is silently not updated, which is the same no-op the code
   * before this port had.
   */
  setManualValue(id: number, valuation: Valuation | null): Promise<void>;
  /* -- end wip/147-portfolio -- */
}
