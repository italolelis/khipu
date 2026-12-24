/**
 * The SQLite read side: raw SQLite SQL, bound and returned unchanged.
 *
 * WHY IT REACHES PAST DRIZZLE. ADR-0004 records that roughly ninety queries
 * already do — `scope.db.$client.prepare(...)`, raw `better-sqlite3` — and that
 * "a port cannot wrap `$client`". This file is what those become: the same raw
 * statements, in `.sql` files one per dialect, behind an interface. Writing them
 * in the query builder was rejected on the grounds that a Go rewrite discards
 * every line of builder code while raw SQL goes to `sqlc` unchanged.
 *
 * THE ROWS ARE RETURNED WITHOUT BEING TOUCHED, and the aliases in the `.sql`
 * files are what makes that possible: the column is `account_id`, the port says
 * `accountId`, and the rename happens in SQL because there is no mapping layer
 * to do it in. A `.map()` here would be that layer under another name, and the
 * first thing it would hide is the `count(*)`-as-a-string divergence that
 * `../postgres/sql/counts.sql` deals with by casting.
 *
 * SO THE CAST IS A TYPE ASSERTION AND NOT A CONVERSION. `better-sqlite3` types
 * `.get()` and `.all()` as `unknown`, because it cannot know what a string of
 * SQL returns. Asserting the row type is the honest end of that — and it is
 * exactly why `store-parity.test.ts` checks the runtime types of every field on
 * whichever adapter is configured rather than trusting this file's word for it.
 *
 * PREPARED STATEMENTS ARE NOT CACHED, deliberately. `better-sqlite3` caches the
 * compiled plan on the `Statement` object, so holding them would save a parse
 * per call — and it would also hold a statement against a connection this module
 * does not own, which under Next's dev HMR outlives the connection it was
 * prepared on and fails with "The database connection is not open". `src/db`'s
 * `globalThis` singleton exists precisely because that reload happens. A parse
 * of a four-subquery statement is not worth that.
 */
/* scope-audit: reaches the client directly because this is the SQLite adapter's
   read half — see the block comment in `./index.ts` for why this adapter uses
   the connection `@/db` already owns rather than opening a second one. */
import { db } from "./client";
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
import { sourcePrefix, sqlIn } from "../sql";

/* EVERY ROW, FOR A READ ASKED WITHOUT A `through` (#152). A date no transaction can
   carry, bound rather than left out of the statement, so one query text serves both
   the whole history and the Wrapped cutoff's partial month. */
const EVERY_DAY = "9999-12-31";

/* ===========================================================================
   khipu-private#145: THE THREE READS THAT NEED A COERCION, AND WHY IT IS NOT A MAPPER.

   The header above says the rows are returned without being touched, and names
   the one exception `hasTransactions` already was: SQLite has no boolean type,
   so `exists` returns 0 or 1 and there is NO expression in SQLite SQL that
   would return anything else. The port promises a boolean, so the coercion has
   to happen on exactly one side, and this is the side that cannot express one.

   khipu-private#145 ADDS THREE MORE OF EXACTLY THAT, and they are the same case rather than
   a new one. `employers.watch_news` is one flag on a row; `transactionPage`
   returns three per row over a page of fifty. The write side of this adapter
   already does the identical widening one level further down — Drizzle's
   `integer(…, { mode: "boolean" })` is where `Transaction.isInternal` becomes a
   boolean — so the alternative was not "no coercion" but "a coercion the reader
   cannot see".

   WHAT WAS REJECTED IS DECLARING THE PORT `0 | 1` AND CASTING POSTGRES TO MATCH.
   It would remove the code below and would make the domain report a SQLite
   storage artifact — and it would put `::int` on a real `boolean`, so
   `isInternal` would be the number 0 on one adapter and `false` on the other.
   Both are falsy, so nothing on screen would change until something compared
   with `===`. `src/domain/reporting.ts` § TransactionRecord carries the
   argument.

   IT IS A NAMED FUNCTION AND NOT AN INLINE `Boolean(...)`, so that a reader
   sees a decision with a reason attached rather than three coercions that look
   defensive. `0` and `1` are the only values these columns hold — the schema
   declares them `NOT NULL DEFAULT 0` and every write goes through Drizzle's
   boolean mode — so anything else is a row this app did not write, and `!== 0`
   reads it as true rather than crashing a page.
=========================================================================== */
function flag(value: number): boolean {
  return value !== 0;
}

/**
 * The nine filter parameters, in one place, bound by name.
 *
 * THREE QUERIES TAKE THE SAME NINE AND THE BIND OBJECT IS BUILT ONCE, which is
 * the TypeScript half of what `./sql/transaction-matches.sql` argues in SQL: the
 * count, the page and the footer total have to be about the same set, and the
 * way they stop being is somebody adding a parameter to two of three call sites.
 *
 * `better-sqlite3` ACCEPTS A NAMED PARAMETER THE STATEMENT DOES NOT USE, which
 * is what lets one object serve all three — checked, because the driver is
 * strict about the opposite direction and it would have been reasonable to
 * expect strictness here too.
 */
function filterArgs(userId: UserId, query: TransactionQuery) {
  return {
    userId,
    view: query.view,
    q: query.q,
    categoryId: query.categoryId,
    accountId: query.accountId,
    from: query.from,
    to: query.to,
    direction: query.direction,
    kind: query.kind,
    bucket: query.bucket,
  };
}

/**
 * Where this dialect's queries live, relative to the repository root.
 *
 * See `../sql.ts` for why the path is not resolved against this module, and for
 * why `next.config.ts` has to name this directory.
 */
const queries = sqlIn("src/storage/sqlite/sql");

/**
 * The read side for one user.
 *
 * THE USER ID IS BOUND, NEVER INTERPOLATED. It arrives from a session, and the
 * queries are text read off disk — the one combination where a concatenation
 * would be both natural to write and a genuine injection. Binding also means
 * SQLite compiles one plan for every user rather than one per user.
 */
export function sqliteReporting(userId: UserId): Reporting {
  return {
    async counts(): Promise<StoreCounts> {
      /* `.get()` RATHER THAN `.all()[0]`, and the statement is written so that
         it always returns exactly one row: four scalar subqueries with no FROM.
         A user with nothing imported gets four zeros rather than no row, which
         is the answer the status bar needs — "nothing here" and "we could not
         tell" look identical on a screen and are not the same thing. */
      return db.$client.prepare(queries("counts")).get({ userId }) as StoreCounts;
    },

    async accountTotals(): Promise<AccountTotal[]> {
      return db.$client.prepare(queries("account-totals")).all({ userId }) as AccountTotal[];
    },

    async hasTransactions(): Promise<boolean> {
      /* THE ONE COERCION IN THIS FILE, AND IT IS NOT A MAPPING LAYER. SQLite has
         no boolean type, so `exists` returns the integer 0 or 1 and there is no
         cast that would make it anything else — whereas Postgres returns a real
         `boolean` and its copy of this method returns the column untouched. The
         port promises a boolean, so the coercion has to happen on exactly one
         side, and this is the side that cannot express one in SQL. Contrast the
         `count(*)`-as-a-string case in `../postgres/sql/counts.sql`, which
         genuinely could be fixed in the query and therefore was. */
      const row = db.$client.prepare(queries("has-transactions")).get({ userId }) as
        { any: number };
      return row.any === 1;
    },

    async accountCurrencies(): Promise<string[]> {
      /* THE ONE PROJECTION IN THIS FILE, AND IT IS NOT THE MAPPING LAYER THE
         HEADER FORBIDS. That rule is about rows whose FIELDS get rewritten on
         the way out, because the first thing such a layer hides is the
         `count(*)`-as-a-string divergence `../postgres/sql/counts.sql` casts
         away. This takes one text column off each row and hands back the codes,
         identically on both adapters, because the port's answer is a list of
         currencies and `{ currency: string }[]` would make every caller say so
         twice. Text is text on both drivers, so there is no divergence here to
         hide — and a misspelled alias would yield `[undefined]`, which
         `store-parity.test.ts` asserts against on whichever adapter is
         configured. */
      const rows = db.$client.prepare(queries("account-currencies"))
        .all({ userId }) as Array<{ currency: string }>;
      return rows.map((row) => row.currency);
    },

    async monthlySpend(base: string, brokers: readonly string[], through = EVERY_DAY): Promise<MonthlySpend[]> {
      /* NAMED PARAMETERS, WHICH IS WHAT LETS THE BASE CURRENCY BE BOUND AT ALL.
         `toBaseSql` inlines it because better-sqlite3 refuses to mix named
         parameters with positional ones, and its callers were positional. These
         queries are named throughout, so the expression can name `@base` three
         times and bind it once — see `./sql/monthly-spend.sql`. */
      return db.$client.prepare(queries("monthly-spend"))
        .all({ userId, base, brokers: JSON.stringify(brokers), through }) as MonthlySpend[];
    },

    async monthlyIncome(base: string, floor: number, brokers: readonly string[], through = EVERY_DAY): Promise<MonthlyIncome[]> {
      return db.$client.prepare(queries("monthly-income"))
        .all({ userId, base, floor, brokers: JSON.stringify(brokers), through }) as MonthlyIncome[];
    },

    async monthlyIncomeStreams(base: string, floor: number, brokers: readonly string[], through = EVERY_DAY): Promise<MonthlyIncomeStream[]> {
      return db.$client.prepare(queries("income-streams"))
        .all({ userId, base, floor, brokers: JSON.stringify(brokers), through }) as MonthlyIncomeStream[];
    },

    async ownTransfers(base: string, through = EVERY_DAY): Promise<OwnTransfer[]> {
      return db.$client.prepare(queries("own-transfers")).all({ userId, base, through }) as OwnTransfer[];
    },

    async sourceMonths(through = EVERY_DAY): Promise<SourceMonth[]> {
      return db.$client.prepare(queries("source-months")).all({ userId, through }) as SourceMonth[];
    },

    async monthlyPayers(base: string, floor: number, brokers: readonly string[], through = EVERY_DAY): Promise<MonthlyPayer[]> {
      return db.$client.prepare(queries("monthly-payers"))
        .all({ userId, base, floor, brokers: JSON.stringify(brokers), through }) as MonthlyPayer[];
    },

    async categoryNodes(): Promise<CategoryNode[]> {
      return db.$client.prepare(queries("category-nodes")).all({ userId }) as CategoryNode[];
    },

    async budgetLines(): Promise<BudgetLine[]> {
      return db.$client.prepare(queries("budget-lines")).all({ userId }) as BudgetLine[];
    },

    /* ------------------------------ khipu-private#146 ------------------------------- */

    async sourceHoldings(sourceId: string): Promise<SourceHolding[]> {
      return db.$client.prepare(queries("source-holdings"))
        .all({ userId, prefix: sourcePrefix(sourceId) }) as SourceHolding[];
    },

    async earliestTransaction(sourceId: string): Promise<string | null> {
      /* ONE ROW ALWAYS, BECAUSE `min` WITH NO `GROUP BY` RETURNS ONE ROW even
         over no input — so the non-null assertion is that guarantee written
         down rather than a hope. The `.d` inside it can still be null, and
         that null is the answer: this source has imported nothing. */
      const row = db.$client.prepare(queries("source-earliest-transaction"))
        .get({ userId, prefix: sourcePrefix(sourceId) }) as { d: string | null };
      return row.d;
    },

    async securityMoves(accountIds: string[]): Promise<SecurityMove[]> {
      /* THE LIST IS BOUND AS JSON, WHICH IS THIS DIALECT'S HALF OF THE ONE
         DIVERGENCE IN THAT QUERY. SQLite has no array type, so `json_each`
         turns a JSON array parameter back into rows; the Postgres adapter binds
         a real `text[]` and uses `= any($2)`. `./sql/security-moves.sql` argues
         why neither is a transliteration of the other.

         AN EMPTY LIST STILL GOES TO THE DATABASE, and the query answers no rows
         — `json_each('[]')` yields nothing. Short-circuiting here would be
         faster and would put the empty-set decision in TypeScript, where the
         two adapters could come to disagree about it. */
      return db.$client.prepare(queries("security-moves"))
        .all({ userId, accountIds: JSON.stringify(accountIds) }) as SecurityMove[];
    },

    async cryptoCandidates(sourceId: string): Promise<MatchCandidate[]> {
      return db.$client.prepare(queries("crypto-candidates"))
        .all({ userId, prefix: sourcePrefix(sourceId) }) as MatchCandidate[];
    },

    async coinPositions(): Promise<CoinPosition[]> {
      return db.$client.prepare(queries("coin-positions")).all({ userId }) as CoinPosition[];
    },

    async tradedSecurities(): Promise<TradedSecurity[]> {
      return db.$client.prepare(queries("traded-securities")).all({ userId }) as TradedSecurity[];
    },

    /* --- khipu-private#145 ------------------------------------------------------------ */

    async categoryRows(): Promise<CategoryRecord[]> {
      return db.$client.prepare(queries("category-rows")).all({ userId }) as CategoryRecord[];
    },

    async categoriesWithSlug(slug: string): Promise<CategoryNode[]> {
      return db.$client.prepare(queries("categories-with-slug"))
        .all({ userId, slug }) as CategoryNode[];
    },

    async nextCategorySortOrder(): Promise<number> {
      /* THE STATEMENT ALWAYS RETURNS EXACTLY ONE ROW — an aggregate with no
         GROUP BY — so a user with no categories gets 1 rather than no row. The
         `coalesce` in the query is what makes that true; see the file. */
      const row = db.$client.prepare(queries("next-category-sort-order"))
        .get({ userId }) as { next: number };
      return row.next;
    },

    async categorySpend(base: string, brokers: readonly string[]): Promise<CategoryMonth[]> {
      return db.$client.prepare(queries("category-spend"))
        .all({ userId, base, brokers: JSON.stringify(brokers) }) as CategoryMonth[];
    },

    async incomeMonths(base: string, floor: number, brokers: readonly string[]): Promise<IncomeMonth[]> {
      return db.$client.prepare(queries("income-months"))
        .all({ userId, base, floor, brokers: JSON.stringify(brokers) }) as IncomeMonth[];
    },

    async employerRecords(): Promise<EmployerRecord[]> {
      /* THE ONE COERCED FIELD ON THIS ROW. `watch_news` is `integer` here and a
         real `boolean` on Postgres — see the block at the top of this file for
         why the widening is on this side and why it is not the mapping layer the
         header otherwise refuses. Every other column is returned untouched. */
      const rows = db.$client.prepare(queries("employer-records"))
        .all({ userId }) as Array<Omit<EmployerRecord, "watchNews"> & { watchNews: number }>;
      return rows.map((row) => ({ ...row, watchNews: flag(row.watchNews) }));
    },

    async grantRecords(): Promise<GrantRecord[]> {
      return db.$client.prepare(queries("grant-records")).all({ userId }) as GrantRecord[];
    },

    async transactionsByRule(ruleId: number): Promise<number> {
      const row = db.$client.prepare(queries("transactions-by-rule"))
        .get({ userId, ruleId }) as { transactions: number };
      return row.transactions;
    },

    async categorySubtree(rootId: string): Promise<string[]> {
      /* THE SAME PROJECTION AS `accountCurrencies` ABOVE, spelled the same way
         and for the reason argued there: taking one text column off each row is
         not the mapping layer this file refuses, because the port's answer is a
         list of ids and `{ id: string }[]` would make every caller say so twice.
         Text is text on both drivers, so there is no divergence here to hide. */
      const rows = db.$client.prepare(queries("category-subtree"))
        .all({ userId, rootId }) as Array<{ id: string }>;
      return rows.map((row) => row.id);
    },

    async transactionMatches(query: TransactionQuery): Promise<CurrencyMatch[]> {
      return db.$client.prepare(queries("transaction-matches"))
        .all(filterArgs(userId, query)) as CurrencyMatch[];
    },

    async transactionPage(
      query: TransactionQuery, limit: number, offset: number, after: TransactionAfter | null = null,
    ): Promise<TransactionRecord[]> {
      const rows = db.$client.prepare(queries("transaction-page"))
        .all({
          ...filterArgs(userId, query), afterDate: after?.date ?? null, afterId: after?.id ?? null,
          limit, offset,
        }) as Array<
          Omit<TransactionRecord, "isInternal" | "manualCategory" | "isManual">
          & { isInternal: number; manualCategory: number; isManual: number }
        >;
      /* THE THREE FLAGS, WIDENED. See the block at the top of this file: three
         `integer` columns against three real booleans on Postgres, no SQLite
         expression that produces one, and a port that promises a boolean because
         every write repository already does. */
      return rows.map((row) => ({
        ...row,
        isInternal: flag(row.isInternal),
        manualCategory: flag(row.manualCategory),
        isManual: flag(row.isManual),
      }));
    },

    async transactionViewCounts(): Promise<ViewCounts> {
      /* `.get()` AND THE STATEMENT ALWAYS RETURNS ONE ROW — three scalar
         subqueries with no FROM — so a user with nothing imported gets three
         zeros rather than no row. "Nothing here" and "we could not tell" look
         identical on a tab and are not the same thing. */
      return db.$client.prepare(queries("transaction-view-counts")).get({ userId }) as ViewCounts;
    },

    async transactionSpan(): Promise<TransactionSpan> {
      /* `.get()`, AND THE STATEMENT ALWAYS RETURNS ONE ROW — a scalar MIN/MAX
         with no GROUP BY, so a scope with nothing imported gets `{ first: null,
         last: null }` rather than no row at all. See `TransactionSpan`. */
      return db.$client.prepare(queries("transaction-span")).get({ userId }) as TransactionSpan;
    },

    async transactionSplitCounts(): Promise<TransactionSplitCount[]> {
      return db.$client.prepare(queries("transaction-split-counts"))
        .all({ userId }) as TransactionSplitCount[];
    },

    async reviewGroups(limit: number): Promise<ReviewGroup[]> {
      return db.$client.prepare(queries("review-groups")).all({ userId, limit }) as ReviewGroup[];
    },

    async modelRuleFilings(): Promise<ModelRuleFiling[]> {
      return db.$client.prepare(queries("model-rule-filings")).all({ userId }) as ModelRuleFiling[];
    },

    async reviewGroupTransactionIds(merchantKey: string, currency: string): Promise<number[]> {
      return (db.$client.prepare(queries("review-group-ids"))
        .all({ userId, merchantKey, currency }) as Array<{ id: number }>).map((r) => r.id);
    },

    async merchantTransactionIds(transactionId: number): Promise<number[]> {
      return (db.$client.prepare(queries("merchant-transactions"))
        .all({ userId, transactionId }) as Array<{ id: number }>).map((r) => r.id);
    },

    async bucketTotals() {
      return db.$client.prepare(queries("bucket-totals")).all({ userId }) as
        Array<{ bucket: string; currency: string; sum: number }>;
    },

    async unclaimedInflows(): Promise<UnclaimedInflow[]> {
      return db.$client.prepare(queries("unclaimed-inflows")).all({ userId }) as UnclaimedInflow[];
    },

    async propertyClaimedAmong(transactionIds: number[]): Promise<number[]> {
      if (!transactionIds.length) return [];
      return (db.$client.prepare(queries("property-claimed-among")).all({
        userId, transactionIds: JSON.stringify(transactionIds),
      }) as Array<{ id: number }>).map((r) => r.id);
    },

    async workExpenseCandidates(year: number, limit: number) {
      const rows = db.$client.prepare(queries("work-expense-candidates")).all({
        userId, from: `${year}-01-01`, to: `${year}-12-31`, limit,
      }) as Array<WorkExpenseCandidate & { total: number }>;
      return { rows: rows.map(({ total: _total, ...r }) => r), total: rows[0]?.total ?? 0 };
    },

    /* -- the allocation reads property needs (khipu-private#144) --------------------- */

    async claimCounts(kind: string): Promise<ClaimCount[]> {
      /* THE KIND IS BOUND, NOT INTERPOLATED, THOUGH IT IS A COMPILE-TIME
         CONSTANT. `src/db/allocations.ts` says interpolating `PROPERTY_CLAIM`
         "is safe and stays safe: it is a compile-time literal with no caller,
         not a value from a request" — and it was right about the safety while
         this was a template literal in a TypeScript file. A `.sql` file cannot
         be interpolated into at all, which is the property that makes it a file
         `sqlc` can be pointed at, so binding is the only shape available and
         the constant stays in the one module that mints it. */
      return db.$client.prepare(queries("claim-counts"))
        .all({ userId, kind }) as ClaimCount[];
    },

    async unclaimedAllocations(limit: number): Promise<ChargeAllocation[]> {
      return db.$client.prepare(queries("unclaimed-allocations"))
        .all({ userId, limit }) as ChargeAllocation[];
    },

    async allocationsById(
      transactionIds: number[], splitIds: number[],
    ): Promise<ChargeAllocation[]> {
      /* THE ID LISTS ARE BOUND AS JSON TEXT, WHICH IS THE DRIVER'S LIMIT AND
         NOT THE QUERY'S. `better-sqlite3` binds scalars only, so an array has
         to arrive as something SQLite can unnest — `json_each` over a JSON
         string, which is in the core build. The Postgres copy binds a real
         array because `pg` can serialise one; the question is identical and
         each side hands its driver what that driver carries.

         AND AN EMPTY LIST IS EMPTY RATHER THAN ABSENT, which is the whole
         reason this is not a generated run of placeholders. `IN ()` is a
         syntax error, so the old code substituted a literal `NULL` whenever a
         list was empty — almost always, since a reader who has dismissed only
         whole transactions has no split ids. `json_each('[]')` yields no rows
         and needs no special case. */
      return db.$client.prepare(queries("allocations-by-id")).all({
        userId,
        transactionIds: JSON.stringify(transactionIds),
        splitIds: JSON.stringify(splitIds),
      }) as ChargeAllocation[];
    },

    /* --- wip/147-jobs --- */
    async importSummary(): Promise<ImportSummary> {
      /* `.get()`, AND THE STATEMENT ALWAYS RETURNS EXACTLY ONE ROW — two
         scalar aggregates with no `GROUP BY`. A user who has never imported a
         Statement gets `{ statements: 0, lastStatement: null }` rather than no
         row, which is what lets the Import route print an honest zero instead
         of a withheld dash. */
      return db.$client.prepare(queries("import-summary")).get({ userId }) as ImportSummary;
    },
    /* --- end wip/147-jobs --- */

    async spareCharges(limit: number | null): Promise<SpareCharge[]> {
      /* `null` REACHES THE QUERY AND THE QUERY COALESCES IT. `limit null` is a
         `SQLITE_MISMATCH` datatype error here rather than "no limit", so
         `./sql/spare-charges.sql` binds through a `coalesce(@limit, -1)` — a
         negative bound being SQLite's own spelling for unbounded. Postgres
         takes a null LIMIT literally, so its copy needs no expression: one
         nullable parameter, two dialect answers, which is what the pair of
         files is for. */
      return db.$client.prepare(queries("spare-charges"))
        .all({ userId, limit }) as SpareCharge[];
    },

    /* --- wip/147-subs: subscription detection and attachment reads ------- */

    async eligibleSubscriptionCharges(): Promise<SubscriptionCharge[]> {
      return db.$client.prepare(queries("eligible-subscription-charges"))
        .all({ userId }) as SubscriptionCharge[];
    },

    async subscriptionCharges(): Promise<Array<SubscriptionCharge & { subscriptionId: number }>> {
      return db.$client.prepare(queries("subscription-charges"))
        .all({ userId }) as Array<SubscriptionCharge & { subscriptionId: number }>;
    },

    async unattachedSubscriptionCharges(
      limit: number, after: TransactionAfter | null = null,
    ): Promise<UnattachedCharge[]> {
      return db.$client.prepare(queries("unattached-subscription-charges"))
        .all({ userId, limit, afterDate: after?.date ?? null, afterId: after?.id ?? null }) as UnattachedCharge[];
    },
    /* --- end wip/147-subs -------------------------------------------------- */

    /* --- khipu-private#147: accounts, balances and the read model --------------------- */

    async accountOverview(): Promise<AccountOverviewRow[]> {
      return db.$client.prepare(queries("account-overview"))
        .all({ userId }) as AccountOverviewRow[];
    },

    async accountActivity(): Promise<AccountActivityRow[]> {
      return db.$client.prepare(queries("account-activity"))
        .all({ userId }) as AccountActivityRow[];
    },

    async accountCounts(accountId: string): Promise<AccountCounts> {
      return db.$client.prepare(queries("account-counts"))
        .get({ userId, accountId }) as AccountCounts;
    },

    async latestBalances(): Promise<LatestBalance[]> {
      return db.$client.prepare(queries("latest-balances")).all({ userId }) as LatestBalance[];
    },

    async transactionCurrencies(accountIds: string[]): Promise<string[]> {
      /* THE SAME PROJECTION AS `accountCurrencies` ABOVE, for the same reason:
         the port's answer is a list of currencies and `{ currency: string }[]`
         would make every caller say so twice. */
      const rows = db.$client.prepare(queries("transaction-currencies"))
        .all({ userId, accountIds: JSON.stringify(accountIds) }) as Array<{ currency: string }>;
      return rows.map((row) => row.currency);
    },

    async dailyNets(accountIds: string[]): Promise<DailyNet[]> {
      return db.$client.prepare(queries("daily-nets"))
        .all({ userId, accountIds: JSON.stringify(accountIds) }) as DailyNet[];
    },

    async fundingCredits(
      accountIds: string[], from: string, to: string, base: string,
    ): Promise<FundingCredit[]> {
      return db.$client.prepare(queries("funding-credits"))
        .all({ userId, accountIds: JSON.stringify(accountIds), from, to, base }) as FundingCredit[];
    },

    async firstTransactions(accountIds: string[]): Promise<Array<{ accountId: string; date: string }>> {
      return db.$client.prepare(queries("first-transactions"))
        .all({ userId, accountIds: JSON.stringify(accountIds) }) as Array<{ accountId: string; date: string }>;
    },

    /* --- #84 --- */
    async routeSpans(accountIds: string[]): Promise<RouteSpanRow[]> {
      return db.$client.prepare(queries("route-spans"))
        .all({ userId, accountIds: JSON.stringify(accountIds) }) as RouteSpanRow[];
    },
    /* --- end #84 --- */

    /* --- #85 --- */
    async routeDays(accountIds: string[], from: string, to: string): Promise<RouteDayRow[]> {
      return db.$client.prepare(queries("route-days"))
        .all({ userId, accountIds: JSON.stringify(accountIds), from, to }) as RouteDayRow[];
    },

    /* --- review fixes --- */
    async recordingSince(accountIds: string[]): Promise<RecordingSinceRow[]> {
      return db.$client.prepare(queries("recording-since"))
        .all({ userId, accountIds: JSON.stringify(accountIds) }) as RecordingSinceRow[];
    },
    /* --- end review fixes --- */

    async balancesOn(accountIds: string[], day: string): Promise<Array<{ accountId: string; balance: number }>> {
      return db.$client.prepare(queries("balances-on"))
        .all({ userId, accountIds: JSON.stringify(accountIds), day }) as Array<{ accountId: string; balance: number }>;
    },
    /* --- end #85 --- */

    /* --- wip/147-ai-goals --- */

    async aiSpend(): Promise<AiSpend> {
      return db.$client.prepare(queries("ai-spend")).get({ userId }) as AiSpend;
    },

    async uncategorisedTransactions(): Promise<UncategorisedTransaction[]> {
      return db.$client.prepare(queries("uncategorised-transactions"))
        .all({ userId }) as UncategorisedTransaction[];
    },

    async transactionText(): Promise<TransactionText[]> {
      return db.$client.prepare(queries("transaction-text"))
        .all({ userId }) as TransactionText[];
    },
    /* --- end wip/147-ai-goals --- */

    /* --- wip/147-portfolio: performance, dividends, signals, onboarding --- */

    async securityTrades(): Promise<SecurityTrade[]> {
      return db.$client.prepare(queries("security-trades"))
        .all({ userId }) as SecurityTrade[];
    },

    async performanceIncome(): Promise<PerformanceIncome[]> {
      return db.$client.prepare(queries("performance-income"))
        .all({ userId }) as PerformanceIncome[];
    },

    async dividendPayments(): Promise<DividendPaymentRow[]> {
      return db.$client.prepare(queries("dividend-payments"))
        .all({ userId }) as DividendPaymentRow[];
    },

    /* --- #47 --- */
    async taxIncome(): Promise<TaxIncomeRow[]> {
      return db.$client.prepare(queries("tax-income"))
        .all({ userId }) as TaxIncomeRow[];
    },
    /* --- end #47 --- */

    async uncategorisedSpend(brokers: readonly string[]): Promise<UncategorisedSpend> {
      return db.$client.prepare(queries("uncategorised-spend"))
        .get({ userId, brokers: JSON.stringify(brokers) }) as UncategorisedSpend;
    },

    async stalePrices(cutoff: string): Promise<number> {
      const row = db.$client.prepare(queries("stale-prices")).get({ cutoff, userId }) as { n: number };
      return row.n;
    },

    async multiAccountBalanceDates(): Promise<number> {
      const row = db.$client.prepare(queries("multi-account-balance-dates"))
        .get({ userId }) as { n: number };
      return row.n;
    },

    /* --- end wip/147-portfolio --- */

    /* --- #155 --- */
    async windowSpend(brokers: readonly string[], from: string, through: string): Promise<WindowSpendLine[]> {
      return db.$client.prepare(queries("window-spend"))
        .all({ userId, brokers: JSON.stringify(brokers), from, through }) as WindowSpendLine[];
    },
    /* --- end #155 --- */
  };
}
