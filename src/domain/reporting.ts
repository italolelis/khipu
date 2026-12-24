/**
 * The read side, and it is deliberately not a repository.
 *
 * ADR-0004 splits reads from writes on the grounds that they are different
 * kinds of thing rather than two halves of one thing: "`rollup.ts` and
 * `performance.ts` are not repositories in any sense; they are reports over
 * six-table joins with FX and splits. Forcing them into a
 * `TransactionRepository` produces a method named
 * `spendByCategoryByMonthWithSplitsAndFx`, which is the abstraction saying it
 * is the wrong shape."
 *
 * SO THE IMPLEMENTATIONS ARE RAW SQL IN `.sql` FILES, ONE PER DIALECT, and
 * that is the artifact this ticket exists to shape. The same ADR: the read
 * queries "carry the domain knowledge — FX handling, split allocation, the
 * `HAVING` workaround, the allocation logic — and raw SQL pastes straight into
 * `sqlc` when the backend moves to Go. Drizzle builder code is the least
 * portable artifact in the system and a Go rewrite discards all of it." Writes
 * get the builder because CRUD is worth nothing to port; reads get the files
 * because they are the part worth keeping.
 *
 * khipu-private#142 OPENED WITH TWO READS AND khipu-private#143 POURED THE ROLLUP ONTO THEM, which is
 * what the shape below is. `counts` and `accountTotals` came first because they
 * are cheap and exercise the seam — four scalars and a bound parameter, then a
 * LEFT JOIN with a GROUP BY and an aggregate. `monthlySpend`, `monthlyIncome`
 * and `monthlyPayers` are the reason the port exists: six-table joins with FX
 * conversion, split allocation and the claim, which is the hardest SQL in the
 * repository and the place the dialects actually disagree.
 *
 * THREE THINGS THE SPIKE CHANGED ABOUT THE SHAPE, recorded here because five
 * further batches copy whatever this ticket established.
 *
 * ONE, A REPORT TAKES ITS PARAMETERS AND DOES NOT GO LOOKING FOR THEM. The base
 * currency every figure is denominated in used to be read inside the rollup, by
 * `getProfile`, and inlined into the SQL as a literal — which is what
 * `toBaseSql` checks against ISO 4217, because a profile is something a reader
 * can type into. A `.sql` file cannot be generated per call and stay a file
 * `sqlc` can be pointed at, so the base is a BOUND PARAMETER and the caller
 * supplies it. That part is unchanged and is the durable half of the decision.
 *
 * WHAT DID CHANGE IS WHERE THE CALLER GETS IT. This port carried a
 * `baseCurrency()` for exactly as long as `getProfile` was synchronous — the
 * note here used to say migrating it "is an async sweep across fifty call sites
 * that belongs to the batch that owns settings", and khipu-private#174 is that batch. The
 * method is gone and `src/domain/meta.ts` answers instead, because two reads of
 * `meta.currency` with two spellings of the `EUR` default is a disagreement
 * nobody would notice until a report and the settings page printed different
 * currencies. `src/lib/profile.ts` § `getBaseCurrency` is how a caller gets one
 * now, and it is the same read the profile itself comes from.
 *
 * TWO, A NULLABLE FIGURE IS DECLARED NULLABLE. `amount` and `total` are null
 * for a group whose every row was in a currency with no published rate on the
 * day — the group survives the `HAVING` deliberately, so the month can say it
 * is short rather than vanishing from the app. The old declaration of the payer
 * query said `total: number` while the code that read it guarded with
 * `r.total == null`; one of the two was lying, and it was the type.
 *
 * THREE, `unconverted` IS A COUNT AND THEREFORE A CAST ON POSTGRES. It is
 * `sum(case … then 1 else 0 end)`, which is `bigint` there — the same trap
 * `count(*)` has, for the same reason, and it needs the same `::int`. See the
 * note below on why the cast is in the query rather than in a mapper.
 *
 * EVERY NUMBER HERE IS A NUMBER ON BOTH ADAPTERS, AND ON POSTGRES THAT TAKES A
 * CAST. `count(*)` is `bigint`, and `pg` hands a `bigint` back to JavaScript as
 * a STRING — so the honest-looking implementation returns `{ transactions:
 * "41" }` from one adapter and `{ transactions: 41 }` from the other, which is
 * the single failure mode ADR-0004 rejected `numeric` money columns to avoid.
 * The fix is `::int` in the Postgres query rather than a `Number()` in a mapper:
 * a mapper would make the port's guarantee depend on remembering to write one,
 * and the next query would not have it. `row-shapes.test.ts` and
 * `store-parity.test.ts` both assert the resulting types, the latter at runtime
 * on whichever adapter is configured, because that is the assertion that would
 * actually have caught it.
 *
 * khipu-private#145 ADDED THE RECURSIVE ONES, AND THAT IS THE ONE NEW KIND OF THING HERE.
 * Everything above is a projection, a join or a grouping; a category subtree is
 * a WALK. `categorySubtree` and the three transaction reads each carry a
 * `WITH RECURSIVE` over `categories.parent_id`, and the two dialects express it
 * closely enough that the temptation is to transliterate — which is exactly
 * what the ticket refuses. Two things genuinely differ and neither is cosmetic:
 * a bound parameter compared against `NULL` needs a type annotation on Postgres
 * and none on SQLite, and a walk over a column that permits a cycle terminates
 * for a reason that has to be checked in each dialect rather than assumed from
 * the other. The `.sql` files argue it where it is, and
 * `category-subtree.test.ts` plants the shapes — a parent with children, three
 * levels, and a cycle — that prove the two agree.
 */
import type { StoredEmployer, StoredGrant } from "./equity";
import type { RowRoute, ShareMovement } from "./transactions";

/**
 * Health counters for the status bar.
 *
 * Cheap, and it makes state visible — an installation that has imported
 * nothing looks identical to one whose import silently failed, unless
 * something says so.
 */
export type StoreCounts = {
  transactions: number;
  periods: number;
  accounts: number;
  rules: number;
};

/**
 * One account with what has flowed through it.
 *
 * `currency` IS ON THIS ROW AND NOT OPTIONAL. AGENTS.md: "Currency travels
 * with every price. Summing a USD quote and a EUR quote produces a number that
 * means nothing and looks fine." `total` is in the account's own currency and
 * is therefore not summable across the list by a caller that ignores this
 * field — which is why the field is here rather than left to a lookup.
 */
export type AccountTotal = {
  accountId: string;
  name: string;
  currency: string;
  /** How many transactions, including none. */
  transactions: number;
  /** The signed sum, in `currency`. Zero for an account with no transactions. */
  total: number;
};

/* ---------------------------------------------------------------------------
   THE ROLLUP'S THREE READS.

   One month per row per axis, already converted into the reader's currency at
   the rate on each transaction's OWN date. `src/db/rollup.ts` folds them into
   `Period`s; everything dialect-sensitive is in the `.sql` files behind these
   three methods, and everything else is arithmetic over the rows below.

   WHY THREE QUERIES AND NOT ONE. Spending is grouped by category and read from
   the ALLOCATIONS view, so a split payment contributes one row per part. Income
   is grouped by institution, because that is the axis the `coversSources`
   shadowing needs, and is read from the transactions table rather than the view
   — measured, and recorded at length in `rollup.ts`: the view is a compound
   SELECT, so SQLite refuses to flatten it and the same query costs 2.7 ms
   against the table and 51.4 ms against the view. Payers are the same money as
   income on a different axis, which is cheaper to query again than to derive.

   AND WHY EVERY ONE OF THEM COUNTS WHAT IT COULD NOT CONVERT. `SUM` skips NULL,
   so a currency with no published rate on the day leaves a total as quietly as
   an unconverted one used to join it wrong — same failure, opposite direction,
   and the second is only better because it is smaller. A month that is short by
   a transaction has to be able to say so, which is what `unconverted` is for.
--------------------------------------------------------------------------- */

/**
 * One month's spending in one category, at one institution.
 *
 * `amount` IS THE CONVERTED FIGURE AND IT IS SIGNED POSITIVE. Spending is money
 * out, so the query negates it: a line of 2,000 is 2,000 spent. Summing raw
 * amounts is what put R$10,000 of Brazilian investing onto a euro chart as
 * €10,000, five times too big, with nothing on screen saying a currency had been
 * assumed.
 *
 * `amount` IS NULL WHEN EVERY ROW IN THE GROUP WAS UNCONVERTIBLE. The group
 * survives the `HAVING` on purpose, carrying only its `unconverted` count, so
 * the month can report that it is short. A month with no convertible activity
 * used to produce no rows at all and therefore vanish from the app, which reads
 * as a month in which nothing happened. Callers must skip a null rather than
 * coerce it — `0` would put a category on the chart with no figure in it, and
 * arithmetic on it produces NaN for the whole month.
 */
export type MonthlySpend = {
  /** `YYYY-MM`, from the transaction's own date. */
  month: string;
  /** The account's institution, or `other`. What `coversSources` shadows on. */
  institution: string;
  /**
   * The category's name, or a synthesised one.
   *
   * `Into <broker>` for an uncategorised transfer into a brokerage or a
   * pension, which is saving rather than spending and needs no rule to say so;
   * `Uncategorised` for everything else with no category. A category the reader
   * set always wins.
   */
  category: string;
  /** Null for a synthesised line, which has no category behind it. */
  categoryId: string | null;
  /** `fixed`, `invest` or `variable`. The savings rate is computed from it. */
  bucket: string;
  /** Trade rows carry signed buys minus sales, PER DAY; other rows carry spending. */
  amount: number | null;
  /** Rows in this group with no rate on their day, so `amount` is short by them. */
  unconverted: number;
  /** Of those, the rows that were money out: proof that a source's month was imported. */
  unconvertedDebits: number;
  /** Rows that were money in, converted or not. */
  refunds: number;
  /**
   * `YYYY-MM-DD` of a trade row; null on every other row. The switch window is a
   * distance between dates, so the rollup needs the day, not only the month.
   */
  day: string | null;
  /** Always zero: net sales are calculated after source coverage in the rollup. */
  netSales: number;
};

/**
 * One month's income at one institution.
 *
 * Grouped by institution and nothing finer, because that is what the aggregate
 * shadowing in `rollup.ts` matches on. `total` is null on the same terms as
 * `MonthlySpend.amount`, and for the same reason.
 */
export type MonthlyIncome = {
  month: string;
  institution: string;
  total: number | null;
  unconverted: number;
  /**
   * Broker Deposits left out of `total` — the owner moving own money, with no
   * bank leg to pair it with. Counted so the month can say how many, rather than
   * be quietly short by them.
   */
  brokerDeposits: number;
  /**
   * What those Deposits came to, converted: money that arrived at the broker, so
   * it is a figure and a direction, not only a count. Null when none could be
   * converted (or there were none).
   */
  brokerDepositsAmount: number | null;
};

/**
 * One month's money that moved to or from an account Khipu does not hold, at one
 * institution: the legs netting flagged `own_name`. Both figures are GROSS and
 * positive, in the base currency — a round trip counts in each, which is the point
 * (`./sql/own-transfers.sql`).
 */
export type OwnTransfer = {
  month: string;
  institution: string;
  inflow: number;
  outflow: number;
  /** Legs with no rate on their day, so the two figures are short by them. */
  unconverted: number;
};

/**
 * A month an institution has at least one row in, whatever the rows sum to
 * (`./sql/source-months.sql`). Coverage is read from these and not from the sums
 * above, because a month holding only a refund sums to nothing and was reported as
 * a month the bank never reached.
 */
export type SourceMonth = { institution: string; month: string };

/**
 * One month's income, by the Category it is filed under (khipu-private#420).
 *
 * The same credits `MonthlyIncome` counts, split on a different axis, so the
 * rows of one month sum to that month's total for the same institutions. A row
 * with no Category is the UNSORTED income; one whose Category is not in the
 * income Bucket is a credit the floor kept that the reader filed under a
 * spending Category (a refund). Both are kept as rows of their own, because
 * folding either into a stream would make the stream larger than what the
 * reader called it.
 */
export type MonthlyIncomeStream = {
  month: string;
  institution: string;
  /** Null for a credit with no Category. */
  categoryId: string | null;
  category: string | null;
  /** The Category's Bucket; null with it. */
  bucket: string | null;
  total: number | null;
  unconverted: number;
};

/**
 * One month's income broken down by who paid.
 *
 * The same money as `MonthlyIncome` on a different axis — the question the flow
 * chart is actually asked. A caller must not add the two together.
 *
 * `total` IS NULLABLE, WHICH THE PREVIOUS DECLARATION DENIED. It said
 * `total: number` while the loop reading it guarded with `r.total == null`, and
 * the guard was right: every row in a group can be in a currency with no rate.
 * Adding a null in makes that payer NaN, which the filter downstream drops
 * quietly, and takes the "payer not recorded" remainder for the whole month
 * with it — no error, one line missing, nothing to trace it to.
 */
export type MonthlyPayer = {
  month: string;
  institution: string;
  /** The counterparty, trimmed, or null when the statement carried none. */
  payer: string | null;
  description: string;
  /** An income-bucket category's name, where one is set. A better label than a payer. */
  category: string | null;
  total: number | null;
  unconverted: number;
};

/**
 * A category, with just enough of it to place a name in the tree.
 *
 * FOUR COLUMNS AND NO SUBQUERIES, rather than the settings table's shape. That
 * one runs three correlated counts per category to weigh its history, which is
 * a different question; this is only ever handed to `findByName`, which needs
 * enough of a row to satisfy `Nestable`.
 */
export type CategoryNode = {
  id: string;
  name: string;
  bucket: string;
  parentId: string | null;
};

/**
 * One budget, with the display name of the category it is set against.
 *
 * JOINED FOR THE NAME, KEYED ON THE ID. A period line matches on the id, so a
 * renamed category keeps its budget; the name is for the reader.
 */
export type BudgetLine = {
  categoryId: string;
  category: string;
  monthly: number;
};

/* ===========================================================================
   khipu-private#146 — THE IMPORT AND PRICE READS.

   WHY THESE SIX AND NOT THE OTHER TWENTY-ODD READS IN THOSE MODULES. khipu-private#146
   migrates `src/lib/sources/` and `src/lib/prices/`, and most of what they read
   is one table with no join and nothing derived — every holding this scope
   owns, every rule, the last close for a symbol. Those are repository reads and
   they went on `./holdings.ts`, `./rules.ts` and `./market.ts`, on the same
   dividing line `./users.ts` and `./meta.ts` already set: an aggregate
   repository carries its own single-table reads.

   WHAT LANDED HERE IS WHAT JOINS OR GROUPS, which is also exactly where
   ADR-0004 says the dialects disagree: "aggregates, joins, upserts, and
   anything that groups". Four of the six join `transactions` to `accounts` to
   ask a question about a SOURCE, and two group `transactions` to derive a
   position. Both of those shapes have a recorded trap against them — see
   `coin-positions.sql`.

   AN ACCOUNT SET IS BOUND AS ONE PARAMETER, AND THE TWO DIALECTS SPELL IT
   DIFFERENTLY. `securityMoves` takes a list of account ids, and a `.sql` file
   cannot hold a placeholder list whose length changes per call and still be a
   file `sqlc` can be pointed at — building `IN (?,?,?)` by hand would put query
   text back in TypeScript, which is the one thing this layer exists to avoid.
   So Postgres binds a text array and matches with `= ANY($2)`, and SQLite binds
   a JSON array and matches against `json_each`. Two idioms, one answer, which
   is what a port is for; the alternative was a mapping layer's worth of string
   building in both adapters.
=========================================================================== */

/**
 * One position a source reported, as the importer needs it to spot a change.
 *
 * THREE COLUMNS, BECAUSE THE QUESTION IS WHETHER A POSITION MOVED. `planImport`
 * shows the reader what an import would do to their depot, and the part people
 * actually need to see is the share count — holdings are replaced wholesale per
 * source, so an import can silently halve a position, and a correct price times
 * a wrong quantity looks entirely plausible on screen.
 *
 * `shares` IS NULLABLE AND SO IS `isin`. A holding entered by hand may have
 * neither; the caller keys on the ISIN where there is one and folds down to the
 * name where there is not, which is `enrichmentKey`'s rule one module along.
 */
export type SourceHolding = {
  name: string;
  isin: string | null;
  shares: number | null;
};

/**
 * One share movement stored against an account, in the order it happened.
 *
 * WHY THE IMPORTER READS THESE BACK AT ALL — the whole of khipu-private#83, and it is the
 * reason this read exists rather than the file being trusted. An adapter that
 * DERIVES positions can only speak for the rows it was given, so a partial
 * export reconstructs a smaller depot than the real one and the wholesale
 * replace makes that the new truth. Reading back from the database changes the
 * question from "what does this file say" to "what does everything known say",
 * which a partial export can only add to.
 *
 * `amount` IS HERE AND IS NOT REDUNDANT WITH `pricePerShare`. The case that
 * separates them is a partial transfer out: it moves shares with no cash, so
 * summing the amount column alone leaves the whole cost sitting on the fraction
 * that stayed behind. `src/lib/sources/positions.ts` owns that arithmetic and
 * is shared with the adapters, because two implementations of the same fold
 * WILL disagree and the disagreement looks like a position list either way.
 */
/** One account's delivery by one Route, as `Reporting.routeSpans` reads it (#84). */
export type RouteSpanRow = {
  accountId: string;
  /** The account's Source id, for resolving a NULL `route`. */
  institution: string | null;
  route: RowRoute | null;
  /** `YYYY-MM-DD`, the first and last day this Route delivered a row. */
  first: string;
  last: string;
  /** Epoch seconds: when this Route's first row on the account was imported. */
  arrived: number;
  rows: number;
};

/** One account's movements delivered by one stored Route on one day, as `Reporting.routeDays` reads them (#85). */
export type RouteDayRow = {
  accountId: string;
  /** The account's Source id, for resolving a NULL `route` as `RouteSpanRow` does. */
  institution: string | null;
  route: RowRoute | null;
  /** `YYYY-MM-DD`. */
  date: string;
  rows: number;
  /** The signed sum of the day's amounts. */
  total: number;
  /** How many of the day's rows an adapter or a Rule flagged internal (#86, ADR-0016 condition 3). */
  internal: number;
};

/* --- review fixes --- */
/**
 * The first day one account's rows by one stored Route carried a country, and the first
 * day they carried what a foreign payment charged, as `Reporting.recordingSince` reads
 * them. Null when no row ever did. Wrapped's travel card asks it, over all history: a
 * Source whose adapter can record a country did not do so for rows imported before it
 * was read, so "can record" is not "recorded all year".
 */
export type RecordingSinceRow = {
  accountId: string;
  /** The account's Source id, for resolving a NULL `route` as `RouteSpanRow` does. */
  institution: string | null;
  route: RowRoute | null;
  /** `YYYY-MM-DD` of the earliest row with a `country`, or null. */
  country: string | null;
  /** `YYYY-MM-DD` of the earliest row with an `original_currency`, or null. */
  originalAmount: string | null;
};
/* --- end review fixes --- */

export type SecurityMove = {
  securityId: string;
  accountId: string;
  /** The day it happened: a provider split restates only what came BEFORE it. */
  date: string;
  quantity: number;
  pricePerShare: number | null;
  amount: number;
  /**
   * What the row is called, for ONE reader: the fold tells the two legs of an ISIN
   * change from every other transfer by how the adapter worded them, and pairs them
   * so the old identifier's cost follows the shares (`isinChangeLeg`). The
   * importer-owned description is the only place that fact is stored.
   */
  description: string;
};

/**
 * A transaction a crypto trade could already be represented by.
 *
 * FOUR COLUMNS AND DELIBERATELY NOT THE DESCRIPTION. `reconcile.ts` matches a
 * trade to a debit on date, amount and currency and nothing else, because the
 * bank's wording for a card payment to an exchange carries no information about
 * which coin it bought. A description in the row would invite a match on it.
 */
export type MatchCandidate = {
  id: number;
  date: string;
  /** Signed. Money out is negative. */
  amount: number;
  currency: string;
};

/**
 * One coin position, derived from every crypto transaction there is.
 *
 * DERIVED AND NEVER ACCUMULATED, which is what makes the crypto import
 * idempotent at all: summed from the transactions, so a re-import cannot double
 * a position and a refused row cannot leave one claiming coins nobody bought.
 * Holdings are a snapshot everywhere else in this app and they are a snapshot
 * here too.
 *
 * `cost` IS POSITIVE AND IS `SUM(-amount)`. A purchase is money out, so the
 * amounts are negative; a cost basis is not.
 */
export type CoinPosition = {
  /** `coin:BTC`. Namespaced, because crypto has no ISIN. */
  securityId: string;
  quantity: number;
  cost: number;
};

/**
 * An instrument that was TRADED, whether or not it is still held.
 *
 * EASY TO FORGET, AND THE VALUE CURVE IS WRONG WITHOUT IT: a position bought in
 * 2021 and sold in 2024 contributed real value for three years, and omitting it
 * makes the portfolio look smaller than it was for exactly that window. A
 * closed position has no holding row, so it can only come from the trade
 * history.
 *
 * `name` IS THE BEST AVAILABLE AND MAY BE THE KEY ITSELF. A transaction row
 * carries no instrument name, only the counterparty the statement happened to
 * print, so the query takes that where there is one and falls back to the
 * identifier. Falling back to the identifier is honest — it is what the row
 * actually says.
 */
export type TradedSecurity = {
  id: string;
  name: string;
};

/* ===========================================================================
   wip/147-portfolio — PERFORMANCE, DIVIDENDS, SIGNALS AND ONBOARDING.

   Five reads migrated off `scope.db.$client.prepare` in `src/lib/performance.ts`,
   `src/lib/dividends.ts`, `src/lib/signals.ts` and `src/lib/onboarding.ts`. Every
   one of them is a filter or a group over `transactions` or `transaction_allocations`
   — nothing here walks a tree or resolves a listing, which is why none of them
   needed the machinery khipu-private#145 and khipu-private#146 added. What a plain `HoldingStore.list()` or
   `Securities.list()` already answers is NOT here twice: `src/lib/performance.ts`
   reads the holdings and securities tables through those repositories directly,
   because a second query answering a question an existing single-table read
   already answers is the drift ADR-0004 exists to stop.
=========================================================================== */

/* --- #47 ---
 * One row of capital income or of the Tax at source taken from it, for a Tax
 * pack (`../storage/sqlite/sql/tax-income.sql`). Unconverted and unsummed: the
 * pack pairs each tax with the payment it names and converts at the row's date.
 */
export type TaxIncomeRow = {
  id: number;
  accountId: string;
  externalId: string;
  date: string;
  amount: number;
  currency: string;
  description: string;
  /** The Security it was paid on, when the Source named one. */
  paidOn: string | null;
  /** For a tax row, the payment it was taken from (its external id, same account). */
  taxOf: string | null;
  taxCountry: string | null;
  kind: "dividend" | "interest" | "tax";
};
/* --- end #47 --- */

/**
 * One trade: a transaction that moved a security. `src/lib/performance.ts`
 * restates the quantity for splits and resolves the traded symbol itself, from
 * `PriceSplits.list()` and `Securities.list()` — both already shared reads —
 * rather than this row carrying either, which is what the query it replaced did
 * with a `LEFT JOIN securities`. Two shared, unscoped tables have no business
 * inside a query that is scoped to one user by its very first predicate.
 */
export type SecurityTrade = {
  date: string;
  securityId: string;
  accountId: string;
  /** Signed: positive on a buy, negative on a sell. */
  quantity: number;
  amount: number;
  currency: string;
  /**
   * The row's description and price, for one question only: is this a Reward,
   * and what did it cost? `lib/rewards.ts` § rewardBasis is the only reader —
   * a reward's leading word is how the stored row says what it is, and its
   * price on arrival is its basis (`GLOSSARY.md` § Reward). Without them the
   * Realised ledger refused every reward as an acquisition that cost nothing.
   */
  description: string;
  pricePerShare: number | null;
  /** What kind of share movement the source said this was; null when it did not. */
  movement: ShareMovement | null;
};

/**
 * One day's dividend and interest receipts, in one currency, before conversion.
 *
 * DIVIDENDS ARE SIGNED AND NET OF THEIR WITHHELD TAX (a reversal or a Degiro tax
 * line is a negative, a refund a positive); INTEREST IS POSITIVE-ONLY. See
 * `./sql/performance-income.sql`.
 *
 * GROUPED BY REAL COLUMNS, NOT ALIASES — `date` and `currency` are `transactions`'
 * own columns, so neither the `HAVING`-resolves-to-the-source-column trap nor the
 * `GROUP BY`-prefers-an-input-column one (AGENTS.md § Traps → Persistence) has
 * anything to bind to but the column already meant. `src/lib/performance.ts` §
 * loadIncome converts each group into the base currency at its own date; this row
 * is the group, before that conversion.
 */
export type PerformanceIncome = {
  date: string;
  currency: string;
  amount: number;
};

/**
 * One dividend, NET PER PAYER-DAY AND CURRENCY, as `src/lib/dividends.ts` groups it by
 * payer.
 *
 * SIGNED, AND NET OF THE TAX WITHHELD ON IT. A row is the sum of a payer's dividend
 * rows and their "Dividend tax withheld" rows for one day, so a reversal cancels
 * what it reverses and a bulk restatement (credit, reversal, re-credit at other
 * amounts over two days) lands at what was actually paid. It can therefore be zero
 * or NEGATIVE; `computeDividends` takes rhythm from the positive days only and keeps
 * the sign in the totals. `./sql/dividend-payments.sql` holds the predicate.
 *
 * CURRENCY IS HERE, unlike the first version of this row: `computeDividends` now
 * converts each row at its own date with `toBase`, as `performance.ts` does for the
 * return. It used to sum `amount` across whatever currencies the payers happened
 * to be in, which a Degiro USD dividend turned into a euro figure of the same size.
 */
export type DividendPaymentRow = {
  date: string;
  amount: number;
  payer: string;
  description: string;
  currency: string;
  /**
   * The instrument that paid, in the key trades and holdings are filed under;
   * null when no row of the payer-day names one. "Still held" is decided on it,
   * never on the payer's name.
   */
  securityId: string | null;
};

/**
 * How much of a scope's spending has no category, against how much there is.
 *
 * ONE READ FOR TWO CALLERS, on the pattern `./reporting.ts` already argues for
 * `categorySpend`. `src/lib/onboarding.ts` wants `spendRows` and `uncategorised`
 * to compute a completion fraction; `src/lib/signals.ts` wants `uncategorised`
 * and `uncategorisedAmount` to word a warning. Both read the same predicate over
 * `transaction_allocations`, and two hand-written copies of it are exactly the
 * kind of drift this port exists to stop — they had already begun to: onboarding's
 * copy counted rows, signals' summed `ABS(amount)` alongside its own count of the
 * SAME rows.
 */
export type UncategorisedSpend = {
  /** Every outgoing allocation, categorised or not. */
  spendRows: number;
  /** The subset with no category. */
  uncategorised: number;
  /** `SUM(ABS(amount))` over that subset. */
  uncategorisedAmount: number;
};

/* ===========================================================================
   khipu-private#145: EQUITY, CATEGORIES, RULES AND THE TRANSACTION LIST.

   Nine reads, and they divide into three kinds. The settings table and the
   equity screens want a row with counts hung off it, which is a join and a
   `count(*)` — so every one of those counts is `::int` on Postgres, for the
   reason the header gives at length. The budget figures want money grouped by
   month and converted at each row's own date, which is `./monthly-spend.sql`'s
   shape one axis narrower. And the transaction list wants a WALK over the
   category tree, which is the only genuinely new thing on this port.
=========================================================================== */

/**
 * A category with the weight of history behind it.
 *
 * NOT `CategoryNode`, AND THE DIFFERENCE IS THREE CORRELATED COUNTS. That one
 * is four columns handed to `findByName` so a hand-typed month can place a name
 * in the tree. This one backs the settings table, every delete preview and every
 * merge preview, and the counts are what those previews are FOR: "12
 * transactions and 4 rules move to Fees" is the sentence, and a category whose
 * history is invisible is one a reader deletes without knowing what they lost.
 * AGENTS.md records the failure — deleting a category used to cascade into
 * `rules` and take twelve approved patterns with it, silently.
 *
 * `transactions` COUNTS THROUGH THE ALLOCATIONS VIEW AND NOT THE TABLE. A
 * category used only as one half of a split still has history, and reading
 * `transactions.category_id` would say it had none — so the preview would
 * under-report what a merge moves, which is the direction a destructive warning
 * must not err in. `src/db/allocations.ts` argues why the view exists at all.
 *
 * `budget` IS NULL FOR A CATEGORY WITH NONE, AND NOT ZERO. Zero is a budget of
 * nothing, which `setBudget` deliberately refuses to store; null is "no budget
 * set", and `isCapped` in `src/lib/budget-limits.ts` is the one place the two
 * are told apart.
 */
export type CategoryRecord = {
  id: string;
  /** The match key. Unique per `(user, parent)`; see `../categories.ts`. */
  slug: string;
  name: string;
  bucket: string;
  parentId: string | null;
  sortOrder: number;
  /** Allocations filed here, so a split's part counts. */
  transactions: number;
  rules: number;
  /**
   * The monthly cap, or null.
   *
   * NAMED `budget` AND NOT `monthly`, WHICH `BudgetLine` ABOVE CALLS IT. That
   * one is a budget with a category's name attached; this is a category with a
   * budget attached, and `Limited` in `src/lib/budget-limits.ts` — the one
   * predicate that tells a cap from a sub-limit, shared between the server's
   * total and the client's indent — asks for `budget`. Renaming it here would
   * mean either changing that shared type or introducing the mapping layer this
   * port refuses.
   */
  budget: number | null;
};

/**
 * One month's spending in one category, converted, before anything rolls up.
 *
 * THE SAME MONEY AS `MonthlySpend` ON A NARROWER AXIS, and it is a second query
 * rather than a fold of the first for two reasons. It is grouped by category
 * only — no institution — because a budget is not per bank; and it excludes an
 * income-bucket category outright rather than by the rollup's `coalesce`,
 * because a salary is not a cost to budget and its sign would make every
 * statistic here negative.
 *
 * `spent` IS SIGNED POSITIVE AND IS NEVER NULL, which is the one place this
 * differs from `MonthlySpend.amount` and is a KNOWN LIMITATION rather than a
 * better answer. The `HAVING` keeps only groups that spent something, so a
 * category whose every row was in a currency with no published rate on the day
 * produces no row at all and is simply absent from the budget figures — where
 * the rollup keeps such a group alive carrying an `unconverted` count so the
 * month can say it is short. Closing that gap means a second figure on every
 * budget screen and is not this batch's change; what is asserted here is that
 * the two adapters are absent in the same way.
 */
export type CategoryMonth = {
  categoryId: string;
  name: string;
  /** `fixed`, `invest` or `variable`. Never `income`; see above. */
  bucket: string;
  /** `YYYY-MM`, from the transaction's own date. */
  month: string;
  spent: number;
};

/**
 * One complete month's earnings, converted into the reader's currency.
 *
 * THE FLOOR IS COMPARED AFTER CONVERSION, which is the whole point of it being
 * a parameter — `./reporting.ts` § monthlyIncome argues it in full, and this is
 * the same claim one axis narrower: 600 units at six to the euro is €100, which
 * is not a salary and cleared a floor meant to catch one.
 *
 * `total` IS NOT NULL HERE, on the same terms and with the same limitation as
 * `CategoryMonth.spent`. A month whose every credit was unconvertible is absent
 * rather than present-and-short.
 */
export type IncomeMonth = {
  month: string;
  total: number;
};

/**
 * An employer, with how many grants sit under it.
 *
 * COUNTED IN SQL RATHER THAN BY THE LENGTH OF A FILTERED LIST, because the two
 * callers want different things: the picker wants the names and the removal
 * sentence wants the count, and reading every grant to produce a number is work
 * that grows with a reader's career for no reason.
 *
 * IT EXTENDS `StoredEmployer` RATHER THAN RESTATING FIFTEEN COLUMNS. The read
 * returns the employer row plus one derived figure, and writing the columns out
 * again would be a second declaration to keep in step with `../equity.ts` and
 * with two schemas — which is the drift `row-shapes.test.ts` exists to catch and
 * would not catch here, because both copies would be hand-written.
 */
export type EmployerRecord = StoredEmployer & {
  /** How many grants. Zero for a company recorded and not yet granted from. */
  grants: number;
};

/**
 * A grant, with the two facts that live on its employer.
 *
 * `employer` AND `leftOn` ARE JOINED IN RATHER THAN LEFT TO THE CALLER. Every
 * surface that shows a grant shows whose it is, so a read model that made the
 * caller join would have two shapes. And `leftOn` is the one that matters:
 * `vestingOf` in `src/lib/equity.ts` is pure and takes a grant, so the leaving
 * date has to travel WITH the grant — while it is stored once, on the company,
 * which is the only place it can be true. A four-year schedule left after two
 * went on vesting in this app for the two years the reader was not there, and a
 * half-vested award read as nearly whole.
 */
export type GrantRecord = StoredGrant & {
  employer: string;
  /** From the employer. `YYYY-MM-DD`, or null while still there. */
  leftOn: string | null;
};

/**
 * What the transaction list is filtering on, as the port receives it.
 *
 * EVERY FIELD IS BOUND AND NOTHING IS CONCATENATED, which is the change khipu-private#145
 * makes to this page rather than a restatement of how it already worked. The
 * clause used to be built by pushing strings onto an array and joining them,
 * with the category subtree expanded into `IN (?, ?, ?)` — so the SQL text
 * differed per request and could not be a `.sql` file at all. Each predicate is
 * now `(the parameter is absent OR the predicate)`, and the subtree is a
 * recursive CTE rather than a list the caller computed. ADR-0004 wants these
 * queries to be files `sqlc` can be pointed at; a query assembled at runtime is
 * not one.
 *
 * NULL MEANS "DO NOT FILTER ON THIS" AND IS NOT A VALUE TO MATCH. There is no
 * column here whose null is meaningful to search for, so the two readings cannot
 * collide — except for `categoryId`, which is why the next paragraph exists.
 *
 * `categoryId: "none"` IS A PREDICATE WEARING AN ID'S CLOTHES. It means
 * "genuinely unfiled" and must NOT reach the tree walk: looking it up would make
 * the answer depend on whether a category happened to be called that, and it has
 * no parent and no children by construction. Both `.sql` files spell the branch
 * out for that reason rather than relying on the walk returning nothing.
 */
export type TransactionQuery = {
  /** Which tab. `uncategorised` and `internal` are predicates, not sorts. */
  view: "all" | "uncategorised" | "internal";
  /** Free text over description AND counterparty. Null for no text filter. */
  q: string | null;
  /** A category id, `"none"`, or null. A parent means its whole subtree. */
  categoryId: string | null;
  accountId: string | null;
  /** Inclusive ISO dates. */
  from: string | null;
  to: string | null;
  direction: "in" | "out" | null;
  /** `dividend` is an inflow attached to a security — neither income nor a trade. */
  kind: "dividend" | null;
  /**
   * The Bucket of the transaction's own Category (a Subcategory carries a copy of
   * its parent's). A transaction with no Category, or a split one whose parts
   * carry the Categories, has no Bucket and matches none — the same reading the
   * category filter gives it. Null for no filter.
   */
  bucket: "fixed" | "invest" | "variable" | "income" | null;
};

/**
 * Where a keyset page resumes: strictly AFTER this row in the list's order
 * (`date` desc, `id` desc). Both columns are NOT NULL, which is why the SQL needs no
 * `coalesce`; a nullable key added later must be `coalesce`d on both sides,
 * because NULLs sort first on SQLite and last on Postgres.
 */
export type TransactionAfter = { date: string; id: number };

/**
 * What one currency's worth of a filtered set comes to, and how many rows.
 *
 * THE COUNT AND THE MONEY COME FROM ONE QUERY, AND THAT IS THE POINT. The page
 * header says "1,635 matches" and the footer prints a total; they used to be two
 * statements, and before that the footer summed the fifty rows it happened to be
 * rendering. AGENTS.md § A paginated table: "Table totals belong to the FILTERED
 * set, never the visible page." One grouped read makes the total the SUM of
 * these counts, so the two figures cannot describe different sets even in
 * principle — where two statements could, the day somebody changed one clause.
 *
 * GROUPED BY CURRENCY AND NEVER SUMMED ACROSS IT, because a single figure across
 * currencies is the 1:1 assumption that put R$10,000 on the cashflow chart as
 * €10,000. One entry is a total the footer can print; more than one is a fact it
 * has to report instead. Deliberately not converted: the FX table has no
 * business in the browser, and these rows each already carry their own currency.
 */
export type CurrencyMatch = {
  currency: string;
  /** Rows in this currency. `::int` on Postgres — see the header. */
  transactions: number;
  /** The signed sum, in `currency`. */
  amount: number;
};

/**
 * One row of the transaction list, as the page renders it.
 *
 * THE THREE FLAGS ARE BOOLEANS, WHICH COSTS A COERCION ON SQLITE AND IS STILL
 * THE RIGHT SHAPE. `is_internal`, `manual_category` and `is_manual` are
 * `integer` on SQLite and real `boolean` on Postgres, and SQL on SQLite cannot
 * produce a boolean at all — so the port has to choose, and every WRITE
 * repository has already chosen: `Transaction.isInternal` is a boolean, because
 * Drizzle's `integer(…, { mode: "boolean" })` coerces it inside the adapter.
 * Declaring `0 | 1` here would make this the one row in the domain that reports
 * a SQLite storage artifact, and would put a `::int` on the Postgres column to
 * make a real boolean look like one. `../../storage/sqlite/reporting.ts` carries
 * the coercion and the argument for why it is not the mapping layer that file
 * otherwise refuses.
 */
export type TransactionRecord = {
  id: number;
  date: string;
  amount: number;
  currency: string;
  description: string;
  counterparty: string | null;
  categoryId: string | null;
  accountId: string;
  isInternal: boolean;
  /** A human chose this category, so no rule may overwrite it. */
  manualCategory: boolean;
  isManual: boolean;
  note: string | null;
  subscriptionId: number | null;
  /** #150: ISO 3166-1 alpha-2, only where the Source stated where it was paid. */
  country: string | null;
  /** #151: what a foreign payment charged, signed as `amount`, in `originalCurrency`. Both or neither. */
  originalAmount: number | null;
  originalCurrency: string | null;
};

/**
 * The three tab counts, each a real `COUNT` rather than the length of a window.
 *
 * THEY IGNORE EVERY OTHER FILTER ON PURPOSE. A tab is a place to go, and a count
 * that changed as the reader typed in the search box would be a count of
 * something its own label does not describe. That is why this is a separate read
 * taking no `TransactionQuery` at all rather than the same query run three times
 * — the signature is what makes the independence unwritable-around.
 */
export type ViewCounts = {
  all: number;
  uncategorised: number;
  internal: number;
};

/**
 * The earliest and latest date across this scope's whole transaction history,
 * or both null when nothing has been imported yet. khipu-private#148.
 *
 * A BARE COUNT IS NOT A FACT ABOUT ANYTHING. AGENTS.md's own words for this
 * page: "10,000" could be a month or a decade. The hero above the transactions
 * list names the count's window rather than leaving a reader to guess it, and
 * this is the one read that answers what the window is.
 *
 * BOTH NULL TOGETHER, RATHER THAN A MISSING ROW OR A THROW. `min`/`max` with no
 * matching rows returns `NULL` on both dialects — there is no distinguishing
 * "we could not tell" from "there is nothing here" for a query this simple, and
 * for THIS figure there does not need to be: an account with no transactions
 * yet is a fact the page states in words ("Nothing imported yet"), not a gap in
 * data next to a number that looks withheld.
 */
export type TransactionSpan = {
  first: string | null;
  last: string | null;
};

/**
 * How many parts one split transaction divides into. khipu-private#148.
 *
 * ONE ROW PER TRANSACTION THAT HAS BEEN SPLIT, NOT ONE PER ROW IN THE WHOLE
 * HISTORY — a transaction with no splits has no row here at all, which is what
 * lets a caller build a lookup map and treat an absent key as "not split"
 * rather than as zero parts. `transaction-view-counts.sql`'s own
 * `not exists` draws the identical distinction for the uncategorised count: a
 * split transaction's own `category_id` is null, and without that predicate
 * every split payment reads as uncategorised even though the parts carry the
 * categories.
 */
export type TransactionSplitCount = {
  transactionId: number;
  parts: number;
};

/**
 * What one unconfirmed model Rule has filed in one currency (khipu-private#418). Never summed
 * across currencies: a total across them means nothing.
 */
export type ModelRuleFiling = {
  ruleId: number;
  currency: string;
  count: number;
  total: number;
};

/**
 * One merchant's slice of the Needs review queue (khipu-private#414).
 *
 * `merchantKey` is the merchant trimmed and lowered, which is what groups two
 * spellings and what a settle names; `merchant` is a display spelling. One group
 * per (merchant, currency), because a total across currencies means nothing.
 * `groupCount` repeats on every row: the number of groups before the window.
 */
export type ReviewGroup = {
  merchantKey: string;
  merchant: string;
  currency: string;
  count: number;
  first: string;
  last: string;
  total: number;
  groupCount: number;
};

/**
 * An inflow nothing has claimed, for the equity link picker.
 *
 * UNCLAIMED ONLY, so the picker cannot offer a deposit another payout or a
 * property has already taken — refusing it on save while offering it two clicks
 * earlier is a form that wastes the reader's time to enforce a rule it knew
 * about. Read from the allocations view, so the claim is the derived one rather
 * than a second copy of the rule.
 *
 * `currency` COMES FROM THE PARENT TRANSACTION BECAUSE THE VIEW CARRIES ONE TOO
 * and they are the same value — the view projects `t.currency` onto every part.
 * It is joined rather than taken off the view because the picker has to say
 * which money it is offering, and a reader of this query should be able to see
 * that the answer came from the row that owns it.
 */
export type UnclaimedInflow = {
  id: number;
  date: string;
  amount: number;
  currency: string;
  /** The counterparty or the description, whichever the statement carried. */
  description: string;
};

/* ---------------------------------------------------------------------------
   THE FOUR READS OVER `transaction_allocations` THAT PROPERTY NEEDS (khipu-private#144).

   WHY THESE ARE REPORTS AND THE PROPERTY TABLES ARE A REPOSITORY. The property
   aggregate — the record, its costs, instalments and valuations — is read whole
   and folded in memory, because every one of those tables is bounded by human
   effort and `src/domain/property.ts` argues that at length. Not one of these
   four is. They all read the allocations view, which is one row per split part
   of every transaction ever imported, and it grows with the history — AGENTS.md
   § "A paginated table is paginated by the DATABASE" is decided by growth, and
   this is the side of that line where SQL does the work.

   AND EVERY ONE OF THEM IS A QUESTION NO AGGREGATE CAN ANSWER. "Which property
   claimed this payment" is derived in the VIEW from the cost, instalment and
   loan-event rows — `src/db/allocations.ts` puts it there precisely so that
   deleting a cost releases the transaction with no second write to forget. A
   `PropertyWrites.claimedCount()` would have to reimplement that derivation
   against the tables it derives from, which is the second source of truth the
   view exists to prevent.
--------------------------------------------------------------------------- */

/**
 * How many transactions one claimant has taken as its own.
 *
 * `transactions` IS A COUNT AND THEREFORE A CAST ON POSTGRES — see the block at
 * the top of this file. It is `count(distinct transaction_id)`, which is
 * `bigint` there, and `pg` hands a `bigint` back as a string.
 *
 * DISTINCT BECAUSE ONE TRANSACTION CAN BE CLAIMED TWICE. A German notary
 * invoice split into an acquisition line and a financing line is two
 * allocations of one payment, and both may be costs of the same property. The
 * figure exists to explain an exclusion the reader saw happen once, so it
 * counts payments rather than rows.
 */
export type ClaimCount = {
  /**
   * The claimant's own id, whose TABLE depends on the kind that was asked for.
   *
   * `src/db/allocations.ts` is explicit that "reading the id WITHOUT the kind is
   * the one thing that is always wrong: the ids come from different tables and
   * nothing about a bare integer says which." So the kind is a parameter of the
   * read and this field means "a row in whichever table that kind names".
   */
  claimantId: number;
  transactions: number;
};

/**
 * One allocation, with enough of it to describe a charge to a reader.
 *
 * ONE TYPE FOR TWO READS, because the two questions differ only in which rows
 * they return. `unclaimedAllocations` offers charges nothing has taken;
 * `allocationsById` re-describes charges the reader has already refused, which
 * deliberately does NOT re-apply the unclaimed test — a dismissed charge that
 * has since been claimed by something else must still be listed, or the reader
 * cannot find the decision to change it.
 *
 * `splitId` IS THE ALLOCATION AND NULL MEANS THE WHOLE TRANSACTION. That is the
 * view's own shape: a transaction with no splits is its own single allocation,
 * with `allocation_id` null. `proposalKey` in `src/lib/property/index.ts` is
 * built from the pair, which is why both are on the row.
 */
export type ChargeAllocation = {
  transactionId: number;
  splitId: number | null;
  date: string;
  /** Signed as stored: negative is money out. */
  amount: number;
  description: string | null;
  counterparty: string | null;
};

/**
 * A charge no other part of the app has claimed, with its parent's currency.
 *
 * `currency` COMES FROM THE PARENT TRANSACTION AND THE VIEW'S OWN COLUMN IS NOT
 * USED. The view does carry one — it was added so the rollup would stop summing
 * reais into a euro total — and this read joins `transactions` for it anyway,
 * because the detector keys a series on the currency and the join is what makes
 * the `subscription_id` test below possible in the same statement.
 *
 * WIDER THAN `ChargeAllocation` AND NOT A SUPERSET BY ACCIDENT. The series
 * detector needs the account and the category to tell two rhythms apart, and
 * the payment matcher needs only four of these fields — it is handed the four
 * explicitly rather than the whole row, so that nothing a screen serialises
 * grows by a column added here.
 */
export type SpareCharge = {
  /** The TRANSACTION's id, not the allocation's. See the method's note. */
  id: number;
  date: string;
  amount: number;
  currency: string;
  description: string | null;
  counterparty: string | null;
  categoryId: string | null;
  accountId: string;
};

/* --- wip/147-jobs --- */
/** What `Reporting.importSummary` answers. See that method's comment. */
export type ImportSummary = {
  /** Statements imported, ever. `0` on a first run — the honest mark. */
  statements: number;
  /** Unix seconds of the newest Statement import, or null for none. */
  lastStatement: number | null;
};
/* --- end wip/147-jobs --- */

/* === wip/147-subs: the subscription charge reads =========================
   THREE READS OVER `transactions` AND `transaction_allocations`, NONE OF THEM
   TOUCHING THE `subscriptions` TABLE ITSELF — `src/domain/subscriptions.ts`
   argues why that table's own rows are a repository method instead. These are
   here on the same test `./property.ts` states for its own split: the row
   count these three read from grows with the transaction history, so they are
   bounded in SQL rather than folded into memory the way `subscriptions.list()`
   safely can be.

   `SubscriptionCharge` IS `src/lib/subscriptions/detect.ts`'s `ChargeRow`, BY
   NAME. The domain layer imports nothing outside itself, so it cannot import
   that type and re-export it — `./equity.ts` sets the same precedent for
   `StoredEmployer`/`EmployerRecord`. Declared identically here rather than as a
   subset, because the detector groups and sorts on every field and a port that
   trimmed one would make the adapter's row fail to satisfy the caller silently,
   as a type error two files away from the mismatch. */
export type SubscriptionCharge = {
  id: number;
  date: string;
  /** Signed as stored: negative is money out. */
  amount: number;
  currency: string;
  description: string;
  counterparty: string | null;
  categoryId: string | null;
  accountId: string;
};

/** The narrower row the manual attach picker shows — no category, no account,
 * because the picker offers a charge to attach rather than a rhythm to judge. */
export type UnattachedCharge = {
  id: number;
  date: string;
  amount: number;
  currency: string;
  description: string;
  counterparty: string | null;
};
/* === end wip/147-subs ===================================================== */

/* ===========================================================================
   khipu-private#147 — ACCOUNTS, BALANCES AND THE READ MODEL.

   FIVE READS, AND EACH ONE REPLACES A RAW `$client.prepare` OR A BULK SELECT
   this ticket found in `src/lib/accounts.ts`, `src/lib/balances.ts` and
   `src/db/queries.ts`. None of them is a repository read: every one joins,
   aggregates over a set of accounts, or picks the newest row per account —
   ADR-0004's own line for what belongs here rather than on `./accounts.ts`.
=========================================================================== */

/**
 * One account, with everything `/accounts` computes about it in a join.
 *
 * ONE QUERY FOR THE WHOLE LIST, replacing five correlated subqueries a caller
 * used to fold together by hand with `scope.db.$client.prepare`. What is NOT
 * here is the derived balance and the FX conversion — `src/lib/accounts.ts`
 * layers `derivedBalances` and `convert` on top of this row, because neither
 * is a fact the database can answer: a derived balance is arithmetic over a
 * different set of transactions than this query joins, and a converted
 * figure depends on a rate table read once for the whole list rather than
 * once per row.
 */
export type AccountOverviewRow = {
  id: string;
  name: string;
  kind: string;
  currency: string;
  institution: string | null;
  externalId: string | null;
  sourceKey: string | null;
  /** The reader's share of the account for tax forms (#47); null is the default. */
  ownershipShare: number | null;
  /** `::int` on Postgres — see the header on `count(*)`. */
  transactions: number;
  /** The newest transaction's date, or null for an account with none. */
  lastActivity: string | null;
  /**
   * The newest REPORTED balance, or null when the source states none.
   *
   * NEVER THE DERIVED FIGURE. `lib/balances.ts` sums transactions for a
   * source that reports no balance at all, and that arithmetic reads a
   * different set of rows than this query does — a reported row always wins
   * where one exists, and where none does this is null and the caller
   * decides what, if anything, to derive.
   */
  balance: number | null;
  balanceAsOf: string | null;
  /** Unix seconds of the most recent import naming this account or its institution. */
  lastImport: number | null;
  lastImportFile: string | null;
};

/**
 * What a Source's freshness needs of an account, and nothing more (#113 review).
 *
 * The frame's stale count runs on EVERY route, and `accountOverview` is five correlated
 * subqueries per account (a count, a newest day, a balance and its date, two import lookups) of
 * which freshness reads one. This is the newest day, the institution and the source key: the
 * three things `freshnessAccount` maps.
 */
export type AccountActivityRow = {
  id: string;
  /** The account's own name, for the command palette (#112); a row names it with its institution. */
  name: string;
  institution: string | null;
  sourceKey: string | null;
  /** The newest transaction's date, or null for an account with none. */
  lastActivity: string | null;
};

/** What deleting one account would take with it. */
export type AccountCounts = {
  transactions: number;
  balances: number;
  holdings: number;
};

/**
 * The newest REPORTED balance for every account this scope has one for.
 *
 * ONE ROW PER ACCOUNT, NOT THE WHOLE `balances` TABLE. `src/db/queries.ts`
 * used to read every balance ever recorded — one row per account per sync —
 * and reduce it to a map of the latest in TypeScript, ordering by date first
 * so the last write in the loop was the newest. This is the same answer,
 * computed by the database instead of walked in a loop that grows with every
 * future sync.
 */
export type LatestBalance = {
  accountId: string;
  /** `YYYY-MM-DD`, the day the source observed it — never today's date. */
  date: string;
  balance: number;
};

/**
 * One credit into an account, for a Goal's Pace.
 *
 * ONE ROW PER CREDIT AND NOT A SUM, because telling a single large credit from
 * a repeating one is the point and is lost by adding two rows. `baseAmount` is
 * null when no rate exists for the day — never a 1:1 fallback.
 */
export type FundingCredit = {
  accountId: string;
  date: string;
  amount: number;
  currency: string;
  baseAmount: number | null;
  counterparty: string | null;
  description: string;
  peerAccountId: string | null;
};

/**
 * One day a set of accounts moved, summed and counted.
 *
 * WHAT `reachesTheOpening` IN `lib/balances.ts` WALKS. Grouped by date and
 * nothing finer, because a transaction carries a date and no time — two rows
 * sharing one have no order to sum in, so the grain is the day rather than
 * the row.
 */
export type DailyNet = {
  date: string;
  /**
   * The signed sum for the day, in whatever currency the caller already
   * confirmed is the only one — see `transactionCurrencies` below.
   */
  net: number;
  /** Rows summed into `net`. `::int` on Postgres. */
  n: number;
};

/* --- wip/147-ai-goals -------------------------------------------------------
   THREE READS FOR THE AI MODULES AND ONE FOR GOALS' SPEND METER.

   `aiSpend` IS A `COUNT` AND A `SUM` OVER ONE SCOPE'S `ai_calls`, so it carries
   the same trap as `counts()` above: `count(*)` is `bigint` on Postgres and
   `pg` returns a `bigint` as a STRING, so the cast is `::int` in the query and
   not a `Number()` here. `costUsd` itself needs no cast — it is `real` against
   `double precision`, which both drivers already return as a number, the same
   as every other money figure ADR-0004 kept off `numeric`.

   `uncategorisedTransactions` AND `transactionText` ARE NARROW PROJECTIONS FOR
   `src/app/ai/actions.ts`, not a general transaction filter. Three of its flows
   group the uncategorised, non-internal tail by merchant to ask a model about
   it; one validates a model's proposal against the WHOLE corpus of counterparty
   and description text. Both are read-only questions specific to what the AI
   modules ask, which is why they are here rather than a widening of
   `TransactionWrites.list()` — that method is `./transactions.ts`'s own
   single-table CRUD read, and a filter only the AI flows use does not belong on
   the aggregate every other caller reaches for a plain list.
----------------------------------------------------------------------------- */

/** What this scope has spent on model calls. */
export type AiSpend = {
  /** `::int` on Postgres — see the header. */
  calls: number;
  totalUsd: number;
  /** Prompt tokens served from the provider's cache, summed. `::int` on Postgres. */
  cachedTokens: number;
  /** Prompt tokens written to the provider's cache, summed. `::int` on Postgres. */
  cacheWriteTokens: number;
};

/** One uncategorised, non-internal transaction's text and sign, for grouping. */
export type UncategorisedTransaction = {
  id: number;
  counterparty: string | null;
  description: string;
  /** Signed. Used to tell an income category from a spending one. */
  amount: number;
};

/** One transaction's text, for matching a proposed pattern against real data. */
export type TransactionText = {
  counterparty: string | null;
  description: string;
};
/* --- end wip/147-ai-goals --- */

/**
 * The reporting reads, for the scope the port was built for.
 *
 * Async everywhere, on both adapters, for the reason `./accounts.ts` gives.
 */
export interface Reporting {
  counts(): Promise<StoreCounts>;

  /**
   * Every account this scope owns, with its transaction count and signed sum.
   *
   * A LEFT JOIN, so an account with no transactions is in the answer with a
   * zero rather than absent from it. That is not a nicety: an account that
   * imported nothing is exactly the row a reader is looking for, and an inner
   * join hides it behind a list that looks complete.
   */
  accountTotals(): Promise<AccountTotal[]>;

  /** Whether this scope has a single transaction. Onboarding asks it. */
  hasTransactions(): Promise<boolean>;

  /**
   * The distinct currencies this scope's accounts are denominated in.
   *
   * WHAT A CURRENCY PICKER MEANS BY "IN USE", and it is a fact about the
   * reader's accounts rather than a config list — `currencyOptions` in
   * `src/lib/money/currency.ts` argues that at the point it sorts on it. It is
   * here rather than on the accounts repository because it is an aggregate over
   * the table rather than a row of it, and here rather than folded out of
   * `accountTotals()` because that read is a LEFT JOIN with a GROUP BY and a
   * SUM over every transaction, to answer a question about eleven strings.
   *
   * A CURRENCY ISO HAS SINCE RETIRED IS STILL IN THE ANSWER, because the answer
   * is the column. `currencyOptions` unions this with `ISO_CURRENCIES` for that
   * reason: an account stored in a withdrawn code must stay selectable, or
   * editing it silently rewrites its currency to whatever the picker defaulted
   * to.
   */
  accountCurrencies(): Promise<string[]>;

  /**
   * Spending per month, per institution, per category, converted into `base`.
   *
   * `base` IS AN ISO 4217 CODE AND THE CALLER IS ANSWERABLE FOR IT. It is
   * bound, so it cannot be an injection — but a code no rate is quoted against
   * converts every row to nothing, so it is worth validating rather than
   * passing through. `baseCurrency()` above is the supported way to get one.
   *
   * `through` (#152), here and on the five reads below, is an inclusive ISO date:
   * rows dated after it are not read. Absent, every row is. It exists for the
   * Wrapped cutoff, whose month is a PARTIAL month summed by these same reads, so
   * the partial month and a whole one cannot disagree about what spending is.
   *
   * `brokers` (here, `categorySpend` and `uncategorisedSpend`) is the set of
   * broker and pension institutions, as `monthlyIncome` below describes: a
   * Deposit or Withdrawal on one of their accounts is the owner moving own money
   * and is not spending. The same predicate is in all three reads, because
   * Cashflow and Categories show their totals side by side.
   */
  monthlySpend(base: string, brokers: readonly string[], through?: string): Promise<MonthlySpend[]>;

  /**
   * Income per month, per institution, converted into `base`.
   *
   * `floor` IS COMPARED AFTER CONVERSION, WHICH IS THE WHOLE POINT OF IT BEING
   * A PARAMETER. It asks whether a credit is large enough to be earnings rather
   * than a refund, and against a raw amount it was a different threshold in
   * every currency: 600 units at six to the euro is €100, which is not a
   * salary, and it cleared a floor meant to catch one. A credit filed under an
   * income-bucket category is the reader saying so outright and outranks the
   * floor either way.
   *
   * DIVIDENDS ENTER SIGNED AND NET PER PAYER-DAY, outside the floor — see
   * `./sql/monthly-income.sql`. A share sale (`movement` set) is never income.
   *
   * `brokers` IS THE SET OF INSTITUTIONS THAT ARE A BROKER OR A PENSION PROVIDER
   * (`INVESTMENT_INSTITUTIONS` in `src/lib/transfers.ts`), bound as an array. A
   * Deposit or Withdrawal on one of their accounts is the owner moving own money
   * and counts as neither income nor spend; `MonthlyIncome.brokerDeposits` says
   * how many were left out. Passed IN because the adapter registry it derives
   * from is not the storage layer's to import. The two readers below take it on
   * the same terms.
   */
  monthlyIncome(base: string, floor: number, brokers: readonly string[], through?: string): Promise<MonthlyIncome[]>;

  /**
   * What moved to or from accounts Khipu does not hold, per month and institution,
   * converted into `base`: the `own_name` legs, which no income or spending read
   * includes. Named beside every savings rate, and the rate is withheld when it is
   * most of a month's income (`lib/own-transfers.ts`).
   */
  ownTransfers(base: string, through?: string): Promise<OwnTransfer[]>;

  /**
   * Every month each institution has a row in, internal rows included. Not a sum, so
   * a month whose rows add up to nothing (a refund nets a charge away) is still one
   * the source reached.
   */
  sourceMonths(through?: string): Promise<SourceMonth[]>;

  /** The same income as `monthlyIncome`, grouped by Category. See `MonthlyIncomeStream`. */
  monthlyIncomeStreams(base: string, floor: number, brokers: readonly string[], through?: string): Promise<MonthlyIncomeStream[]>;

  /** The same income as `monthlyIncome`, broken down by who paid. */
  monthlyPayers(base: string, floor: number, brokers: readonly string[], through?: string): Promise<MonthlyPayer[]>;

  /** Every category this scope owns, flat, enough of each to place a name. */
  categoryNodes(): Promise<CategoryNode[]>;

  /** Every budget this scope has set, with its category's display name. */
  budgetLines(): Promise<BudgetLine[]>;

  /* ------------------------------- khipu-private#146 -------------------------------- */

  /**
   * Every position this scope holds in the accounts belonging to one source.
   *
   * SCOPED EXPLICITLY AND JOINED, NOT MATCHED ON AN ACCOUNT-ID PREFIX. The
   * account id is a surrogate UUID; what identifies a source's accounts is
   * `accounts.source_key`, and the join carries `user_id` on BOTH sides. A
   * prefix match on the id is not a user boundary — the delete that used one
   * removed ANOTHER user's positions for the same source, with no error and
   * nothing on screen to show it.
   */
  sourceHoldings(sourceId: string): Promise<SourceHolding[]>;

  /**
   * The earliest transaction date stored against one source, or null for none.
   *
   * WHAT IT IS FOR: telling the reader that a file reaches further back than
   * anything already stored, which is the one case where a partial export is
   * unambiguously good news. `MIN` over no rows is null on both adapters, and
   * null here means "this source has imported nothing" rather than "the date is
   * unknown" — the caller must not coerce it to a date, because any date it
   * chose would make every import look like it extended the history.
   */
  earliestTransaction(sourceId: string): Promise<string | null>;

  /**
   * Every share movement stored against these accounts, oldest first.
   *
   * ORDERED BY `date` THEN `id`, AND THE TIE-BREAK IS LOAD-BEARING. The
   * accumulator in `src/lib/sources/positions.ts` folds these in sequence and
   * its cost arithmetic is not commutative across a sell — two rows on one day
   * in the wrong order value the disposal against the wrong average. `date` and
   * `id` are both `NOT NULL`, so the NULLs-first-on-SQLite divergence AGENTS.md
   * records cannot reach this `ORDER BY`.
   *
   * AN EMPTY ACCOUNT LIST RETURNS NO ROWS rather than every row, which is the
   * safe direction: the caller reads this to REBUILD a depot and replace it, so
   * "no accounts" answering "every movement you have ever made" would rebuild
   * one source's depot out of another's history.
   */
  securityMoves(accountIds: string[]): Promise<SecurityMove[]>;

  /**
   * Transactions a crypto trade could be matched against, this source excluded.
   *
   * THIS SOURCE'S OWN ACCOUNTS ARE EXCLUDED, and that is not an optimisation.
   * You enrich a BANK transaction and you create on your own; feeding its own
   * creations back in would make the second import re-decide the first, and a
   * created debit would then "enrich" itself into a different shape on every
   * run.
   */
  cryptoCandidates(sourceId: string): Promise<MatchCandidate[]>;

  /** Coin positions, derived by summing every crypto transaction this scope has. */
  coinPositions(): Promise<CoinPosition[]>;

  /** Every instrument this scope has traded, held or not, with a usable name. */
  tradedSecurities(): Promise<TradedSecurity[]>;

  /* --- khipu-private#145 ---------------------------------------------------------------
     NINE READS, AND THE ORDER BELOW IS THE ORDER THEY WERE MIGRATED IN.
  ----------------------------------------------------------------------- */

  /**
   * Every category this scope owns, with the weight of history behind it.
   *
   * IN THE READER'S ORDER — `sort_order`, then name, then id. Three callers
   * depend on it without saying so: `flatten` in `src/lib/category-tree.ts`
   * pins its contract as "keeps the order they were handed in" and breaks ties
   * on input position, the settings table pages by top-level entry, and the
   * budget view sorts within that. The id is the last tiebreak so the two
   * adapters return the same sequence — NULLs sort first on SQLite and last on
   * Postgres, and `sort_order` is `NOT NULL` here so no `coalesce` is needed,
   * but two rows sharing a name and a position would otherwise come back in
   * whatever order each server happened to produce.
   */
  categoryRows(): Promise<CategoryRecord[]>;

  /**
   * Every category answering to one slug. Usually none, sometimes one.
   *
   * MORE THAN ONE IS A CONFLICT AND NOT A COIN TOSS, which is the whole reason
   * this returns a list. A name is unique among SIBLINGS since khipu-private#87, so `Coffee`
   * can be both `Food & drinks › Coffee` and `Office › Coffee` — and
   * `upsertCategoryByName`, which backs the rule dialog and the model's accept
   * path, would otherwise attach a rule to whichever happened to sort first. A
   * decision nobody made, invisible afterwards. AGENTS.md § The discipline that
   * matters most: surface the conflict rather than resolving it silently.
   *
   * IT IS A SEPARATE READ RATHER THAN A FILTER OVER `categoryRows()`, and the
   * reason is cost on the common path. That one runs three correlated
   * subqueries per category to weigh its history; this one is an index lookup
   * on `(user_id, slug)`. The conflict branch does then load the whole list, to
   * build the path labels the error sentence names — which is the right place
   * to pay for it, because it happens once and produces a sentence.
   */
  categoriesWithSlug(slug: string): Promise<CategoryNode[]>;

  /**
   * What `sort_order` a newly created category should take.
   *
   * `max + 1`, COMPUTED IN SQL, and it is deliberately not derived from
   * `categoryRows()` even where the caller already holds that list. Two callers
   * create a category and only one of them has the list: `createCategory` has
   * it because it checked for a name clash, and `upsertCategoryByName` does not
   * and must not be made to load it — its whole shape is an index lookup on the
   * rule-dialog path. One read that both use cannot disagree with itself about
   * where a new category lands.
   *
   * IT IS NOT A RESERVATION AND TWO CONCURRENT CREATES CAN COLLIDE on the
   * value, landing two categories at the same position. That is the state
   * `reorder` exists to fix and is exactly as true of the statement this
   * replaced; `sort_order` is a display order with no uniqueness constraint
   * behind it, so a collision is a tie broken by name, not a lost row.
   */
  nextCategorySortOrder(): Promise<number>;

  /**
   * Spending per month, per category, converted into `base`.
   *
   * `base` IS AN ISO 4217 CODE AND THE CALLER IS ANSWERABLE FOR IT, exactly as
   * on `monthlySpend` above: it is bound, so it cannot be an injection, but a
   * code no rate is quoted against converts every row to nothing.
   * `getBaseCurrency` in `src/lib/profile.ts` is the supported way to get one.
   *
   * ONE READ FOR TWO CALLERS, which is a change khipu-private#145 makes. `categoryStats` and
   * `proposeBudgets` each issued their own copy of this query, differing only in
   * whether they selected `c.bucket` — two renderings of one conversion rule,
   * with one of them silently short a predicate the other had. The comment on
   * the second one says so: "And here too, though the ticket named only the two
   * above". One read cannot be short a predicate the other has.
   */
  categorySpend(base: string, brokers: readonly string[]): Promise<CategoryMonth[]>;

  /**
   * Complete months of earnings, converted into `base`, newest first.
   *
   * `floor` IS COMPARED AFTER CONVERSION, and `./reporting.ts` § monthlyIncome
   * argues why that has to be a parameter. Without any floor at all every €2
   * broker dividend counted as an income month: a portfolio with years of
   * history produced dozens of income months averaging a few hundred euros
   * against a salary many times that. The figure was absurd and the label said
   * "trimmed mean of 60 months", which is the only reason it was caught.
   *
   * A CREDIT-CARD ACCOUNT IS EXCLUDED, because a positive on a card is a refund
   * and never earnings. The window — twelve complete months, never the current
   * one — is the caller's, because "complete" is a fact about today and a `.sql`
   * file has no business knowing what day it is.
   */
  incomeMonths(base: string, floor: number, brokers: readonly string[]): Promise<IncomeMonth[]>;

  /**
   * Every employer this scope has recorded, with its grant count, by name.
   *
   * A LEFT JOIN, so a company recorded and not yet granted from is in the
   * answer with a zero rather than absent from it — the same call
   * `accountTotals` makes above and for the same reason. A reader who has just
   * added their employer and is about to record the grant is exactly the reader
   * an inner join would hide the row from.
   */
  employerRecords(): Promise<EmployerRecord[]>;

  /**
   * Every grant this scope has recorded, newest award first.
   *
   * NEWEST FIRST BECAUSE THE RECENT ONE IS THE LIVE QUESTION. A reader arriving
   * here is usually asking about the grant they were just given, not the one
   * from the job before last — and the older ones are the history, which reads
   * downwards. `id` breaks the tie, so two awards dated the same day come back
   * in the same order from both adapters.
   *
   * AN INNER JOIN ON THE EMPLOYER, UNLIKE `employerRecords` ABOVE, and the
   * asymmetry is the foreign key's. `grants.employer_id` is `NOT NULL` and
   * references `employers.id` with `ON DELETE CASCADE`, so a grant with no
   * employer cannot exist — there is no orphan for an outer join to reveal, and
   * a row with a null employer name would be a grant belonging to nothing.
   */
  grantRecords(): Promise<GrantRecord[]>;

  /**
   * How many transactions one rule is currently the reason for.
   *
   * WHAT A DELETE WOULD RELEASE, and the reason `deleteRule` shows a figure
   * before it offers the button. A row filed by a rule that no longer exists is
   * a row nobody can explain, so the delete re-runs the sweep — which means the
   * figure has to be read before the write, not derived from it.
   */
  transactionsByRule(ruleId: number): Promise<number>;

  /**
   * This category and everything filed under it, as a flat list of ids.
   *
   * A RECURSIVE WALK, NOT A SINGLE `parent_id` LOOKUP, and the difference is
   * only visible on a shape the app does not create. Categories nest one level
   * deep by rule — `canReparent` in `src/lib/category-tree.ts` enforces it, and
   * `descendantIds` there is `[id, ...children]` on that basis — but `parent_id`
   * is an ordinary self-reference with no depth constraint in either schema, so
   * a three-level chain can be written straight through `CategoryWrites` and a
   * cycle can too. A query that assumed one level would quietly answer about
   * part of the tree; both `.sql` files walk it and both bound the walk. See
   * them for how, and `category-subtree.test.ts` for the shapes that prove the
   * two dialects agree.
   *
   * INCLUDES THE ROOT, because every caller wants it to: filtering by a parent
   * means "this and everything beneath" (khipu-private#74), and money filed directly on
   * `Food & drinks` rather than on `Coffee` is spend against that area.
   *
   * AN ID NOBODY OWNS RETURNS AN EMPTY LIST, not a list holding it. A stale link
   * naming a deleted category matches nothing, which is what it did before this
   * was a walk.
   */
  categorySubtree(rootId: string): Promise<string[]>;

  /**
   * What the filtered set comes to, per currency, and how many rows it holds.
   *
   * ONE READ FOR THE HEADER'S COUNT AND THE FOOTER'S TOTAL — see
   * `CurrencyMatch` for why that is the point rather than a saving.
   */
  transactionMatches(query: TransactionQuery): Promise<CurrencyMatch[]>;

  /**
   * One page of the filtered set, newest date first.
   *
   * `limit` AND `offset` RATHER THAN A KEYSET CURSOR, deliberately, and the
   * trade is measured. Keyset avoids the scan `OFFSET` does and is the right
   * answer at millions of rows — it also cannot jump to a page, which is most of
   * what a transaction list is for. Against a large table the deepest page
   * of 10,000 rows returns in about a millisecond, because `tx_date` covers the
   * sort. `src/lib/transactions/query.ts` holds the measurement and the test
   * that fails the day it stops being true.
   *
   * `id` BREAKS THE TIE ON `date`, which is a day and holds many rows. Without
   * it a row can appear on two pages and another on none, and the parity suite
   * would see two adapters returning the same rows in different sequences.
   *
   * `after` IS THE KEYSET FORM, FOR THE API (khipu-private#243): the rows strictly after that
   * (date, id), still newest first, in the same file and the same clause as the
   * offset form. The screen pages by number (`offset`, with `after` null); a
   * cursor walk passes `after` with `offset` 0. Both read one SQL file, so the
   * page, the count and the cursor walk cannot describe different sets.
   */
  transactionPage(
    query: TransactionQuery, limit: number, offset: number, after?: TransactionAfter | null,
  ): Promise<TransactionRecord[]>;

  /** The three tab counts, ignoring every filter. See `ViewCounts`. */
  transactionViewCounts(): Promise<ViewCounts>;

  /**
   * The window this scope's whole transaction history covers. khipu-private#148.
   *
   * See `TransactionSpan` for why both null together is the honest answer for
   * a scope with nothing imported, never an error.
   */
  transactionSpan(): Promise<TransactionSpan>;

  /**
   * How many parts each split transaction divides into. khipu-private#148.
   *
   * See `TransactionSplitCount` for why this is one row per split transaction
   * rather than a count folded onto `TransactionRecord` — the list page is the
   * only caller and it already has the row; what it is missing is a count
   * `transaction_splits` alone can answer, so it is its own read rather than a
   * column added to a page query nothing else needs it on.
   */
  transactionSplitCounts(): Promise<TransactionSplitCount[]>;

  /**
   * The Needs review queue grouped by merchant, biggest first, windowed to
   * `limit` groups. khipu-private#414. The queue is the `uncategorised` tab's set; see
   * `review-groups.sql`.
   */
  reviewGroups(limit: number): Promise<ReviewGroup[]>;

  /**
   * What each unconfirmed model Rule has filed, one row per (rule, currency).
   * khipu-private#418. A Rule that has filed nothing has no row.
   */
  modelRuleFilings(): Promise<ModelRuleFiling[]>;

  /** The ids of one group, by the same predicate and merchant expression. */
  reviewGroupTransactionIds(merchantKey: string, currency: string): Promise<number[]>;

  /**
   * The ids of every row of the same merchant as `transactionId` that is filed
   * under the same Category (or none), that row included, in any currency. The
   * merchant is the SAME SQL expression `reviewGroupTransactionIds` uses, so the
   * drawer's "this merchant" and Review's group cannot name different rows.
   * Empty for a row that is not this user's.
   */
  merchantTransactionIds(transactionId: number): Promise<number[]>;

  /**
   * The signed sum of non-internal rows per (Bucket, currency), over every row,
   * aggregated by the database. `uncategorised` is its own Bucket. For the
   * drawer's before/after, which must see a Rule's drift beyond the rows named.
   */
  bucketTotals(): Promise<Array<{ bucket: string; currency: string; sum: number }>>;

  /** Inflows nothing has claimed, newest first, for the equity link picker. */
  unclaimedInflows(): Promise<UnclaimedInflow[]>;
  /**
   * Which of these Transactions a Property has claimed, by any of the ways it claims:
   * a cost, an instalment or a loan event, on the whole payment or on one split of it.
   *
   * ON THIS PORT AND NOT ON THE WORK EXPENSE STORE, FOR THE REASON `claimCounts` GIVES:
   * the claim is derived in the allocations view, and a second derivation beside it
   * would be the one that drifts. Property only, not a Grant's: a Work expense is a
   * purchase, and the glossary's Claimed transaction is a Property's (#58).
   */
  propertyClaimedAmong(transactionIds: number[]): Promise<number[]>;

  /**
   * The debits of a Tax year no Work expense row accounts for yet, oldest first, at most `limit`,
   * each with the count of ALL of them (#62). The rows a proposal run may send a model; the count is
   * what the Assist states. One predicate for both, in SQL: see the `.sql` files for what it leaves out.
   */
  workExpenseCandidates(year: number, limit: number): Promise<{ rows: WorkExpenseCandidate[]; total: number }>;

  /* -- the allocation reads property needs (khipu-private#144) ------------------------ */

  /**
   * How many transactions each claimant of this KIND has taken as its own.
   *
   * `kind` IS A PARAMETER AND THE CALLER SUPPLIES THE CONSTANT.
   * `src/db/allocations.ts` mints the string — `PROPERTY_CLAIM`, `GRANT_CLAIM` —
   * and its comment says why that matters: "a typo in the match is silent:
   * `claimed_by_kind = 'propery'` returns no rows, which reads on the screen as
   * a property having claimed nothing rather than as a bug." A `.sql` file
   * holding the literal would be a second place to spell it, so it is bound.
   * Bound also because it is the only honest way — the file cannot be generated
   * per call and stay a file `sqlc` can be pointed at, which is the same
   * argument `monthlySpend`'s base currency settles.
   *
   * ONLY WHAT THE RUN RATE WOULD OTHERWISE HAVE COUNTED, which is the half a
   * reader of the figure depends on. The screen says these payments are
   * excluded from spending, so counting a positive loan drawdown or an internal
   * transfer here would make that sentence false.
   */
  claimCounts(kind: string): Promise<ClaimCount[]>;

  /**
   * Allocations nothing has claimed, newest first, capped.
   *
   * UNCLAIMED BY ANYTHING, NOT MERELY BY A PROPERTY. `src/db/allocations.ts`:
   * "'Has anything claimed this?' is `claimed_by_kind IS NULL`, and it is what
   * every spending consumer wants… asking for `= 'property'` there would
   * quietly let the next kind be counted twice."
   *
   * `limit` IS A CAP AND THE READER IS NOT TOLD WHEN IT BITES. That is the
   * honest description of it rather than a defect being excused: two thousand
   * unclaimed outflows is far more than any jurisdiction pack will match, and if
   * that ever stops being true this silently stops offering the oldest charges.
   * It is a parameter so the number lives at the call site with its reasoning
   * instead of inside a `.sql` file.
   */
  unclaimedAllocations(limit: number): Promise<ChargeAllocation[]>;

  /**
   * Specific allocations, named by id, whatever has since claimed them.
   *
   * TWO LISTS BECAUSE A KEY NAMES ONE OR THE OTHER. `transactionIds` matches a
   * whole transaction — `allocation_id IS NULL` — and `splitIds` matches one
   * part of one. Passing the same integer in both lists would be asking two
   * different questions, which is why they are not one list.
   *
   * EITHER LIST MAY BE EMPTY AND USUALLY ONE IS. A reader who has only
   * dismissed whole transactions has no split ids at all, so an empty list has
   * to mean "match nothing" rather than be a syntax error — `IN ()` is the
   * latter, which is what each adapter's query is written to avoid.
   *
   * ASKED FOR BY ID RATHER THAN SCANNED AND FILTERED. The first version of the
   * caller read every allocation in the view and kept the handful whose keys it
   * already knew, which is the mistake AGENTS.md spends a section on: the query
   * has to be sized by what is wanted, not by what exists.
   */
  allocationsById(
    transactionIds: number[], splitIds: number[],
  ): Promise<ChargeAllocation[]>;

  /**
   * Outflows no part of the app has claimed, with the parent's currency.
   *
   * THE ONE DEFINITION OF "MONEY THAT IS STILL SPARE", AND THERE USED TO BE
   * TWO. The series detector and the instalment payment matcher both need it,
   * and the two hand-written copies had already drifted over whether a
   * subscription counts — without that clause the property page offered
   * twenty-two "instalment plans" on the real database, because a subscription
   * has been claimed by the subscription list. One method, one pair of files.
   *
   * WIDER THAN `unclaimedAllocations` BY THE SUBSCRIPTION TEST, deliberately,
   * and the two are not interchangeable. A cost proposal is matched by a
   * statutory NAME — "Grunderwerbsteuer" — so a recurring charge that happens to
   * carry one is still a cost of buying; a rhythm is recognised by its shape
   * alone, so a subscription would be offered as an instalment plan.
   *
   * ROWS ARE PER ALLOCATION AND `id` IS THE TRANSACTION'S. Both callers group by
   * it before doing anything: a payment split into two allocations for
   * bookkeeping is still one payment, and feeding both halves to the detector
   * would invent a fortnightly cycle out of a monthly one.
   *
   * `limit` IS NULLABLE AND `null` MEANS NO CAP. The series detector caps itself
   * at four thousand for the reason `unclaimedAllocations` gives; the payment
   * matcher has never had a cap and must not silently acquire one, because a
   * charge it cannot see is an instalment reported as unlinked — which is the
   * state that counts one payment twice. Each adapter spells "no limit" in its
   * own dialect: `LIMIT NULL` is every row on Postgres and a datatype error on
   * SQLite, where a negative bound is the spelling.
   */
  spareCharges(limit: number | null): Promise<SpareCharge[]>;

  /* --- wip/147-jobs --- */
  /**
   * How many Statements this scope has ever imported, and when the newest one
   * landed. `src/lib/imports.ts` argues why the figure is Statements and not
   * runs: an API sync writes a row to the same table with no file name, and
   * counting it would put a connected source's overnight sync behind a word
   * `GLOSSARY.md` defines as a file the reader exported themselves.
   *
   * AN AGGREGATE OVER ONE TABLE, AND STILL ON THIS PORT RATHER THAN
   * `ImportWrites`. It is a `count` and a `max`, not a projection or a plain
   * filtered list — `nextCategorySortOrder` above is the precedent for putting
   * a single-table aggregate here rather than on the aggregate's own
   * repository, because `count(*)` is `bigint` on Postgres and needs the
   * `::int` cast argued at the top of this file, which only a `.sql` file (or
   * a `sql\`\`` escape hatch inside the CRUD builder) can carry cleanly.
   *
   * `lastStatement` IS NULL FOR "NONE YET", NOT COALESCED TO A DATE. A first
   * run is an honest zero rather than a withheld dash — `views/NoData.tsx`'s
   * argument — and inventing a date would make the very first Statement read
   * as a second one.
   */
  importSummary(): Promise<ImportSummary>;
  /* --- end wip/147-jobs --- */

  /* --- wip/147-subs: subscription detection and attachment reads --------- */

  /**
   * Outflows eligible for subscription detection, summed back to the whole
   * transaction.
   *
   * THE GRAIN IS THE TRANSACTION, AND THE AMOUNT IS ITS UNCLAIMED REMAINDER.
   * Reads the allocations view so a Property's claim on part of a payment
   * removes that part from what the detector sees, then sums back to the
   * parent — detection clusters on (merchant, price), and taking allocations
   * as charges would turn one €1,400 transfer into a €400 row and a €1,000 row,
   * two price plateaus that never existed. `./sql/eligible-subscription-
   * charges.sql` carries the rest of the argument, including the 46-second
   * regression a correlated-subquery version of the category column cost.
   */
  eligibleSubscriptionCharges(): Promise<SubscriptionCharge[]>;

  /**
   * Every charge already attached to a subscription, oldest first.
   *
   * ONE READ FOR EVERY SUBSCRIPTION, grouped by the caller — the same shape
   * `TrancheWrites.list()` argues for grants. `listSubscriptions` folds these
   * onto every row it has in memory rather than querying once per
   * subscription, and `proposals()` reuses the same read to build the
   * "already tracked" set: a transaction with a `subscriptionId` here is
   * spoken for, whichever subscription it belongs to.
   */
  subscriptionCharges(): Promise<Array<SubscriptionCharge & { subscriptionId: number }>>;

  /**
   * Charges the manual attach picker may offer: unclaimed, unattached,
   * outflows, newest first.
   *
   * NOT `spareCharges` WITH A DIFFERENT WHERE CLAUSE. That method reads the
   * allocations view and excludes internal transfers and trades as well,
   * because it feeds two detectors that must never see them; this is the
   * picker a reader opens to attach ONE transaction by hand, and it has always
   * read the transactions table directly rather than the view — a split
   * payment is offered as the one row a reader can actually pick.
   */
  unattachedSubscriptionCharges(
    limit: number, after?: TransactionAfter | null,
  ): Promise<UnattachedCharge[]>;
  /* --- end wip/147-subs --------------------------------------------------- */

  /* --- khipu-private#147: accounts, balances and the read model --------------------- */

  /** Every account this scope owns, with everything `/accounts` joins onto it. */
  accountOverview(): Promise<AccountOverviewRow[]>;

  /**
   * Every account's newest day, for the frame's stale count. THE NARROW READ: one subquery per
   * account where `accountOverview` has five, because this runs on every route.
   */
  accountActivity(): Promise<AccountActivityRow[]>;

  /**
   * What one account holds, for the confirmation before a delete.
   *
   * NO ACCOUNT ROW HERE, ONLY THE THREE COUNTS. `src/lib/accounts.ts` reads
   * the row itself with `store.accounts.find` first and returns null before
   * this is ever called, so a second read of the same row would be a fact
   * this method has no business repeating.
   */
  accountCounts(accountId: string): Promise<AccountCounts>;

  /** The newest reported balance for every account this scope has one for. */
  latestBalances(): Promise<LatestBalance[]>;

  /**
   * The distinct currencies transactions in this set of accounts were
   * recorded in.
   *
   * FOR `derivedBalances`'S FOURTH PRECONDITION: AGENTS.md's "currency
   * travels with every price" applies here before anything is summed. A sum
   * across two currencies is not a figure, so the caller checks this returns
   * exactly one — matching the target account's own — before it ever asks
   * for a total.
   *
   * NOT `accountCurrencies()` ABOVE, WHICH ANSWERS A DIFFERENT QUESTION. That
   * one is every currency this SCOPE's accounts use, for a picker; this is
   * the currencies actually moving through one SOURCE's accounts, which is
   * what `lib/balances.ts` groups by institution before it ever reaches here.
   */
  transactionCurrencies(accountIds: string[]): Promise<string[]>;

  /**
   * Every day these accounts moved, summed and counted, oldest first.
   *
   * THE WHOLE OF `derivedBalances`. `lib/balances.ts` folds these day by day
   * to prove the running balance never goes negative, and sums them for the
   * figure itself — see `reachesTheOpening` and the block comment above it.
   */
  dailyNets(accountIds: string[]): Promise<DailyNet[]>;

  /**
   * Every credit into these accounts in `(from, to]`, oldest first, converted to
   * `base`. Internal or not: salary paid straight to savings is funding too.
   * Share movements are excluded — a sale's proceeds are not money arriving.
   */
  fundingCredits(
    accountIds: string[], from: string, to: string, base: string,
  ): Promise<FundingCredit[]>;

  /**
   * The date of the earliest transaction of ANY kind in each of these accounts,
   * for the accounts that have one. An account with no transactions is absent,
   * which is the answer: nothing has started.
   *
   * FOR GOAL PACE'S WINDOW. A Funding source whose history starts inside the last
   * six months must be divided by the months it has existed, not by six; the
   * first row of any kind, trades and debits included, is when the history began.
   */
  firstTransactions(accountIds: string[]): Promise<Array<{ accountId: string; date: string }>>;

  /* --- #84 --- */
  /**
   * What each Route has delivered to each of these accounts: the first and last
   * day, when its first row arrived, and how many rows. One row per account and
   * stored `route`, NULL included (a row from before the column), ordered by
   * account then route. Rows typed by hand are left out: a manual row came by no
   * Route and owns no day. An empty list returns no rows.
   *
   * THE SPANS ARE DERIVED FROM THIS, NOT STORED (ADR-0008, ADR-0015).
   * `lib/sources/spans.ts` resolves a NULL route to the Source adapter's own and
   * decides which Route owns a day.
   */
  routeSpans(accountIds: string[]): Promise<RouteSpanRow[]>;
  /**
   * What each stored Route delivered to each of these accounts, per day, between two
   * days inclusive (#85): the API side of the comparison. One row per account, stored
   * `route` (NULL included) and day, ordered by account, day then route. Manual rows
   * are left out, as in `routeSpans`. Every row counts, internal or not: a transfer is
   * still a row the bank sent. An empty list returns no rows.
   */
  routeDays(accountIds: string[], from: string, to: string): Promise<RouteDayRow[]>;
  /* --- review fixes --- */
  /**
   * When each of these accounts' rows, per stored Route, first carried a country and
   * first carried an original amount, over ALL history. Manual rows are left out, as
   * `routeDays` leaves them. An account with no rows is absent; an empty list returns none.
   */
  recordingSince(accountIds: string[]): Promise<RecordingSinceRow[]>;
  /* --- end review fixes --- */
  /** The balance stored for each of these accounts on one day, where there is one (#85). */
  balancesOn(accountIds: string[], day: string): Promise<Array<{ accountId: string; balance: number }>>;
  /* --- end #84 --- */

  /* --- wip/147-ai-goals --- */

  /** Calls made and total cost, for this scope's `ai_calls`. See the header. */
  aiSpend(): Promise<AiSpend>;

  /** The uncategorised, non-internal tail, for the AI grouping flows. */
  uncategorisedTransactions(): Promise<UncategorisedTransaction[]>;

  /** Every transaction's text, for checking a proposal against real data. */
  transactionText(): Promise<TransactionText[]>;
  /* --- end wip/147-ai-goals --- */

  /* --- wip/147-portfolio ----------------------------------------------- */

  /**
   * Every trade this scope has made, oldest first, tie-broken on `id`.
   *
   * THE TIE-BREAK IS NOT COSMETIC. `src/lib/performance.ts` § loadTrades:
   * "SQLite happens to return rowid order for a query this simple\... the
   * tie-break is insurance against a future index or plan change, not a fix
   * for an observed bug." `buildLots` breaks same-day FIFO ties by the order
   * it is handed, so a query that stopped agreeing on order would silently
   * restate which lot a same-day sale consumed — on one adapter only.
   */
  securityTrades(): Promise<SecurityTrade[]>;

  /** Dividend and interest receipts, grouped by day and currency. */
  performanceIncome(): Promise<PerformanceIncome[]>;

  /** Every dividend, net per payer-day and currency, oldest first. */
  dividendPayments(): Promise<DividendPaymentRow[]>;

  /* --- #47 --- */
  /** Every dividend, interest payment and Tax at source row, oldest first, unsummed. */
  taxIncome(): Promise<TaxIncomeRow[]>;
  /* --- end #47 --- */

  /** Spend rows against categorised ones, for onboarding and the signals rail. */
  uncategorisedSpend(brokers: readonly string[]): Promise<UncategorisedSpend>;

  /** How many currently held instruments have no close on or after `cutoff`. */
  stalePrices(cutoff: string): Promise<number>;

  /**
   * How many days this scope has more than one balance snapshot recorded.
   *
   * WHAT IT IS FOR: a net-worth trend needs total balances observed repeatedly,
   * and balances are written only when a source syncs — so early on there are a
   * few dates each covering a different subset of accounts, enough to plot and
   * not enough to mean anything. `src/lib/signals.ts` § buildOverview unlocks
   * the trend once at least three days show more than one account snapshotted.
   *
   * SCOPED INSIDE THE SUBQUERY AND NOT ONLY IN THE OUTER READ. Unscoped, `HAVING
   * COUNT(*) > 1` was satisfied by two DIFFERENT users each snapshotting one
   * account on the same day, and the trend unlocked on data that did not exist.
   */
  multiAccountBalanceDates(): Promise<number>;

  /* --- #155 --- */
  /**
   * Every fixed and variable spending line dated in `[from, through]`, one per
   * allocation, in its own currency (#155, the Wrapped merchant card).
   *
   * THE SAME LINES `monthlySpend` CALLS SPENDING, ungrouped, with the text they
   * were printed with, because the merchant is decided by `merchantKey` in
   * TypeScript. Unconverted: the caller converts each at its own date with
   * `convert`. `./sql/window-spend.sql` carries the predicate's argument.
   */
  windowSpend(brokers: readonly string[], from: string, through: string): Promise<WindowSpendLine[]>;
  /* --- end #155 --- */
}

/* --- #155 --- */
/** One spending line, as `Reporting.windowSpend` returns it. */
export type WindowSpendLine = {
  date: string;
  description: string;
  counterparty: string | null;
  /** Positive for money out; a refund on a credit card is negative. In `currency`, unconverted. */
  spent: number;
  currency: string;
};
/* --- end #155 --- */

/** One purchase a proposal run may send: what a model is shown of it, and nothing more (#62). */
export type WorkExpenseCandidate = {
  id: number;
  date: string;
  merchant: string | null;
  description: string;
  /** Signed as the Transaction holds it: a purchase is negative. */
  amount: number;
  currency: string;
  category: string | null;
};
