import type { Period } from "@/lib/schema";
import type { MonthlyIncomeStream, MonthlySpend, SourceMonth } from "@/domain/reporting";
import type { Scope } from "@/lib/scope";
import { memo } from "@/lib/cache";
import { getBaseCurrency } from "@/lib/profile";
import { findByName } from "@/lib/category-tree";
import { isKnownCurrency, normaliseCurrency, PIVOT } from "@/lib/money/currency";
import { money } from "@/lib/format";
import { round2 } from "@/lib/utils";
import { INVESTMENT_INSTITUTIONS, INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";
import { getAdapter } from "@/lib/sources/registry";
import { AGGREGATOR_ROUTE, importingConnections, type ConnectionSummary } from "@/domain/connections";
import { netTradesByMonth, type TradeDay } from "@/lib/net-sales";

/* ---------------------------------------------------------------------------
   One period per month, composed from every source.

   A month is a month. Whether the numbers came from a hand-reconstructed PDF
   or a live API pull, they belong in one view — so this merges them.

   THE HARD PART IS NOT MERGING, IT IS NOT DOUBLE-COUNTING.

   The reconstructed months were built from ING + Amex + bunq together, as one
   set of aggregate lines. bunq now also delivers transactions for those same
   months. Adding them on top would count the same euros twice, and an
   aggregate cannot be partially unpicked to remove bunq's share.

   So each aggregate period declares `coversSources`. A source listed there is
   already accounted for: its transactions are drill-down detail, not extra
   spend. Only sources ABSENT from that list contribute additional lines.

   The consequence is self-healing. As each remaining source gets a real
   importer, its transactions begin contributing; once every source is live the
   aggregate can be deleted and the month becomes fully derived. No migration,
   no flag day.
--------------------------------------------------------------------------- */

/**
 * Credits at or above this count as income rather than a refund.
 *
 * IN THE READER'S OWN CURRENCY, WHICH IS WHY IT IS COMPARED AFTER CONVERSION.
 * Against a raw amount it was a different threshold per currency: R$500 is about
 * €85, so four out of five Brazilian refunds cleared a floor meant to catch a
 * salary. The floor is a guess about intent and it has to be a guess about the
 * same size of money everywhere.
 */
const INCOME_FLOOR = 500;

/**
 * The base currency, checked before it is handed to a query.
 *
 * IT USED TO BE CHECKED BY `toBaseSql`, WHICH INLINED IT. That function
 * validates against ISO 4217 because it interpolates the code into SQL, and a
 * currency comes off a profile the reader can type into. The reporting port
 * BINDS it instead — see `src/storage/sqlite/sql/monthly-spend.sql` — so there
 * is no injection left to prevent, and the check would have been quietly
 * dropped along with the interpolation.
 *
 * IT IS STILL WORTH MAKING, FOR THE OTHER REASON. A code no rate is ever quoted
 * against converts every row to nothing: `sum` over an empty set of rates is
 * null, so every figure becomes an unconverted count and every month reads as
 * "in a currency with no published rate". That is a silent hole rather than an
 * error, and the whole of this file's FX work exists because a silent hole is
 * the failure mode that survives.
 *
 * ALIASED FIRST, BECAUSE A BASE OF `USDT` IS A BASE OF `USD`. The queries
 * normalise each ROW's currency through the same alias table, and comparing an
 * un-aliased base against an aliased quote would take the long way round
 * through the rate table and disagree with `convert` — which is the case
 * `fx-sql.test.ts` pins under "THE ALIAS OF THE BASE CURRENCY IS ALSO ITSELF".
 */
function baseFor(currency: string): string {
  const code = normaliseCurrency((currency || PIVOT).toUpperCase());
  if (!isKnownCurrency(code)) {
    throw new Error(
      `not a currency code: ${currency}. The reporting currency comes from the `
      + "profile and every figure in the rollup is denominated in it, so a code "
      + "no rate is quoted against would convert every month to nothing.",
    );
  }
  return code;
}

const monthLabel = (m: string) => {
  const [y, mm] = m.split("-");
  return new Date(Number(y), Number(mm) - 1, 1)
    .toLocaleDateString("en-US", { month: "long", year: "numeric" });
};

/* ---------------------------------------------------------------------------
   WHO NEEDS HOW MANY MONTHS, and why this file grew three exports.

   `mergedPeriods` returned all of them and `getFinanceData` handed the lot to
   every page. Measured on the real database: 57 months, 81.2 kB of the 90.3 kB
   read model — NINETY PERCENT of it — and no consumer wanted more than six.
   Cashflow rendered exactly ONE month (1.8 kB) and shipped 57. Net worth
   shipped all 57 to compute a single committed-spend figure for the emergency
   runway. Portfolio, Subscriptions, Goals and Property carried them without
   reading them at all.

   Unlike the transactions bug this is waste, not wrongness — every month was
   reachable and the picker was instant. But a period is a MONTH, and months
   accrue with time rather than with effort, which is exactly the test in
   AGENTS.md for what must not be shipped whole: 57 today, 117 in five years.

   THE QUERY IS NOT THE PROBLEM AND IS NOT SPLIT. The rollup costs 24.5 ms for
   all 57 months and 23.6 ms for one, because the expensive part is aggregating
   the transactions, not returning the rows. Filtering it per month would buy a
   millisecond and would fork the `coversSources` shadowing logic — the subtlest
   correctness rule in this file — into two implementations. So there is still
   ONE rollup, memoised per request, and the three exports are three views of
   it. What changes is what crosses the wire.
--------------------------------------------------------------------------- */

/** A month, with no lines: enough to label a picker, 77 bytes instead of 1.8 kB. */
export type MonthRef = Pick<Period,
  "id" | "label" | "shortLabel" | "coverage" | "coverageNote" | "derived">;

/** Every month that exists, for the picker. */
export async function monthIndex(scope: Scope): Promise<MonthRef[]> {
  return (await allPeriods(scope)).map((p) => ({
    id: p.id, label: p.label, shortLabel: p.shortLabel,
    coverage: p.coverage, coverageNote: p.coverageNote, derived: p.derived,
  }));
}

/**
 * One month, in full.
 *
 * Falls back to the most recent rather than returning nothing, so a stale link
 * or a hand-edited `?month=` lands on a real month instead of an empty page —
 * the same clamp the transactions pager applies to `?page=999999`.
 */
export async function periodFor(scope: Scope, id?: string): Promise<Period | undefined> {
  const all = await allPeriods(scope);
  return (id ? all.find((p) => p.id === id) : undefined) ?? all[0];
}

/**
 * The most recent N months, in full.
 *
 * Twelve by default. Signals draws a six-month trend and then looks for the most
 * recent FULL month, which the current partial month is not — so the window has
 * to be wider than the chart or a run of partial months would leave it with
 * nothing to measure against.
 */
export async function recentPeriods(scope: Scope, n = 12): Promise<Period[]> {
  return (await allPeriods(scope)).slice(0, n);
}

/**
 * The single rollup everything above is a view of. Memoised per request.
 *
 * THE PROMISE IS WHAT IS CACHED, NOT THE ARRAY, and that is the right way round
 * rather than an accident of `memo` being synchronous. Three callers on one page
 * ask for this; caching the promise means the second and third join the first
 * query instead of starting their own, which is what `memo` was written for —
 * the overview took 1.9 seconds because the same analyses ran three times.
 * Caching the resolved array would need an await inside `memo` and would let two
 * callers race past the `has` check before either had stored anything.
 */
function allPeriods(scope: Scope): Promise<Period[]> {
  return memo(`periods:${scope.userId}`, () => mergedPeriods(scope));
}

/**
 * The most recent N months WITH their income streams, for the one page that draws
 * them (the Overview's income section). "Each tab computes only what it shows":
 * the streams are one more aggregate over every credit, so the shared rollup every
 * other page reads does not run it, and this is a second memoised rollup that
 * does. Same months, same shadowing, one extra column of rows.
 */
export async function recentPeriodsWithStreams(scope: Scope, n = 12): Promise<Period[]> {
  return (await memo(`periods-streams:${scope.userId}`, () => mergedPeriods(scope, { streams: true }))).slice(0, n);
}

/**
 * One month's income by Category, for the institutions whose transactions are
 * ADDITIVE to the month (the same set `netIncome` sums), so these rows and that
 * total describe the same credits. A group that could not be converted is left
 * out for the same reason the total leaves it out: its amount is not a figure.
 */
function streamsOf(
  rows: MonthlyIncomeStream[], month: string, additive: string[],
): NonNullable<Period["streams"]> {
  const by = new Map<string, { categoryId: string | null; category: string | null; bucket: string | null; amount: number }>();
  for (const r of rows) {
    if (r.month !== month || !additive.includes(r.institution) || r.total == null) continue;
    const key = r.categoryId ?? "\u0000none";
    const prev = by.get(key);
    if (prev) prev.amount += r.total;
    else by.set(key, { categoryId: r.categoryId, category: r.category, bucket: r.bucket, amount: r.total });
  }
  return [...by.values()]
    .map((s) => ({ ...s, amount: round2(s.amount) }))
    .sort((a, b) => b.amount - a.amount);
}

/* WHICH MONTHS EACH SPENDING SOURCE REACHES, from its own rows.

   A spending source is a bank or a card: a broker's rows (a dividend, a sale) say
   nothing about whether a month's spending was imported, and they were what made
   months before the only bank's history look like months of no spending. A source
   reaches a month from its first row to its last, and past its last while it is
   still connected (a source that syncs has simply not been asked yet). A source's
   months are its OWN ROW DATES (`sourceMonths`), not the months its rows sum to
   something in: a month holding only a refund sums to nothing in spend and income
   and used to vanish from the span, so a bank's last month read as "no bank data".
   By MONTH, not day: a month holding a source's first row is only partly covered,
   which is exactly what "partial" says. A source that has gone quiet and has no connection
   is indistinguishable from one that was closed, so it is named rather than
   assumed finished. CONNECTED MEANS BY EITHER ROUTE, over `listAll()`: a bank read
   through the Aggregator needs no adapter, as in `sourceSyncsFor`. */
export function spendingCoverage(
  sourceMonths: readonly SourceMonth[], connections: readonly ConnectionSummary[], spend: readonly MonthlySpend[],
) {
  // A broker card proves spending in that month alone. Trades do not extend its reach.
  const cardMonths = new Set(spend.filter((r) => INVESTMENT_INSTITUTIONS.has(r.institution)
    && r.day == null && r.bucket !== "invest" && (r.amount ?? 0) > 0).map((r) => r.month));
  const spendingSpan = new Map<string, { first: string; last: string }>();
  for (const r of sourceMonths) {
    if (INVESTMENT_INSTITUTIONS.has(r.institution)) continue;
    const span = spendingSpan.get(r.institution);
    if (!span) spendingSpan.set(r.institution, { first: r.month, last: r.month });
    else {
      if (r.month < span.first) span.first = r.month;
      if (r.month > span.last) span.last = r.month;
    }
  }
  const stillConnected = new Set(
    importingConnections(connections)
      .filter((c) => c.status !== "unconfigured" && (c.route === AGGREGATOR_ROUTE || getAdapter(c.sourceId)?.kind === "api"))
      .map((c) => c.sourceId),
  );
  /* What stops a month being full, source by source, and whether NO source reaches it
     at all. Only asked of a month built from transactions alone; an aggregate month
     keeps the rule below. A reader with no spending source has no history that could
     be short, so nothing is flagged for them. */
  const spendingGap = (month: string) => {
    const missing: string[] = [];
    let reached = cardMonths.has(month);
    for (const [src, { first, last }] of spendingSpan) {
      const connected = stillConnected.has(src);
      const name = getAdapter(src)?.name ?? src;
      if (first <= month && (month <= last || connected)) reached = true;
      if (first < month && (month < last || connected)) continue;
      missing.push(
        first > month ? `${name} has no rows before ${monthLabel(first)}`
          : first === month ? `${name}'s history starts in this month`
            : `${name} has no rows after ${monthLabel(last)} and is not connected`,
      );
    }
    return { missing, noData: spendingSpan.size > 0 && !reached };
  };
  return { spendingGap, hasSpendingSource: spendingSpan.size > 0 };
}

/**
 * Whether some spending source reaches `month`, for the figures that average over
 * months (the Budget's typical month). The same rule as `Period.noSpendingData`, asked
 * of ANY month rather than only a month the rollup has a row for: a month after a
 * bank's last row with nothing else in it has no period, and is a gap all the same.
 * True for a reader with no spending source at all, because nothing could be short.
 */
export async function spendingReach(scope: Scope): Promise<(month: string) => boolean> {
  const base = baseFor(await getBaseCurrency(scope));
  const [sourceMonths, connections, txSpend] = await Promise.all([
    scope.store.reports.sourceMonths(), scope.store.connections.listAll(),
    scope.store.reports.monthlySpend(base, INVESTMENT_INSTITUTION_LIST),
  ]);
  const { spendingGap } = spendingCoverage(sourceMonths, connections, txSpend);
  return (month) => !spendingGap(month).noData;
}

/**
 * `through` (#152) reads only rows dated on or before it, inclusive. It is how the
 * Wrapped cutoff's month is summed as a PARTIAL month by the same reads and the
 * same shadowing as every whole one; a caller passing it must not memoise the
 * result under the shared key, which `allPeriods` keeps for the full history.
 */
export async function mergedPeriods(
  scope: Scope, opts: { streams?: boolean; through?: string } = {},
): Promise<Period[]> {
  /* ---------------------------------------------------------------------------
     EVERY AMOUNT BELOW IS CONVERTED, AT ITS OWN DATE, BEFORE IT IS SUMMED — AND
     SINCE khipu-private#143 THE CONVERSION IS IN THE QUERY FILES RATHER THAN IN THIS ONE.

     Until it existed at all the queries summed raw amounts and the reader's
     currency was assumed. A Brazilian brokerage transfer of R$10,000 arrived in
     a euro Sankey as €10,000 — five times too big, on the largest chart in the
     app, on a month whose "Investment" bar then read over 100% of net income.
     Nothing on screen said a currency had been assumed, which is the property
     that makes this class of bug survive.

     WHAT MOVED AND WHAT DID NOT. The three statements that used to be built here
     as template literals — spending off the allocations view, income and payers
     off the transactions table — are now `monthlySpend`, `monthlyIncome` and
     `monthlyPayers` on the reporting port, with a SQLite and a Postgres body
     each. ADR-0004 is why: those queries "carry the domain knowledge — FX
     handling, split allocation, the `HAVING` workaround, the allocation logic —
     and raw SQL pastes straight into `sqlc` when the backend moves to Go".
     Everything below the reads is arithmetic and merging, which is exactly the
     part a Go rewrite would rewrite anyway, so it stays here.

     THE BASE CURRENCY IS NOW AN ARGUMENT AND WAS AN INTERPOLATION. It could not
     stay inlined: a `.sql` file cannot be generated per call and still be a file
     `sqlc` can be pointed at. `baseFor` above is what kept the validation that
     the interpolation used to justify.

     WHAT WILL NOT CONVERT IS STILL COUNTED, because SUM ignores NULL and a
     currency with no published rate would otherwise leave the totals as quietly
     as it used to join them wrong.

     FOUR READS IN PARALLEL, WHICH THE SYNCHRONOUS VERSION COULD NOT DO. They are
     independent, and on Postgres each is a pool checkout and a round trip —
     `max: 10`, so four is comfortable. On SQLite `better-sqlite3` is synchronous
     underneath, so `Promise.all` runs them one after another and costs nothing
     either way. The base currency has to be known first, because three of the
     four take it.
  --------------------------------------------------------------------------- */
  /* THE BASE COMES FROM THE PROFILE READ, NOT FROM A REPORT. It came off
     `reports.baseCurrency()` until khipu-private#174, which deleted that method: it read
     `meta.currency` through a `.sql` file with its own `coalesce` default while
     `getProfile` read the same column with its own `??` default, and the SQL
     file's comment warned in capitals that the two had to keep agreeing. Two
     readers of one column agreeing by discipline is a disagreement waiting to
     happen, so there is one reader. `getBaseCurrency` and not `getProfile`
     because this wants three letters, not a jurisdiction estimate. */
  const base = baseFor(await getBaseCurrency(scope));

  const [txSpend, txIncome, txStreams, txPayers, txOwn, sourceMonths, cats, periods, lines, connections] = await Promise.all([
    scope.store.reports.monthlySpend(base, INVESTMENT_INSTITUTION_LIST, opts.through),
    scope.store.reports.monthlyIncome(base, INCOME_FLOOR, INVESTMENT_INSTITUTION_LIST, opts.through),
    opts.streams ? scope.store.reports.monthlyIncomeStreams(base, INCOME_FLOOR, INVESTMENT_INSTITUTION_LIST, opts.through) : Promise.resolve([]),
    scope.store.reports.monthlyPayers(base, INCOME_FLOOR, INVESTMENT_INSTITUTION_LIST, opts.through),
    /* THE LEGS NO READ ABOVE INCLUDES, because they are internal: money moved to or
       from an account Khipu does not hold. Named on the month so the rate is not
       read as if it saw them (`lib/own-transfers.ts`). */
    scope.store.reports.ownTransfers(base, opts.through),
    /* WHICH MONTHS EACH SOURCE HAS ROWS IN, for coverage. Not read off the sums above:
       a month holding only a refund sums to nothing in all of them. */
    scope.store.reports.sourceMonths(opts.through),
    /* WHICH CATEGORY A HAND-TYPED NAME MEANS (khipu-private#79).

       `period_lines` stores a category as free text and HAS NO ID COLUMN — not
       an oversight, and not something to migrate. Someone sat with a paper
       statement and typed "Coffee" months before a category called Coffee
       existed, so there never was an id to store. Since khipu-private#71 the tree has a
       second level, and a line that cannot say which node it means cannot be
       drawn under a parent, ranked with its siblings, or matched to a budget on
       a renamed category. The name is the only join available, so the name is
       the join — and it is done here rather than in SQL because `findByName`
       slugs and compares rather than matching bytes. */
    scope.store.reports.categoryNodes(),
    scope.store.periods.list(),
    scope.store.periods.lines(),
    /* WHICH SOURCES STILL FEED THE FIGURES, for a month's coverage below. */
    scope.store.connections.listAll(),
  ]);

  /* ---------------------------------------------------------------------------
     WHAT COULD NOT BE CONVERTED, PER MONTH.

     SUM SKIPS NULL, so a currency with no published rate leaves a total as
     silently as an unconverted one used to join it wrong — same failure, opposite
     direction, and the second is only better because it is smaller. A month that
     is short by a transaction has to be able to say so.
  --------------------------------------------------------------------------- */
  const unconverted = new Map<string, number>();
  for (const r of [...txSpend, ...txIncome]) {
    if (r.unconverted) unconverted.set(r.month, (unconverted.get(r.month) ?? 0) + r.unconverted);
  }

  /* MEMOISED ON THE NAME, because the same handful of names recurs in every one
     of the reconstructed months and `findByName` slugs the whole list on each
     call. Fifty-seven months of aggregate lines against forty categories is
     tens of thousands of regex passes for a few dozen distinct answers. */
  const matched = new Map<string, string | undefined>();
  const idForName = (name: string): string | undefined => {
    if (!matched.has(name)) matched.set(name, findByName(cats, name)?.id);
    return matched.get(name);
  };

  /* MATCH ON `key`, NOT ON `id`.
   *
   * `periods.id` used to BE the month — "2026-05" — and became a surrogate
   * UUID in the multi-tenancy migration, with the month moving to `key`. These
   * two comparisons were left pointing at `id`, so a UUID was tested against
   * /^\d{4}-\d{2}$/ and against a month string: never equal, no error.
   *
   * The damage was silent and not cosmetic. `agg` was undefined for every
   * month, so the reconstructed May and June aggregates were dropped from the
   * rollup entirely and every month rendered as "partial" — while the average
   * card still described May and June as "the two months with complete
   * coverage", because that text comes from a stored period row. Two
   * statements on one screen, contradicting each other, both wrong. */
  const months = new Set<string>([
    ...txSpend.map((r) => r.month),
    // Income months too. A month with earnings and no spending is unusual but
    // real — a first month, a sabbatical, a period covered entirely by a card
    // that is settled later — and building the month list from spending alone
    // made it vanish from the app entirely rather than show as a month that
    // happened to have no outgoings.
    ...txIncome.map((r) => r.month),
    ...periods.filter((p) => !p.isDerived && /^\d{4}-\d{2}$/.test(p.key)).map((p) => p.key),
  ]);

  const out: Period[] = [];
  const nowMonth = new Date().toISOString().slice(0, 7);

  const { spendingGap, hasSpendingSource } = spendingCoverage(sourceMonths, connections, txSpend);

  /* Which institutions have real transactions in a given month.
   *
   * Used to decide whether a hand-reconstructed aggregate is still worth
   * preferring. It is not, once the importers cover the same ground. */
  /* A REFUND IS NOT PROOF THAT A SOURCE'S MONTH WAS IMPORTED. The spend query returns a group
     whatever it nets to, so a refund can net a charge elsewhere. Only a group that spent
     something, one holding a DEBIT no rate converts, and a trade (it has a `day`; a Category merely
     named like the trade row has none) count here: otherwise one imported refund retired a
     reconstructed month and left nothing to show in its place. A refund no rate converts is still
     counted in `unconverted`, which discloses it, but it is not a debit and proves nothing. */
  const sourcesWithTx = new Map<string, Set<string>>();
  const spentRows = txSpend.filter((r) => r.day != null || r.unconvertedDebits > 0 || (r.amount ?? 0) > 0);
  for (const r of [...spentRows, ...txIncome]) {
    const set = sourcesWithTx.get(r.month) ?? new Set<string>();
    set.add(r.institution);
    sourcesWithTx.set(r.month, set);
  }

  /* COVERAGE FIRST, THEN THE SWITCH WINDOW, OVER EVERY TRADE THERE IS.
     A covered institution's trades are inside an aggregate already, so they are
     dropped per month before anything is netted. What is left is netted by DATE
     (`netTradesByMonth`, ADR-0028): a month's buys and sells net, and what it sold
     beyond that offsets later buys only within `SWITCH_WINDOW_DAYS`, so a month's figure is a function of the trade history
     and not of the months a page asks for. The query returns every trade day, so
     this runs over all of them before a page slices the result. */
  /* ONE DEFINITION OF A MONTH'S COVERAGE, asked by the trade pass here and by the
     month loop below. It was written out twice, and the two copies had to change
     together or trades were netted under a different coverage from the lines beside
     them. Memoised, since both ask about every month. */
  const coverageMemo = new Map<string, ReturnType<typeof computeCoverage>>();
  const computeCoverage = (month: string) => {
    const stored = periods.find((p) => p.key === month && !p.isDerived);
    const claims = (stored?.coversSources ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const live = sourcesWithTx.get(month) ?? new Set<string>();
    const superseded = claims.length > 0 && claims.every((src) => live.has(src));
    return { stored, claims, superseded, covered: new Set(superseded ? [] : claims) };
  };
  const coverage = (month: string) => {
    if (!coverageMemo.has(month)) coverageMemo.set(month, computeCoverage(month));
    return coverageMemo.get(month)!;
  };

  /* One walk over the rows, not one per month: the trade rows were found by
     scanning every spend row for every month. */
  const tradeDays: TradeDay[] = [];
  for (const r of txSpend) {
    /* A TRADE IS A ROW WITH A `day`. Its label is only a name: a Category the reader called the same
       would have been netted as a sale. */
    if (r.day == null || coverage(r.month).covered.has(r.institution)) continue;
    tradeDays.push({ day: r.day ?? `${r.month}-01`, net: r.amount ?? 0 });
  }
  const tradeFigures = netTradesByMonth(tradeDays);
  /* A MONTH WITH ONLY TRADES, OR ONLY LEGS TO ACCOUNTS KHIPU DOES NOT HOLD, IS STILL
     A MONTH. The set above is built from spending and income, so a month whose
     only activity was a sale lost its "net sales" note and a month whose only
     activity was an own-name transfer lost its gap notice: the figure ADR-0028
     and ADR-0029 say must be named vanished with the month. */
  for (const m of tradeFigures.keys()) months.add(m);
  for (const r of txOwn) months.add(r.month);

  for (const month of [...months].sort().reverse()) {
    const { stored, claims, superseded, covered } = coverage(month);

    /* RETIRE AN AGGREGATE ONCE THE TRANSACTIONS CATCH UP.
     *
     * These rows were reconstructed by hand from PDFs before any importer
     * existed, and `coversSources` exists so that live transactions from a
     * source the aggregate already accounts for are not added on top. That is
     * the right behaviour while the aggregate is the better record.
     *
     * It stops being right the moment every source it covers is imported. It
     * cost real trust: an aggregate month reported a modest income, so a
     * single large payment sitting in the imported data was shadowed out of
     * the total. Nothing was missing from the database and nothing errored —
     * the screen simply preferred a worse number, and the only clue was that
     * the user happened to remember the payment.
     *
     * So: if every source the aggregate claims to cover now has transactions
     * in that month, ignore the aggregate and derive the month from what
     * actually happened. */
    const agg = superseded ? undefined : stored;

    /* KEYED ON THE CATEGORY, FALLING BACK TO ITS NAME — and the fallback is not
       a convenience, it is the whole design.

       This was keyed on the NAME alone, so `Food & drinks › Coffee` and `Office
       › Coffee` collapsed into one line carrying whichever id arrived first.
       Every reader downstream got one line where there were two, and no
       labelling in a view could separate them again.

       THE ID ALONE WOULD HAVE BEEN WORSE, AND WAS, UNTIL khipu-private#79. A month typed off
       a paper statement stores a name and nothing else; keying on the id would
       have stopped it combining with the imported transactions for the same
       Category, and every reconstructed month would have doubled. khipu-private#79 gives
       such a line the matched id, so the two routes meet on it — while a line
       whose name matches nothing, or matches two Categories, still has no id,
       keys on its name, and stays the separate thing it honestly is.

       `Uncategorised` and `Into <broker>` are synthesised and have no Category
       at all; they key on their names, which is also how `mergedPeriods` finds
       one of them again to write its note. */
    const byCategory = new Map<
      string,
      { name: string; bucket: string; amount: number; categoryId?: string; reconstructed?: boolean }
    >();
    const add = (
      category: string, bucket: string, amount: number,
      categoryId?: string | null, reconstructed = false,
    ) => {
      const key = categoryId ?? category;
      const prev = byCategory.get(key);
      if (prev) {
        prev.amount += amount;
        /* A LINE THAT IS PART HAND-TYPED IS HAND-TYPED. Where an aggregate and
           derived transactions merge under one name, the figure is no longer a
           sum of rows anybody can point at, so it cannot claim to be a parent's
           directly-filed spend either. */
        if (reconstructed) prev.reconstructed = true;
        /* Keep whichever id we get, so a budget can still match when a
           reconstructed line and a derived one are combined. Since khipu-private#79 a
           reconstructed line usually arrives with one already, matched on its
           name; it still will not when the name is unknown to the tree or is
           shared by two Categories, and a derived line's id fills that in. The
           two cannot disagree — a name two Categories answer to matches
           neither, so an id only arrives here when it is the only candidate. */
        prev.categoryId ??= categoryId ?? undefined;
      } else {
        byCategory.set(key, {
          name: category, bucket, amount, categoryId: categoryId ?? undefined,
          ...(reconstructed ? { reconstructed: true } : {}),
        });
      }
    };

    /* 1. the aggregate, where one exists
     *
     * ITS BUCKET IS THE ONE THAT WAS TYPED, NOT THE MATCHED CATEGORY'S, and the
     * asymmetry is the point of the whole ticket: matching says WHERE a line
     * sits, never WHAT it sums to. A reconstruction is the only surviving record
     * of a month before the importers existed and cannot be re-derived from
     * anything, so taking the Category's bucket would restate that month's
     * savings rate — silently, because a total that is wrong by a line still
     * looks like a total. An unmatched name gets no id and stays a top-level
     * line of its own, which is both the pre-existing behaviour and the right
     * one: refusing the line would block someone reconstructing a month, and
     * creating a Category from it would grow their list from typos. */
    if (agg) {
      for (const l of lines.filter((x) => x.periodId === agg.id)) {
        add(l.category, l.bucket, l.amount, idForName(l.category), true);
      }
    }

    /* 2. transactions ONLY from sources the aggregate does not already cover
     *
     * Built from spending, income and own-name legs. Taking it from spending alone meant
     * a month with earnings and no outgoings had no additive sources at all,
     * so its income was filtered to nothing and the month then failed the
     * "anything to say?" test and disappeared entirely. */
    const txSources = new Set([
      ...txSpend.filter((r) => r.month === month).map((r) => r.institution),
      ...txIncome.filter((r) => r.month === month).map((r) => r.institution),
      ...txOwn.filter((r) => r.month === month).map((r) => r.institution),
    ]);
    const additive = [...txSources].filter((src) => !covered.has(src));
    const trade = tradeFigures.get(month) ?? { amount: 0, netSales: 0 };
    const netSales = trade.netSales;
    if (trade.amount > 0.005) add("Investments, net of sales", "invest", trade.amount);
    /* A CATEGORY IS NETTED ACROSS INSTITUTIONS BEFORE A NEGATIVE TOTAL IS DROPPED.
       The query keeps an institution's subtotal whatever its sign, so a refund at one
       bank reduces a charge at another here as it does in Budget (`categorySpend`
       groups across institutions). Dropping each institution's negative subtotal
       first read €100 where Budget read €40. A Category whose refunds exceed its
       charges is dropped, as a card's always was. */
    const spent = new Map<string, { category: string; bucket: string; amount: number; categoryId?: string | null }>();
    for (const r of txSpend) {
      /* A GROUP KEPT ONLY TO BE COUNTED IS NOT A LINE. Its amount is NULL — every
         row in it was unconvertible — and adding it would put a category on the
         chart with no figure in it, or worse, NaN through the arithmetic below.
         The coverage note is where it is accounted for. */
      if (r.amount == null || r.day != null) continue;
      if (r.month !== month || !additive.includes(r.institution)) continue;
      // Unfiled card credits can only offset charges in their own institution subtotal.
      if (r.categoryId == null && r.amount <= 0) continue;
      const key = r.categoryId ?? r.category;
      const prev = spent.get(key);
      if (prev) prev.amount += r.amount;
      else spent.set(key, { category: r.category, bucket: r.bucket, amount: r.amount, categoryId: r.categoryId });
    }
    for (const s of spent.values()) {
      if (s.amount > 0) add(s.category, s.bucket, s.amount, s.categoryId);
    }

    /* ONLY THE ADDITIVE SOURCES, like the income beside it: a shadowed institution's
       legs are inside an aggregate's figures already, and an aggregate was typed
       with whatever its author counted as income. A row with no rate is not in the
       sum, so without its count a floor could be mistaken for the whole gap. */
    let ownIn = 0, ownOut = 0, ownUnconverted = 0;
    for (const r of txOwn) {
      if (r.month !== month || !additive.includes(r.institution)) continue;
      ownIn += r.inflow;
      ownOut += r.outflow;
      ownUnconverted += r.unconverted;
    }

    /* WHAT THE FIGURES BELOW ARE SHORT BY, BY BUCKET, from the additive Sources only: a
       shadowed Source's rows are inside the aggregate already, so a missing rate there
       leaves no total short. The note further down counts every row, as it always has. */
    const short = { income: 0, spend: 0, invest: 0 };
    for (const r of txSpend) {
      if (r.month !== month || !r.unconverted || !additive.includes(r.institution)) continue;
      short[r.bucket === "invest" ? "invest" : "spend"] += r.unconverted;
    }
    for (const r of txIncome) {
      if (r.month === month && r.unconverted && additive.includes(r.institution)) short.income += r.unconverted;
    }

    const txInc = txIncome
      .filter((r) => r.month === month && additive.includes(r.institution))
      // Same reason as the spending loop above: a NULL total is a group kept to
      // be counted, and adding it would make the whole month's income NaN.
      .reduce((sum, r) => sum + (r.total ?? 0), 0);
    const netIncome = (agg?.netIncome ?? 0) + txInc;

    /* A MONTH WHOSE REFUNDS COVER ITS SPENDING IS STILL A MONTH: a refund exists, and nothing it
       netted against left a line. Dropped, it read as a month in which nothing happened. A ROW THAT
       IS NOT A REFUND DOES NOT MAKE ONE: a lone zero has `refunds` 0, so it stays absent, as on `main`. */
    const refundedAway = byCategory.size === 0 && !(unconverted.get(month) ?? 0) && txSpend.some((r) =>
      r.month === month && r.day == null && additive.includes(r.institution) && r.categoryId != null && r.refunds > 0);

    /* A month may legitimately have income and no spending. Only skip it when
       there is nothing at all to say — building the month list from spending
       alone made such a month disappear from the app rather than show as one
       with no outgoings.

       AND "NOTHING TO SAY" IS NOT THE SAME AS "NOTHING CONVERTED". A month whose
       only activity was in a currency with no published rate has no lines and no
       income, and dropping it here put it back in exactly the hole the spend
       query returns its group to keep it out of: absent from the app entirely, which
       reads as a month in which nothing happened. It has one thing to say, and
       the note below is it. */
    if (
      byCategory.size === 0 && netIncome === 0 && !(unconverted.get(month) ?? 0)
      && trade.amount <= 0.005 && netSales <= 0.005 && ownIn === 0 && ownOut === 0 && ownUnconverted === 0
      && !refundedAway
    ) continue;

    /* The same rows the total is built from, kept as a breakdown.
       Only the ADDITIVE sources, exactly as above — anything shadowed by an
       aggregate is already inside its total and would be counted twice here
       too, which is the failure this whole file exists to avoid. */
    const payers = new Map<string, number>();
    for (const r of txPayers) {
      if (r.month !== month || !additive.includes(r.institution)) continue;
      /* THE THIRD PLACE A NULL TOTAL HAS TO BE STOPPED, and the one where it
         would have been hardest to see. Every row in this group was in a currency
         with no rate, so there is no figure to attribute. Added in, it makes this
         payer NaN — which the filter below drops, quietly — and `attributed` NaN
         with it, so the "payer not recorded" remainder silently disappears for
         the whole month. No error, one line missing, nothing to trace it to. */
      if (r.total == null) continue;
      const name = r.category ?? r.payer ?? r.description.split(/\s+[—-]\s+/)[0] ?? "Unattributed";
      payers.set(name, (payers.get(name) ?? 0) + r.total);
    }
    /* An aggregate contributes a total with nothing behind it. Naming that
       remainder honestly beats attributing it to whoever happens to be
       largest. */
    const attributed = [...payers.values()].reduce((a, b) => a + b, 0);
    const remainder = Math.round((netIncome - attributed) * 100) / 100;
    if (remainder > 0.01) payers.set("Reconstructed — payer not recorded", remainder);

    const income = [...payers.entries()]
      .map(([source, amount]) => ({ source, amount: Math.round(amount * 100) / 100 }))
      .filter((x) => x.amount > 0)
      .sort((a, b) => b.amount - a.amount);

    const shadowed = [...txSources].filter((src) => covered.has(src));
    const isCurrent = month === nowMonth;

    const notesFirst: string[] = [];
    const parts: string[] = [];
    if (agg) parts.push(`${[...covered].join(" + ") || "manual"} (reconstructed)`);
    if (additive.length) parts.push(`${additive.join(" + ")} (live)`);

    if (superseded) {
      notesFirst.push(
        `Every source the reconstructed figures covered (${claims.join(", ")}) is now imported, ` +
        `so this month is built from the transactions themselves rather than from the earlier ` +
        `hand-entered summary.`,
      );
    }

    const notes: string[] = [];
    if (refundedAway) notes.push("Refunds cover this month's spending, so no spending is listed.");
    /* THE SOURCES THAT DO NOT REACH THIS MONTH ARE NAMED. A month built from
       transactions is full only when every spending source covers it, and a month
       none of them reaches is not one of no spending: it is a gap in the data. */
    const fromTransactions = !agg && !superseded && !isCurrent;
    const gapNow = fromTransactions ? spendingGap(month) : undefined;
    if (gapNow?.missing.length) {
      notes.push(
        gapNow.noData
          ? `No bank or card has data for this month — a gap in the data, not a month of no spending: ${gapNow.missing.join("; ")}.`
          : `Not every source reaches this month: ${gapNow.missing.join("; ")}.`,
      );
    }
    if (shadowed.length) {
      notes.push(
        `${shadowed.join(", ")} transactions exist for this month but are already inside the ` +
        `reconstructed figures — shown as detail under Transactions, not added again here.`,
      );
    }
    /* A MONTH THAT IS SHORT BY A TRANSACTION SAYS SO, on the coverage note that
       already exists for exactly this kind of admission. Without it a total that
       silently omits an unpriceable currency is indistinguishable from one that
       covers everything — and it is the same defect as adding it unconverted,
       only smaller and harder to notice. */
    const noRate = unconverted.get(month) ?? 0;
    if (noRate > 0) {
      notes.push(
        `${noRate === 1 ? "One transaction is" : `${noRate} transactions are`} in a currency with `
        + `no published rate on the day, so ${noRate === 1 ? "it is" : "they are"} not in these `
        + `figures. Everything else is converted at the rate on its own date.`,
      );
    }
    /* A BROKER DEPOSIT WITH NO BANK LEG IS NAMED, NOT HIDDEN. It is the owner
       moving own money to a broker (or back), so it is neither income nor spend
       — but a reader comparing this month to the broker's statement should be
       told it was left out rather than have to guess why a €2,000 credit is not
       among the earnings. Only the additive sources, exactly as the income above:
       a shadowed institution's rows are inside an aggregate already. */
    const brokerRows = txIncome.filter((r) => r.month === month && additive.includes(r.institution));
    const brokerDeposits = brokerRows.reduce((n, r) => n + r.brokerDeposits, 0);
    const brokerAmount = brokerRows.reduce((n, r) => n + (r.brokerDepositsAmount ?? 0), 0);
    if (brokerDeposits > 0) {
      /* AN AMOUNT AND A DIRECTION, NOT A BARE COUNT: "1, excluded" gave the reader
         nothing to check against the broker's statement. These are credits to the
         broker's account, so the money arrived there. */
      notes.push(
        `Broker deposits without a bank leg: ${brokerDeposits}`
        + `${brokerAmount > 0.005 ? `, ${money(Math.round(brokerAmount), base)} arriving at the broker` : ""}`
        + ` — left out of income and spending.`,
      );
    }
    if (isCurrent) notes.push("Current month, still in progress.");

    const uncategorised = byCategory.get("Uncategorised");

    out.push({
      id: month,
      label: monthLabel(month),
      shortLabel: monthLabel(month).split(" ")[0]!.slice(0, 3),
      coverage: (agg || superseded
        ? !isCurrent
        : fromTransactions && hasSpendingSource && gapNow!.missing.length === 0
      ) ? "full" : "partial",
      ...(gapNow?.noData ? { noSpendingData: true as const } : {}),
      coverageNote: [...notesFirst, ...notes].length || parts.length
        ? `${parts.join(" · ")}${[...notesFirst, ...notes].length ? (parts.length ? " — " : "") + [...notesFirst, ...notes].join(" ") : ""}`
        : undefined,
      /* PLAIN TEXT, NOT HTML. The note is rendered through WithAmounts in
         Cashflow.tsx, so amounts it contains are blurred in privacy mode.
         The €-symbol was hardcoded before (khipu-private#369 B3); it now uses the base
         currency so a non-euro household sees their own symbol. */
      note: agg?.note ?? (uncategorised
        ? `${money(Math.round(uncategorised.amount), base)} is still uncategorised. ` +
          `Open Transactions, filter to uncategorised and add a rule — ` +
          `these totals update as soon as you do.`
        : undefined),
      netIncome: Math.round(netIncome * 100) / 100,
      income: income.length ? income : undefined,
      ...(opts.streams ? { streams: streamsOf(txStreams, month, additive) } : {}),
      derived: false,
      /* WHICH SOURCES A STORED AGGREGATE IN THIS MONTH ALREADY ACCOUNTS FOR (#152), present
         only when one was used. Wrapped reads it to refuse a partial month an aggregate
         claims: an aggregate is a whole month's figure and cannot be cut at a date. */
      ...(agg ? { covers: [...covered] } : {}),
      ...(netSales > 0.005 ? { netSales: Math.round(netSales * 100) / 100 } : {}),
      ...(short.income + short.spend + short.invest > 0 ? { unconverted: short } : {}),
      ...(ownIn + ownOut > 0.005 || ownUnconverted > 0
        ? { ownTransfers: { in: Math.round(ownIn * 100) / 100, out: Math.round(ownOut * 100) / 100, currency: base, ...(ownUnconverted ? { unconverted: ownUnconverted } : {}) } }
        : {}),
      lines: [...byCategory.values()]
        .map((v) => ({
          category: v.name,
          categoryId: v.categoryId,
          amount: Math.round(v.amount * 100) / 100,
          bucket: v.bucket as "fixed" | "invest" | "variable",
          ...(v.reconstructed ? { reconstructed: true as const } : {}),
        }))
        .sort((a, b) => b.amount - a.amount),
    });
  }

  /* Synthesised periods — an average, say — pass through, listed first.
   *
   * Unless they too have been superseded. The stored "May–June average" was
   * computed by hand from the same reconstruction as the monthly aggregates,
   * so once those months come from transactions it is an average of numbers
   * that are no longer on screen: it claimed a small income for a pair of
   * months now totalling several times that. Showing a stale average beside fresh months
   * is worse than showing no average, so it is dropped rather than guessed at.
   *
   * Recomputing one properly is worth doing and is NOT done here — a mean over
   * whichever months happen to be complete would be dominated by a single
   * single large one-off, and "typical month" is exactly what it must not mean. */
  for (const p of periods.filter((x) => x.isDerived)) {
    const claims = (p.coversSources ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const anyLive = [...sourcesWithTx.values()].reduce((acc, set) => {
      for (const v of set) acc.add(v);
      return acc;
    }, new Set<string>());
    if (claims.length && claims.every((src) => anyLive.has(src))) continue;

    const l = lines.filter((x) => x.periodId === p.id);
    if (!l.length) continue;
    out.unshift({
      id: p.key, label: p.label, shortLabel: p.shortLabel ?? undefined,
      coverage: (p.coverage === "partial" ? "partial" : "full") as "full" | "partial",
      coverageNote: p.coverageNote ?? undefined, note: p.note ?? undefined,
      netIncome: p.netIncome, derived: true,
      lines: l.map((x) => ({
        category: x.category, amount: x.amount,
        bucket: x.bucket as "fixed" | "invest" | "variable",
      })),
    });
  }

  return out;
}

/**
 * Whether this scope has a single transaction. Onboarding asks it.
 *
 * IT WAS `COUNT(*) > 0` AND IS NOW `EXISTS`, WHICH IS NOT A TIDY-UP. A count
 * scans every matching row to produce a number the caller immediately reduces
 * to a boolean; on a real database that is thirteen thousand rows against one.
 * The change happened here because the query moved into a file that had to be
 * written twice, which is the kind of second look a rewrite is worth.
 */
export function hasTransactions(scope: Scope): Promise<boolean> {
  return scope.store.reports.hasTransactions();
}
