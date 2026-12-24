/**
 * Accounts, as the domain sees them.
 *
 * THE ROW SHAPE IS DECLARED BY HAND RATHER THAN INFERRED, and that is the
 * decision this whole layer rests on. `InferSelectModel<typeof accounts>`
 * would be shorter, would never drift, and would make this file import a
 * Drizzle schema — at which point the port describes Drizzle rather than the
 * domain and a Go rewrite has nothing to read. So the shape is written out,
 * and `src/storage/__tests__/row-shapes.test.ts` asserts at COMPILE TIME that
 * both adapters' inferred rows satisfy it. Drift is therefore a typecheck
 * failure rather than a runtime surprise, which is the same trade
 * `schema-parity.ts` makes for the two schema declarations.
 *
 * WHICH IS ALSO WHY THERE IS NO MAPPING LAYER ANYWHERE BELOW THIS. ADR-0004:
 * "the adapters return rows that structurally satisfy the interfaces, which
 * holds because both adapters generate the same logical schema and float
 * columns arrive as numbers from both". A mapper would hide a divergence
 * instead of failing on it — the `count(*)` case in `./reporting.ts` is the one
 * place that nearly needed one and says what was done instead.
 *
 * `userId` IS ON THE ROW AND NOT IN THE METHODS. The repository is built FOR a
 * scope, so no caller supplies a user id and no caller can supply the wrong
 * one; `src/lib/scope.ts` argues at length why that is the shape this codebase
 * wants for anything that touches user data. It stays on the row because a
 * reader of a row should be able to see whose it is.
 */

/** A place money sits: a bank account, a broker, a card, a wallet. */
export type Account = {
  id: string;
  userId: string;
  /**
   * How the SOURCE identifies this account, `${sourceId}-${externalId}`.
   *
   * Unique per user, and what the importer matches on so that a re-import
   * updates rather than duplicating. Null for an account somebody typed in.
   */
  sourceKey: string | null;
  name: string;
  institution: string | null;
  /** An `ACCOUNT_KINDS` member — see `src/lib/schema.ts`, the only list of them. */
  kind: string;
  currency: string;
  /** Annual rate as a percentage, not a fraction. Drives the idle-cash check. */
  interestRate: number | null;
  /** The identifier at the source system: an IBAN, a bunq account id. */
  externalId: string | null;
  active: boolean;
  note: string | null;
  /* --- #47 --- */
  /** The Source says more than one person holds it. Refreshed on every import. */
  joint: boolean;
  /** The reader's part of it, a fraction in (0, 1]; null when they have not said. GLOSSARY § Ownership share. */
  ownershipShare: number | null;
  /* --- end #47 --- */
};

/**
 * What a caller supplies to create one.
 *
 * No `id` and no `userId`: the first is minted by the adapter and the second
 * comes from the scope the repository was built for. Everything the schema
 * defaults is optional here, so that the default lives in one place rather
 * than being restated by every caller.
 */
export type NewAccount = {
  name: string;
  kind?: string;
  currency?: string;
  sourceKey?: string | null;
  institution?: string | null;
  interestRate?: number | null;
  externalId?: string | null;
  active?: boolean;
  note?: string | null;
  /* --- #47 --- */
  joint?: boolean;
  ownershipShare?: number | null;
  /* --- end #47 --- */
};

/**
 * The write side for accounts.
 *
 * ASYNC ON EVERY METHOD, INCLUDING ON SQLITE. `better-sqlite3` is synchronous
 * and could answer these without a promise, and ADR-0004 rejected letting it:
 * "a half-async database layer means every caller has to know which half it is
 * in, and the compiler cannot tell them". It is also what lets the adapter be
 * chosen by a dynamic `import()` — see `src/storage/index.ts`, where that
 * follows from this rather than the other way round.
 */
export interface AccountWrites {
  /** Create one, and return it as stored — including the id it was given. */
  create(account: NewAccount): Promise<Account>;

  /**
   * Change an account this scope owns, and return it as stored.
   *
   * Rejects rather than resolving `undefined` when the row is absent or
   * belongs to somebody else, for the reason `requireOwned` in
   * `src/lib/scope.ts` gives: a silent no-op on another user's row looks to
   * the reader exactly like an edit that did not stick, and looks to the log
   * like nothing happened.
   */
  update(id: string, changes: Partial<NewAccount>): Promise<Account>;

  /** One account this scope owns, or `undefined`. */
  find(id: string): Promise<Account | undefined>;

  /** Every account this scope owns, oldest name first. */
  list(): Promise<Account[]>;

  /**
   * Delete one, and everything that hangs off it.
   *
   * The cascade is the schema's, not this method's: transactions, balances and
   * holdings all reference `accounts.id` with `ON DELETE CASCADE`, argued in
   * `src/db/schema.ts`. Resolves whether or not a row was there — a delete is
   * the one operation whose absent-row case is genuinely not an error.
   */
  remove(id: string): Promise<void>;

  /**
   * The account this source calls `sourceKey`, created or refreshed. khipu-private#146.
   *
   * KEYED ON `(user_id, source_key)` AND NOT ON THE ID, because the id is a
   * surrogate UUID and the source key is what a re-import matches on. Two users
   * at the same bank have the SAME source key and must still be separate rows,
   * which is why `accounts_user_source` is unique on the pair rather than on
   * the key alone — and why the id cannot be computed from the source's own
   * identifiers, which was the alternative.
   *
   * `institution` IS REFRESHED AND THAT IS THE ONE FIELD WORTH NAMING. The
   * rollup matches it against a period's `coversSources`, so a seeded row that
   * kept `TradeRepublic` while the importer writes `traderepublic` silently
   * stops matching — and a reconstructed month then double-counts the
   * institution it thought it had already accounted for. AGENTS.md §
   * Non-negotiables makes `coversSources` the anti-double-count key; this is
   * the write that keeps it able to match.
   *
   * IT RETURNS THE ROW SO THE CALLER TAKES THE ID BACK. The importer writes
   * transactions against it in the same breath, and computing an id instead of
   * reading one back is how two rows for one real account come to exist.
   */
  upsertBySourceKey(sourceKey: string, account: NewAccount): Promise<Account>;
}
