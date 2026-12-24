/**
 * The Postgres read side: raw Postgres SQL, bound and returned unchanged.
 *
 * The SQLite half carries the general argument — why the read queries are raw
 * SQL in `.sql` files rather than query-builder code, and why no row is mapped
 * on the way out. Two things are specific to this side.
 *
 * IT GOES THROUGH `withPostgresClient` LIKE EVERY OTHER QUERY IN THIS ADAPTER,
 * rather than `pool.query`, which would be shorter and would skip the test-run
 * refusal in `src/db/pg.ts`. A read is exactly as capable of reaching somebody's
 * real Postgres from a stray `npx tsx --test` as a write is.
 *
 * AND `pg` PARSES EVERY COLUMN BEFORE THIS FILE SEES IT, which is where the
 * "no mapping layer" criterion is won or lost. `float8` arrives as a number,
 * `text` as a string, `boolean` as a boolean, `int4` as a number — and `int8`
 * arrives as a STRING, because a 64-bit integer does not fit a double. That
 * last one is why every `count(*)` in `./sql/` carries `::int`: casting in the
 * query keeps the rows structurally identical to SQLite's, where converting
 * them here would be the mapping layer the port exists to do without.
 * `store-parity.test.ts` asserts the runtime types on whichever adapter is
 * configured, which is the check that would catch a query added without the
 * cast.
 */
import type { PoolClient, QueryResultRow } from "pg";
import type {
  AccountTotal,
  BudgetLine,
  CategoryMonth,
  CategoryNode,
  WorkExpenseCandidate,
  CoinPosition,
  MatchCandidate,
  CategoryRecord,
  CurrencyMatch,
  EmployerRecord,
  GrantRecord,
  /* --- wip/147-jobs --- */
  ImportSummary,
  /* --- end wip/147-jobs --- */
  IncomeMonth,
  ChargeAllocation,
  ClaimCount,
  /* -- wip/147-portfolio -- */
  DividendPaymentRow,
  TaxIncomeRow,
  PerformanceIncome,
  SecurityTrade,
  UncategorisedSpend,
  /* -- end wip/147-portfolio -- */
  MonthlyIncome,
  MonthlyIncomeStream,
  MonthlyPayer,
  OwnTransfer,
  SourceMonth,
  MonthlySpend,
  Reporting,
  RecordingSinceRow, RouteDayRow, RouteSpanRow, SecurityMove,
  SourceHolding,
  SpareCharge,
  StoreCounts,
  /* --- wip/147-subs --- */
  SubscriptionCharge,
  UnattachedCharge,
  /* --- end wip/147-subs --- */
  TradedSecurity,
  TransactionQuery,
  TransactionAfter,
  TransactionRecord,
  TransactionSpan,
  TransactionSplitCount,
  ReviewGroup,
  ModelRuleFiling,
  UnclaimedInflow,
  UserId,
  ViewCounts,
  /* --- khipu-private#147 --- */
  AccountCounts,
  AccountActivityRow,
  AccountOverviewRow,
  DailyNet,
  FundingCredit,
  LatestBalance,
  /* --- end khipu-private#147 --- */

  /* --- wip/147-ai-goals --- */
  AiSpend,
  TransactionText,
  WindowSpendLine, // #155
  UncategorisedTransaction,
  /* --- end wip/147-ai-goals --- */
} from "@/domain/store";
import { withPostgresClient } from "@/db/pg";
import { sourcePrefix, sqlIn } from "../sql";

/* EVERY ROW, FOR A READ ASKED WITHOUT A `through` (#152). A date no transaction can
   carry, bound rather than left out of the statement, so one query text serves both
   the whole history and the Wrapped cutoff's partial month. */
const EVERY_DAY = "9999-12-31";

/**
 * The nine filter parameters, in the order the three `.sql` files number them.
 *
 * ONE FUNCTION BECAUSE THE ORDER IS THE CONTRACT, and a positional contract
 * repeated at three call sites is an off-by-one waiting to happen. Swap
 * `direction` and `kind` at one of them and the query still runs — both are
 * nullable text compared against literals — and the page silently filters on the
 * wrong thing. The SQLite half binds by name and cannot have this bug at all,
 * which is exactly why this side needs the shared function more than that one
 * does.
 *
 * THE ORDER IS `TransactionQuery`'s FIELD ORDER, deliberately, so that a reader
 * checking `$5` against the type counts down the declaration rather than reading
 * this list. `$8` is `direction` and `$9` is `kind`, which is why the `.sql`
 * files test `$9` before `$8` — the predicates are grouped by what they filter
 * rather than by parameter number.
 */
function filterArgs(userId: UserId, query: TransactionQuery): unknown[] {
  return [
    userId,
    query.view,
    query.q,
    query.categoryId,
    query.accountId,
    query.from,
    query.to,
    query.direction,
    query.kind,
    query.bucket,
  ];
}

/**
 * Where this dialect's queries live, relative to the repository root.
 *
 * See `../sql.ts` for why the path is not resolved against this module, and for
 * why `next.config.ts` has to name this directory.
 */
const queries = sqlIn("src/storage/postgres/sql");

/**
 * How this file gets a client. Injected since khipu-private#145, and for one reason.
 *
 * `Store.transaction()` HANDS ITS CALLBACK THE WHOLE PORT, INCLUDING THE READS,
 * and a read that checked out its own connection would not see the
 * transaction's uncommitted writes. That is not a slow path or an inefficiency:
 * `applyStructure` in `src/lib/ai/structure.ts` creates a parent category and
 * then re-derives the tree to re-parent children under it, inside one unit of
 * work — and on a second connection the second step would be looking at a tree
 * the first step had not joined. It would have read as "the model's grouping
 * silently did nothing", on Postgres only, with SQLite green.
 *
 * SQLITE HAS THE SAME PROPERTY FOR FREE, which is why the SQLite half needs no
 * equivalent: there is exactly one connection and `@/db` owns it, so a read
 * inside an open transaction is a read on the same connection by construction.
 * This is the adapter where "one client for the whole callback" has to be
 * arranged rather than assumed.
 *
 * IT DEFAULTS TO `withPostgresClient` SO NOTHING OUTSIDE A TRANSACTION CHANGES
 * — and the default is the guarded one. `src/db/pg.ts` holds the test-run
 * refusal, the Postgres half of the guard that has twice been all that stood
 * between a test run and a real financial history; a reporting port that
 * reached for `pool.query` directly would skip it. `createStore` passes a
 * runner that reuses a held client when there is one and falls through to this
 * same function when there is not, so the refusal is passed either way.
 */
function run<Row extends QueryResultRow>(
  query: string,
  params: unknown[],
  /**
   * The transaction's own client, when this read is inside one. khipu-private#146.
   *
   * THIS PARAMETER IS THE DIFFERENCE BETWEEN A CORRECT DRY RUN AND A WRONG
   * ONE, and it is the one thing about `Store.transaction` that could not be
   * left to the write side. `withPostgresClient` checks out its OWN pooled
   * client, which is a different backend from the one the transaction is open
   * on — so under read-committed a read through it cannot see the
   * transaction's own uncommitted writes. `planImport` writes and then reads
   * the depot back to compute what changed, so the dry run would have returned
   * one answer on SQLite, where a single connection sees everything, and a
   * different one here. Both adapters would have looked like they worked.
   * `store-parity.test.ts` asserts a write is visible to `tx.reports` on
   * whichever adapter is configured, because that is the assertion that would
   * actually have caught it.
   */
  client?: PoolClient,
): Promise<Row[]> {
  if (client) {
    return client.query<Row>(query, params).then(({ rows }) => rows);
  }
  return withPostgresClient(async (checkedOut) => {
    const { rows } = await checkedOut.query<Row>(query, params);
    return rows;
  });
}

/**
 * The read side for one user.
 *
 * THE USER ID IS A BOUND PARAMETER, NEVER INTERPOLATED — it comes from a
 * session, and these queries are text read off disk, which is the one
 * combination where concatenating would be both natural and a real injection.
 * Binding also lets Postgres reuse a plan across users.
 *
 * `bound` IS THE TRANSACTION'S CLIENT WHERE THERE IS ONE. See `read` above for
 * why a report inside a transaction must not take its own checkout; absent it,
 * every read here behaves exactly as it did before khipu-private#146.
 */
export function postgresReporting(userId: UserId, bound?: PoolClient): Reporting {
  /* CLOSED OVER `bound` SO NO CALL SITE BELOW HAS TO REMEMBER IT. A third
     argument on every read would be a third argument somebody eventually
     omits, and the omission is not a failure — it is a read that quietly runs
     outside the transaction it was issued inside, which is the exact failure
     `run` above exists to describe. There is one place to forget it and it is
     this line. */
  const read = <Row extends QueryResultRow>(query: string, params: unknown[]) =>
    run<Row>(query, params, bound);

  return {
    async counts(): Promise<StoreCounts> {
      /* THE STATEMENT ALWAYS RETURNS EXACTLY ONE ROW — four scalar subqueries
         with no FROM — so a user with nothing imported gets four zeros rather
         than no row. "Nothing here" and "we could not tell" look identical on
         a screen and are not the same thing. The non-null assertion is that
         guarantee written down; an empty result would mean the query had been
         rewritten to have a FROM clause, and failing loudly here is better than
         handing the status bar an undefined. */
      const [row] = await read<StoreCounts>(queries("counts"), [userId]);
      return row!;
    },

    async accountTotals(): Promise<AccountTotal[]> {
      return read<AccountTotal>(queries("account-totals"), [userId]);
    },

    async hasTransactions(): Promise<boolean> {
      /* RETURNED UNTOUCHED, WHICH IS THE POINT OF PREFERRING `exists` OVER
         `count(*) > 0`. `exists` is a genuine `boolean` here and `pg` parses it
         to a JavaScript boolean, so this is the one shape in the pair where
         Postgres needs no cast and SQLite needs a coercion — the reverse of
         every count in `./sql/`, and the reason the query was written that way
         rather than as a count the caller compares. */
      const [row] = await read<{ any: boolean }>(queries("has-transactions"), [userId]);
      return row!.any;
    },

    async accountCurrencies(): Promise<string[]> {
      /* THE SAME PROJECTION AS THE SQLITE HALF, spelled the same way on
         purpose — see the comment there for why taking one text column off each
         row is not the mapping layer both files otherwise refuse. */
      const rows = await read<{ currency: string }>(queries("account-currencies"), [userId]);
      return rows.map((row) => row.currency);
    },

    async monthlySpend(base: string, brokers: readonly string[], through = EVERY_DAY): Promise<MonthlySpend[]> {
      return read<MonthlySpend>(queries("monthly-spend"), [userId, base, [...brokers], through]);
    },

    async monthlyIncome(base: string, floor: number, brokers: readonly string[], through = EVERY_DAY): Promise<MonthlyIncome[]> {
      /* THE FLOOR IS BOUND AS `$3` AND IT IS A NUMBER. `pg` sends a JavaScript
         number as a numeric literal and Postgres compares it against
         `double precision` without a cast, which is what keeps this adapter's
         answer identical to SQLite's — the comparison the whole parameter exists
         for happens after conversion, on the same type, in both. */
      return read<MonthlyIncome>(queries("monthly-income"), [userId, base, floor, [...brokers], through]);
    },

    async monthlyIncomeStreams(base: string, floor: number, brokers: readonly string[], through = EVERY_DAY): Promise<MonthlyIncomeStream[]> {
      return read<MonthlyIncomeStream>(queries("income-streams"), [userId, base, floor, [...brokers], through]);
    },

    async ownTransfers(base: string, through = EVERY_DAY): Promise<OwnTransfer[]> {
      return read<OwnTransfer>(queries("own-transfers"), [userId, base, through]);
    },

    async sourceMonths(through = EVERY_DAY): Promise<SourceMonth[]> {
      return read<SourceMonth>(queries("source-months"), [userId, through]);
    },

    async monthlyPayers(base: string, floor: number, brokers: readonly string[], through = EVERY_DAY): Promise<MonthlyPayer[]> {
      return read<MonthlyPayer>(queries("monthly-payers"), [userId, base, floor, [...brokers], through]);
    },

    async categoryNodes(): Promise<CategoryNode[]> {
      return read<CategoryNode>(queries("category-nodes"), [userId]);
    },

    async budgetLines(): Promise<BudgetLine[]> {
      return read<BudgetLine>(queries("budget-lines"), [userId]);
    },

    /* ------------------------------ khipu-private#146 ------------------------------- */

    async sourceHoldings(sourceId: string): Promise<SourceHolding[]> {
      return read<SourceHolding>(queries("source-holdings"), [userId, sourcePrefix(sourceId)]);
    },

    async earliestTransaction(sourceId: string): Promise<string | null> {
      /* EXACTLY ONE ROW, BECAUSE `min` WITH NO `GROUP BY` RETURNS ONE ROW even
         over no input — so the assertion is that guarantee written down. The
         `d` inside it can still be null, and that null IS the answer: this
         source has imported nothing. Coalescing it to a date would make every
         later import look like it extended the history. */
      const [row] = await read<{ d: string | null }>(
        queries("source-earliest-transaction"), [userId, sourcePrefix(sourceId)],
      );
      return row!.d;
    },

    async securityMoves(accountIds: string[]): Promise<SecurityMove[]> {
      /* THE LIST IS BOUND AS A REAL `text[]` AND MATCHED WITH `= any($2)`,
         which is this dialect's half of the one divergence in that query — the
         SQLite adapter has no array type and goes through `json_each` over a
         JSON string. `pg` maps a JavaScript `string[]` onto a Postgres array
         itself, so there is nothing to serialise here.

         AN EMPTY ARRAY STILL GOES TO THE DATABASE and answers no rows:
         `x = any('{}')` is false, never true and never null. Short-circuiting
         in TypeScript would put the empty-set decision where the two adapters
         could come to disagree about it. */
      return read<SecurityMove>(queries("security-moves"), [userId, accountIds]);
    },

    async cryptoCandidates(sourceId: string): Promise<MatchCandidate[]> {
      return read<MatchCandidate>(queries("crypto-candidates"), [userId, sourcePrefix(sourceId)]);
    },

    async coinPositions(): Promise<CoinPosition[]> {
      return read<CoinPosition>(queries("coin-positions"), [userId]);
    },

    async tradedSecurities(): Promise<TradedSecurity[]> {
      return read<TradedSecurity>(queries("traded-securities"), [userId]);
    },

    /* --- khipu-private#145 ------------------------------------------------------------
       NOT ONE COERCION IN THIS BLOCK, AND THAT IS THE POINT OF THE CASTS BEING
       IN THE `.sql` FILES. `watch_news` and the transaction page's three flags
       are real booleans here, which `pg` parses to JavaScript booleans, so the
       SQLite half is the one that widens — the reverse of every `count(*)`,
       which is `bigint` here and needs `::int` in the query. Both directions are
       asserted at runtime by `store-parity.test.ts` rather than trusted.
    -------------------------------------------------------------------- */

    async categoryRows(): Promise<CategoryRecord[]> {
      return read<CategoryRecord>(queries("category-rows"), [userId]);
    },

    async categoriesWithSlug(slug: string): Promise<CategoryNode[]> {
      return read<CategoryNode>(queries("categories-with-slug"), [userId, slug]);
    },

    async nextCategorySortOrder(): Promise<number> {
      /* AN AGGREGATE WITH NO GROUP BY ALWAYS RETURNS EXACTLY ONE ROW, so a user
         with no categories gets 1 — the `coalesce` in the query is what makes
         that true. The non-null assertion is that guarantee written down: an
         empty result would mean the query had grown a GROUP BY, and failing
         loudly beats handing `create` an undefined sort order. */
      const [row] = await read<{ next: number }>(queries("next-category-sort-order"), [userId]);
      return row!.next;
    },

    async categorySpend(base: string, brokers: readonly string[]): Promise<CategoryMonth[]> {
      return read<CategoryMonth>(queries("category-spend"), [userId, base, [...brokers]]);
    },

    async incomeMonths(base: string, floor: number, brokers: readonly string[]): Promise<IncomeMonth[]> {
      /* THE FLOOR IS BOUND AS `$3` AND IT IS A NUMBER, exactly as in
         `monthlyIncome` above: `pg` sends a JavaScript number as a numeric
         literal and Postgres compares it against `double precision` without a
         cast, which is what keeps this adapter's answer identical to SQLite's. */
      return read<IncomeMonth>(queries("income-months"), [userId, base, floor, [...brokers]]);
    },

    async employerRecords(): Promise<EmployerRecord[]> {
      return read<EmployerRecord>(queries("employer-records"), [userId]);
    },

    async grantRecords(): Promise<GrantRecord[]> {
      return read<GrantRecord>(queries("grant-records"), [userId]);
    },

    async transactionsByRule(ruleId: number): Promise<number> {
      const [row] = await read<{ transactions: number }>(
        queries("transactions-by-rule"), [userId, ruleId],
      );
      /* `count(*)` WITH NO GROUP BY IS ALWAYS ONE ROW, and the `::int` in the
         query is what makes the field a number rather than the string `pg`
         returns a `bigint` as. */
      return row!.transactions;
    },

    async categorySubtree(rootId: string): Promise<string[]> {
      /* THE SAME PROJECTION AS THE SQLITE HALF, spelled the same way on purpose
         — see the comment there for why taking one text column off each row is
         not the mapping layer both files otherwise refuse. */
      const rows = await read<{ id: string }>(queries("category-subtree"), [userId, rootId]);
      return rows.map((row) => row.id);
    },

    async transactionMatches(query: TransactionQuery): Promise<CurrencyMatch[]> {
      return read<CurrencyMatch>(queries("transaction-matches"), filterArgs(userId, query));
    },

    async transactionPage(
      query: TransactionQuery, limit: number, offset: number, after: TransactionAfter | null = null,
    ): Promise<TransactionRecord[]> {
      /* `after` IS `$11` AND `$12`, `limit` AND `offset` ARE `$13` AND `$14`, BOUND RATHER THAN
         INTERPOLATED. Postgres accepts a parameter in both clauses — checked by
         running it — and the caller has already bounded them: `PAGE_SIZES` is a
         closed list and the page index is clamped to what exists. Bound anyway,
         because "the caller validated it" is the argument every injection starts
         with. */
      return read<TransactionRecord>(
        queries("transaction-page"),
        [...filterArgs(userId, query), after?.date ?? null, after?.id ?? null, limit, offset],
      );
    },

    async transactionViewCounts(): Promise<ViewCounts> {
      const [row] = await read<ViewCounts>(queries("transaction-view-counts"), [userId]);
      /* THREE SCALAR SUBQUERIES WITH NO FROM, so exactly one row, always. The
         assertion is that guarantee written down — an empty result would mean
         the query had been rewritten with a FROM clause, and failing here beats
         handing the tab bar an undefined. */
      return row!;
    },

    async transactionSpan(): Promise<TransactionSpan> {
      /* THE SQLITE COPY CARRIES THE ARGUMENT for why this always returns
         exactly one row — a scalar MIN/MAX with no GROUP BY. No `::int` here:
         `date` is text on both dialects, so nothing needs the `pg`
         bigint-as-string treatment every `count(*)` in this file does. */
      const [row] = await read<TransactionSpan>(queries("transaction-span"), [userId]);
      return row!;
    },

    async transactionSplitCounts(): Promise<TransactionSplitCount[]> {
      return read<TransactionSplitCount>(queries("transaction-split-counts"), [userId]);
    },

    async reviewGroups(limit: number): Promise<ReviewGroup[]> {
      return read<ReviewGroup>(queries("review-groups"), [userId, limit]);
    },

    async modelRuleFilings(): Promise<ModelRuleFiling[]> {
      return read<ModelRuleFiling>(queries("model-rule-filings"), [userId]);
    },

    async reviewGroupTransactionIds(merchantKey: string, currency: string): Promise<number[]> {
      return (await read<{ id: number }>(queries("review-group-ids"), [userId, merchantKey, currency]))
        .map((r) => r.id);
    },

    async merchantTransactionIds(transactionId: number): Promise<number[]> {
      return (await read<{ id: number }>(queries("merchant-transactions"), [userId, transactionId]))
        .map((r) => r.id);
    },

    async bucketTotals() {
      return read<{ bucket: string; currency: string; sum: number }>(queries("bucket-totals"), [userId]);
    },

    async unclaimedInflows(): Promise<UnclaimedInflow[]> {
      return read<UnclaimedInflow>(queries("unclaimed-inflows"), [userId]);
    },

    async propertyClaimedAmong(transactionIds: number[]): Promise<number[]> {
      if (!transactionIds.length) return [];
      return (await read<{ id: number }>(queries("property-claimed-among"), [userId, transactionIds]))
        .map((r) => r.id);
    },

    async workExpenseCandidates(year: number, limit: number) {
      const rows = await read<WorkExpenseCandidate & { total: number }>(
        queries("work-expense-candidates"), [userId, `${year}-01-01`, `${year}-12-31`, limit],
      );
      return { rows: rows.map(({ total: _total, ...r }) => r), total: rows[0]?.total ?? 0 };
    },

    /* -- the allocation reads property needs (khipu-private#144) --------------------- */

    async claimCounts(kind: string): Promise<ClaimCount[]> {
      // Bound rather than interpolated, for the reason the SQLite half gives:
      // the constant lives in `src/db/allocations.ts`, which is the module that
      // mints it, and a `.sql` file cannot be interpolated into.
      return read<ClaimCount>(queries("claim-counts"), [userId, kind]);
    },

    async unclaimedAllocations(limit: number): Promise<ChargeAllocation[]> {
      return read<ChargeAllocation>(queries("unclaimed-allocations"), [userId, limit]);
    },

    async allocationsById(
      transactionIds: number[], splitIds: number[],
    ): Promise<ChargeAllocation[]> {
      /* THE ARRAYS GO STRAIGHT TO THE DRIVER, WHICH IS THE DIFFERENCE FROM THE
         SQLITE HALF. `pg` serialises a JavaScript array into a Postgres array
         literal, so `= any($2::int[])` takes it as it stands — an empty array
         included, which matches nothing and is exactly what an empty list
         means. `better-sqlite3` binds scalars only and its copy unnests JSON
         text instead. The `::int[]` in the query is explicitness rather than a
         requirement, and `./sql/allocations-by-id.sql` records the measurement
         that says so. */
      return read<ChargeAllocation>(
        queries("allocations-by-id"), [userId, transactionIds, splitIds],
      );
    },

    /* --- wip/147-jobs --- */
    async importSummary(): Promise<ImportSummary> {
      /* EXACTLY ONE ROW: two scalar aggregates with no `GROUP BY`. The
         non-null assertion is that guarantee written down, matching every
         other zero-row-shaped aggregate in this file. */
      const [row] = await read<ImportSummary>(queries("import-summary"), [userId]);
      return row!;
    },
    /* --- end wip/147-jobs --- */

    async spareCharges(limit: number | null): Promise<SpareCharge[]> {
      /* `null` IS PASSED THROUGH AND POSTGRES READS IT AS `LIMIT ALL`, which is
         documented and is why this side needs no expression where the SQLite
         copy coalesces to a negative bound. The payment matcher passes null on
         purpose: a spare charge it cannot see is an instalment reported as
         unlinked, and that is the state in which one payment is counted
         twice. */
      return read<SpareCharge>(queries("spare-charges"), [userId, limit]);
    },

    /* --- wip/147-subs: subscription detection and attachment reads ------- */

    async eligibleSubscriptionCharges(): Promise<SubscriptionCharge[]> {
      return read<SubscriptionCharge>(queries("eligible-subscription-charges"), [userId]);
    },

    async subscriptionCharges(): Promise<Array<SubscriptionCharge & { subscriptionId: number }>> {
      return read<SubscriptionCharge & { subscriptionId: number }>(
        queries("subscription-charges"), [userId],
      );
    },

    async unattachedSubscriptionCharges(
      limit: number, after: TransactionAfter | null = null,
    ): Promise<UnattachedCharge[]> {
      return read<UnattachedCharge>(
        queries("unattached-subscription-charges"), [userId, limit, after?.date ?? null, after?.id ?? null],
      );
    },
    /* --- end wip/147-subs -------------------------------------------------- */

    /* --- khipu-private#147: accounts, balances and the read model --------------------- */

    async accountOverview(): Promise<AccountOverviewRow[]> {
      return read<AccountOverviewRow>(queries("account-overview"), [userId]);
    },

    async accountActivity(): Promise<AccountActivityRow[]> {
      return read<AccountActivityRow>(queries("account-activity"), [userId]);
    },

    async accountCounts(accountId: string): Promise<AccountCounts> {
      const [row] = await read<AccountCounts>(queries("account-counts"), [userId, accountId]);
      return row!;
    },

    async latestBalances(): Promise<LatestBalance[]> {
      return read<LatestBalance>(queries("latest-balances"), [userId]);
    },

    async transactionCurrencies(accountIds: string[]): Promise<string[]> {
      /* THE SAME PROJECTION AS THE SQLITE HALF, spelled the same way — see the
         comment there for why taking one text column off each row is not the
         mapping layer both files otherwise refuse. */
      const rows = await read<{ currency: string }>(
        queries("transaction-currencies"), [userId, accountIds],
      );
      return rows.map((row) => row.currency);
    },

    async dailyNets(accountIds: string[]): Promise<DailyNet[]> {
      return read<DailyNet>(queries("daily-nets"), [userId, accountIds]);
    },

    async fundingCredits(
      accountIds: string[], from: string, to: string, base: string,
    ): Promise<FundingCredit[]> {
      return read<FundingCredit>(queries("funding-credits"), [userId, accountIds, from, to, base]);
    },

    async firstTransactions(accountIds: string[]): Promise<Array<{ accountId: string; date: string }>> {
      return read<{ accountId: string; date: string }>(queries("first-transactions"), [userId, accountIds]);
    },

    /* --- #84 --- */
    async routeSpans(accountIds: string[]): Promise<RouteSpanRow[]> {
      return read<RouteSpanRow>(queries("route-spans"), [userId, accountIds]);
    },
    /* --- end #84 --- */

    /* --- #85 --- */
    async routeDays(accountIds: string[], from: string, to: string): Promise<RouteDayRow[]> {
      return read<RouteDayRow>(queries("route-days"), [userId, accountIds, from, to]);
    },

    /* --- review fixes --- */
    async recordingSince(accountIds: string[]): Promise<RecordingSinceRow[]> {
      return read<RecordingSinceRow>(queries("recording-since"), [userId, accountIds]);
    },
    /* --- end review fixes --- */

    async balancesOn(accountIds: string[], day: string): Promise<Array<{ accountId: string; balance: number }>> {
      return read<{ accountId: string; balance: number }>(queries("balances-on"), [userId, accountIds, day]);
    },
    /* --- end #85 --- */

    /* --- wip/147-ai-goals --- */

    async aiSpend(): Promise<AiSpend> {
      const [row] = await read<AiSpend>(queries("ai-spend"), [userId]);
      return row!;
    },

    async uncategorisedTransactions(): Promise<UncategorisedTransaction[]> {
      return read<UncategorisedTransaction>(queries("uncategorised-transactions"), [userId]);
    },

    async transactionText(): Promise<TransactionText[]> {
      return read<TransactionText>(queries("transaction-text"), [userId]);
    },
    /* --- end wip/147-ai-goals --- */

    /* --- wip/147-portfolio: performance, dividends, signals, onboarding --- */

    async securityTrades(): Promise<SecurityTrade[]> {
      return read<SecurityTrade>(queries("security-trades"), [userId]);
    },

    async performanceIncome(): Promise<PerformanceIncome[]> {
      return read<PerformanceIncome>(queries("performance-income"), [userId]);
    },

    async dividendPayments(): Promise<DividendPaymentRow[]> {
      return read<DividendPaymentRow>(queries("dividend-payments"), [userId]);
    },

    /* --- #47 --- */
    async taxIncome(): Promise<TaxIncomeRow[]> {
      return read<TaxIncomeRow>(queries("tax-income"), [userId]);
    },
    /* --- end #47 --- */

    async uncategorisedSpend(brokers: readonly string[]): Promise<UncategorisedSpend> {
      const [row] = await read<UncategorisedSpend>(queries("uncategorised-spend"), [userId, [...brokers]]);
      return row!;
    },

    async stalePrices(cutoff: string): Promise<number> {
      const [row] = await read<{ n: number }>(queries("stale-prices"), [cutoff, userId]);
      return row!.n;
    },

    async multiAccountBalanceDates(): Promise<number> {
      const [row] = await read<{ n: number }>(queries("multi-account-balance-dates"), [userId]);
      return row!.n;
    },

    /* --- end wip/147-portfolio --- */

    /* --- #155 --- */
    async windowSpend(brokers: readonly string[], from: string, through: string): Promise<WindowSpendLine[]> {
      return read<WindowSpendLine>(queries("window-spend"), [userId, [...brokers], from, through]);
    },
    /* --- end #155 --- */
  };
}
