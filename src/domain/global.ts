/**
 * The tables that belong to nobody, and the port for them.
 *
 * WHY THIS IS A SECOND STORE RATHER THAN FOUR MORE FIELDS ON THE FIRST.
 * `./store.ts` is built FOR a user id — that is what makes every method on it
 * take none and therefore makes passing the wrong one unwritable. Prices,
 * splits, FX rates, securities and the logo cache carry no `user_id` and must
 * stay shared, or every user pays to fetch the same history. A shared-table
 * repository hanging off a SCOPED store would be an invitation to add
 * `WHERE user_id = ?` to a table that has no such column; a scoped one hanging
 * off this store is a compile error, because there is no identity here to use.
 * `src/lib/scope.ts` § GlobalScope makes the same argument about the connection
 * and predates this file.
 *
 * IT ARRIVES IN khipu-private#143 RATHER THAN khipu-private#147, WHICH `./store.ts` PREDICTED WOULD BE
 * LATER, and the reason is worth recording because it is the one shape decision
 * the spike was forced into. That note said inventing this port "before there is
 * a caller to shape it would be four declarations nothing verifies". There is
 * now a caller, and it is not a feature: the rollup's currency test has to plant
 * FX rates before it can assert that R$10,000 of Brazilian investing reads as
 * €2,000 rather than €10,000. The alternative was a fixture that branched on the
 * adapter — and `store-parity.test.ts` is explicit that an escape hatch in the
 * harness is an escape hatch every test inherits. So the port exists, with
 * exactly the one repository that has a caller, and khipu-private#146 and khipu-private#147 add prices,
 * splits, securities and the logo cache to it as theirs land.
 *
 * THE FX READ ARRIVED IN khipu-private#174, AND THIS COMMENT USED TO PROMISE IT TO khipu-private#147.
 * The note said the sweep belonged to whichever batch could afford it, because
 * `loadFxRates` is synchronous and is called from code that reads as arithmetic
 * — `src/lib/money/currency.ts` argues at length why `convert` is handed its
 * rates rather than fetching them. What moved the ticket earlier is that
 * property, equity and the price sync all convert, so none of khipu-private#144 through khipu-private#146
 * could pass on Postgres while the read that feeds `convert` still went through
 * `scope.db`. It is a prerequisite of those three rather than a successor, which
 * is what khipu-private#174 exists to say.
 *
 * `convert` IS STILL HANDED ITS RATES, and that is the part the sweep did not
 * get to spend. khipu-private#153 made it pure on purpose; `rates()` is a read at the top of
 * a call chain, not a lookup inside the arithmetic.
 */

/* khipu-private#146 — the market-data ports. See the block on `GlobalStore` below. */
import type {
  DeclaredCurrencies,
  PriceSplits,
  Prices,
  Securities,
} from "./market";
/* khipu-private#149 — the table that belongs to everybody, and the one this file has been
   promising since khipu-private#143. See `GlobalStore.identities` and `GlobalStore.logos`. */
import type { Identities } from "./identity";
import type { Logos } from "./logos";
import type { TokenAuth } from "./tokens";

/** One day's rate for one currency, quoted in units per euro. */
export type FxRate = {
  /** An ISO 4217 code. EUR is the pivot and is never stored. */
  quote: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Units of `quote` per 1 EUR, which is the direction Frankfurter publishes. */
  rate: number;
};

/**
 * The shared FX table, read and written.
 *
 * NAMED `Fx` RATHER THAN `FxWrites` SINCE khipu-private#174, because it no longer only
 * writes. The reporting port stays reads-only and the aggregate repositories
 * stay writes-with-their-own-single-table-reads — see `./users.ts` and
 * `./meta.ts` — and this is the second kind: one table, no joins, nothing
 * derived. A name that says "writes" over a method called `rates()` is the kind
 * of comment AGENTS.md calls worse than no comment.
 */
export interface Fx {
  /**
   * Every published rate, in one read.
   *
   * UNORDERED, AND THAT IS THE CONTRACT RATHER THAN AN OVERSIGHT. `fxRatesFrom`
   * in `src/lib/money/currency.ts` sorts each series itself and owns the
   * invariant that `rateOn`'s backwards walk depends on — it has to, because it
   * is also handed rows by tests and by the price sync. An `ORDER BY` here
   * would make this read look like the thing that guarantees the ordering, and
   * the next reader would delete the sort.
   *
   * THE WHOLE TABLE, WHICH IS THE MEASURED CHOICE. It is about thirty
   * currencies of daily closes and the alternative is a correlated lookup per
   * converted row; `src/lib/money/currency.ts` records the measurement that
   * settled it. A caller wanting one currency's series still takes all of them
   * and indexes, because every caller converting more than one row wants the
   * index anyway.
   */
  rates(): Promise<FxRate[]>;

  /**
   * Which currencies have at least one stored rate, so a total can include them.
   *
   * A DISTINCT READ RATHER THAN A FOLD OVER `rates()`, because the callers are
   * different shapes. `convertibleCurrencies` answers a yes/no question on the
   * account-edit path and in a currency picker, where pulling every daily close
   * to reach about thirty codes is work nobody asked for. `EUR` is NOT in the
   * answer — it is the pivot and is never stored, so the caller adds it. See
   * `PIVOT` in `src/lib/money/currency.ts`.
   */
  quotes(): Promise<string[]>;

  /**
   * Store rates, replacing any already held for the same `(quote, date)`.
   *
   * REPLACING, NOT IGNORING, which is the production semantics rather than the
   * convenient one. `fetchFx` re-requests the last few days on every sync
   * precisely because a published rate can be revised, and `DO NOTHING` would
   * freeze the first answer for ever — the same trap AGENTS.md records for the
   * importer, one table along.
   *
   * ONE CALL, ONE TRANSACTION. A series is hundreds of days; a statement each
   * is hundreds of round trips on Postgres, and on SQLite it is hundreds of
   * chances for a half-written series to be read by the query that converts.
   */
  record(rates: FxRate[]): Promise<void>;

  /* ------------------------------- khipu-private#146 -------------------------------- */

  /**
   * The last date a rate is stored for one currency, or `undefined` for none.
   *
   * ADDED HERE RATHER THAN FOLDED OUT OF `rates()`, though it is one field of
   * it, because `fetchFx` asks this question once per tracked currency before
   * it goes to the network and cares about nothing else: it re-requests from a
   * few days before the last stored rate so a published revision still lands.
   * Reading thirty currencies of daily closes to compare thirty strings is the
   * work `quotes()` exists to avoid one method above, for the same reason.
   *
   * `date` IS `NOT NULL` AND PART OF THE PRIMARY KEY, so the NULLs-first-on-
   * SQLite-and-last-on-Postgres divergence AGENTS.md records cannot reach the
   * `MAX` here. `MAX` over no rows is null on both adapters, which is the
   * honest answer to "how far does this series go" for a series that does not
   * exist — and the caller must not coerce it to a date, because any date it
   * chose would make the first fetch incremental over a history it never had.
   */
  lastDate(quote: string): Promise<string | undefined>;
}

/**
 * Everything reachable without an identity, on whichever adapter is configured.
 *
 * Carried by `GlobalScope`, built by `globalStore()` in `src/storage/index.ts`.
 * One repository today; see the block above for why that is the whole of it.
 */
export interface GlobalStore {
  fx: Fx;

  /* ======================================================================
     khipu-private#146 — THE MARKET-DATA TABLES, WHICH THE BLOCK ABOVE PROMISED THEM TO.

     "…prices, splits, securities and the logo cache join it with the batches
     that migrate them." This is that batch for the first three. `./market.ts`
     carries the argument for each, including why the per-user LISTING
     correction is on the SCOPED store while the instrument itself is here.

     THE LOGO CACHE WAS STILL ABSENT HERE AND IS NOW BELOW. The rule this note
     recorded held exactly as written — it was declared when a caller needed it,
     and the caller turned out to be khipu-private#149 rather than a feature: deleting the
     query builder off `Scope` is what left `src/lib/subscriptions/logo.ts` with
     nothing to reach.
  ====================================================================== */

  /** Daily closes, per symbol, in the symbol's own quote currency. */
  prices: Prices;

  /**
   * Share splits. A fact about the SHARE COUNT, never about the price.
   *
   * Named `priceSplits` rather than `splits` because `Store.splits` already
   * means a transaction divided between categories, and two fields called
   * `splits` on two stores reachable from one `Scope` is a reader mistaking
   * one for the other — which, given one restates a portfolio's quantities and
   * the other restates a month's categories, is not a harmless mistake.
   */
  priceSplits: PriceSplits;

  /** One row per tradeable instrument, shared by everybody who holds it. */
  securities: Securities;

  /**
   * Every currency anybody has declared, so a rate gets fetched for it.
   *
   * THE ONE DELIBERATELY CROSS-USER READ IN THE APP, and it is on the store
   * with no identity precisely because that is what it is. `./market.ts` §
   * DeclaredCurrencies states the bargain: ISO codes cross the boundary and
   * nothing else, because the table it feeds is shared and scoping it would
   * leave the next reader's foreign account permanently unconvertible with a
   * warning whose fix was unreachable.
   */
  currencies: DeclaredCurrencies;

  /**
   * Who is asking, answered before anybody is known.
   *
   * THE ONE MEMBER HERE THAT IS NOT SHARED MARKET DATA, and it is here for the
   * structural reason rather than the thematic one: this store is the set of
   * repositories reachable with NO identity, and resolving an identity is the
   * question that has none yet. `./identity.ts` carries the full argument,
   * including why it cannot be `Store.users` and why the row it returns is two
   * columns wide.
   *
   * IT ARRIVES IN khipu-private#149 BECAUSE IT IS WHAT khipu-private#149 IS. `src/lib/auth/current.ts`
   * was the last module in the app reading the SQLite query builder off a
   * scope, and it could not stop until this existed.
   */
  identities: Identities;

  /**
   * Cached favicons, keyed on domain and shared by everybody who pays that
   * merchant. `./logos.ts` argues why sharing them is the privacy-preserving
   * choice rather than merely the cheap one.
   */
  logos: Logos;

  /**
   * Find a Personal Access Token by the hash of its secret, before any user is
   * known. `./tokens.ts` says why it is here and not on `Store`. khipu-private#240's way in.
   */
  tokenAuth: TokenAuth;
}

export type GlobalStoreFactory = () => GlobalStore;
