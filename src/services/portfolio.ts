/* ---------------------------------------------------------------------------
   THE PORTFOLIO, AS A SERVICE (khipu-private#251, ADR-0009). Holdings, allocation, returns,
   dividends and lots, read by the Portfolio page and by `GET /holdings`,
   `/allocation`, `/performance`, `/dividends`, `/dividend-payments`, `/lots`,
   `/realised-gains` and `/refused-trades`
   through the same Operations, so a screen and an agent cannot disagree about
   what the portfolio is worth or what it has returned.

   THE SERVICE RETURNS THE DOMAIN, THE HANDLER DECIDES WHAT TO SAY. As
   `net-worth.ts` argues: whether a figure is stated or withheld is a decision
   about the wire, and the page says it its own way (`Hero`'s `withheld`). This
   file hands over `PortfolioSummary`, `Performance`, `DividendSummary` and the
   lot ledgers exactly as the libraries compute them, MWR's withheld reason
   included, untouched: only the solver knows which of its three reasons applies
   and rewording it here would put back the one blank that reason replaced.

   COST BASIS AND MARKET VALUE ARE TWO THINGS EVERYWHERE (AGENTS.md: `value` is
   cost basis, `marketValue` is market value). Nothing below adds them, picks one
   for the other, or lets a part-priced total stand in for a whole: that
   judgement is `analysePortfolio`'s (`gain` exists only when every position is
   priced) and is passed through as it is.

   THE LISTS THAT GROW PAGE BY OFFSET, AND SAY WHY. Lots, sales, refused trades and dividend
   payments are DERIVED on read (a ledger built from trades, a cadence read off
   payments) and no table holds them, so there is no keyset to seek on. What the
   pagination rule protects is that the client never receives the whole set and
   that the count it prints is the server's own; an offset into a derived,
   deterministically ordered list keeps both. The cursor is tied to its filter
   like every other (`lib/pagination/cursor.ts`) and a ledger that changed
   between two requests can at worst repeat or skip a row at the seam, never
   invent one.

   THE WRITE. `setManualMarketValue` moved here from `app/portfolio/actions.ts`
   unchanged in what it stores — a figure marked `manual`, which is what makes
   the next price sync leave it alone — and gained what an API caller needs and
   the form never did: a position that is not the caller's is NOT FOUND (the
   action silently updated nothing), and a currency other than the reporting one
   is refused rather than stored as if it were.
--------------------------------------------------------------------------- */
import { getFinanceData } from "@/db/queries";
import { analyseDividends, type DividendSummary, type Payment } from "@/lib/dividends";
import {
  lotHoldingStatus, parseDisposalWindow, recordDisposals, summariseDisposals, type LotHolding, type LotRefusal,
  type RealisedDisposal, type RealisedRefusal, type RealisedSummary, type RealisedYear,
} from "@/lib/lots";
import {
  clampLimit, decodeCursor, encodeCursor, fingerprint, InvalidCursor,
} from "@/lib/pagination/cursor";
import { analysePerformance, lotsFor, type Performance } from "@/lib/performance";
import {
  analysePortfolio, costOf, inferAssetClass, inferGeography, isCostUnknown, type Position, type PortfolioSummary,
} from "@/lib/portfolio";
import { defaultBenchmark } from "@/lib/prices/benchmark";
import { returnsWindow, type ReturnsKey, type ReturnsWindow } from "@/lib/returns-window";
import { getProfile } from "@/lib/profile";
import type { FinanceData } from "@/lib/schema";
import { portfolioHoldings } from "@/lib/selectors";
import { valueCurve, type ValueCurve } from "@/lib/value-curve";
import { readerSecurities } from "@/lib/prices/sync";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

export { InvalidCursor };
export type { LotHolding, LotRefusal, RealisedSummary };

/* ----------------------------- the summary reads ---------------------------- */

export type HoldingsData = {
  /** The reporting currency every figure below is in. */
  currency: string;
  summary: PortfolioSummary;
  /**
   * One per `summary.positions`, same order: what the position cost and the class
   * and geography it is filed under. The labels are INFERRED from the instrument's
   * name unless the source stated them, which `lib/portfolio` decides and an
   * adapter may not import, so the Service hands them over finished.
   */
  rows: Array<{ position: Position; cost: number; costUnknown: boolean; assetClass: string; geography: string }>;
};

async function summaryOf(ctx: Ctx): Promise<HoldingsData> {
  const data = await getFinanceData(ctx.scope);
  /* NAMED, not left as account ids: "9e24e0be-… holds 40%" is a sentence nobody
     can act on, and this is the same map the page's view builds. */
  const names = new Map(data.accounts.map((a) => [a.id, a.name]));
  const summary = analysePortfolio(portfolioHoldings(data), names);
  return {
    currency: data.meta.currency, summary,
    rows: summary.positions.map((p) => ({
      position: p, cost: costOf(p), costUnknown: isCostUnknown(p), assetClass: inferAssetClass(p), geography: inferGeography(p),
    })),
  };
}

/** Every position with its cost basis and its market value as two separate things. */
export const getHoldings = defineOperation({
  name: "getHoldings",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: (ctx: Ctx, _input: void): Promise<HoldingsData> => summaryOf(ctx),
});

/** Allocation by class, geography and broker, plus concentration, overlap and duplicates. */
export const getAllocation = defineOperation({
  name: "getAllocation",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: (ctx: Ctx, _input: void): Promise<HoldingsData> => summaryOf(ctx),
});

/* ------------------------------- performance -------------------------------- */

export type PerformanceData = {
  currency: string;
  /** Null when no trade is recorded: there is nothing to measure a return over. */
  performance: Performance | null;
  /** The benchmark it was compared against, if the reader has one that can be plotted. */
  benchmark: { symbol: string; label: string } | null;
};

async function performanceOf(ctx: Ctx): Promise<PerformanceData> {
  const bench = await defaultBenchmark(ctx.scope);
  return {
    currency: (await getProfile(ctx.scope)).currency,
    performance: await analysePerformance(ctx.scope, {
      benchmarkSymbol: bench?.symbol, benchmarkLabel: bench?.label,
    }),
    benchmark: bench ?? null,
  };
}

/** Time-weighted and money-weighted return, drawdown and risk. */
export const getPerformance = defineOperation({
  name: "getPerformance",
  permission: "khipu.portfolio.read",
  /* STILL A READ, though `analysePerformance` saves a Precomputed result: that
     save is a cache write (ADR-0050 § A Precomputed save is a cache write) —
     no figure changes, it is rebuildable, and a failure never fails the read. */
  kind: "read",
  run: (ctx: Ctx, _input: void): Promise<PerformanceData> => performanceOf(ctx),
});

export type PerformancePointsData = {
  currency: string;
  period: ReturnsKey;
  /** Null when no trade is recorded, exactly as `getPerformance` says it. */
  performance: Performance | null;
  window: ReturnsWindow | null;
};

/** The daily series behind the Returns chart, over one of the chart's own windows. */
export const getPerformancePoints = defineOperation({
  name: "getPerformancePoints",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: async (ctx: Ctx, input: { period: ReturnsKey }): Promise<PerformancePointsData> => {
    const { currency, performance } = await performanceOf(ctx);
    return {
      currency, period: input.period, performance,
      /* THE CHART'S OWN WINDOW, so a client never cuts or rebases a series itself
         and cannot disagree with the screen about where "one month" begins. */
      window: performance
        ? returnsWindow(performance.points, performance.benchmark, input.period, new Date())
        : null,
    };
  },
});

/* -------------------------------- dividends --------------------------------- */

export type DividendsData = {
  currency: string;
  summary: DividendSummary;
  /** Whether any payment is on record at all; with none, a rhythm cannot be read. */
  empty: boolean;
};

async function dividendsOf(ctx: Ctx): Promise<DividendsData> {
  const data = await getFinanceData(ctx.scope);
  const summary = await analyseDividends(ctx.scope, analysePortfolio(portfolioHoldings(data)).total);
  /* EMPTY MEANS NOTHING WAS RECORDED, not that nothing could be converted: a
     history entirely in a currency with no rate is withheld for that reason
     (`dividendsToWire`), never reported as "no dividend recorded yet". */
  return { currency: data.meta.currency, summary, empty: summary.payers.length === 0 && !summary.unconverted };
}

/** Totals, the twelve-month figures, each payer's cadence and the forward calendar. */
export const getDividends = defineOperation({
  name: "getDividends",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: (ctx: Ctx, _input: void): Promise<DividendsData> => dividendsOf(ctx),
});

export type PaymentRow = Payment;
export type ListInput = { limit?: number; cursor?: string };
export type Listed<T> = { rows: T[]; total: number; next: string | null };

const isOffset = (raw: unknown): number | null =>
  typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : null;

/** One page of a derived, ordered list, by offset; see the header for why not a keyset. */
function pageOf<T>(all: T[], input: ListInput, filter: Record<string, unknown>): Listed<T> {
  const limit = clampLimit(input.limit);
  const print = fingerprint(filter);
  const start = input.cursor === undefined ? 0 : decodeCursor(input.cursor, print, isOffset);
  const end = start + limit;
  return {
    rows: all.slice(start, end), total: all.length,
    next: end < all.length ? encodeCursor(end, print) : null,
  };
}

/** Every payer-day, SIGNED (a reversal is a negative row, so the list adds up to the totals), newest first, by cursor. The history grows with time, so it is paged. */
export const getDividendPayments = defineOperation({
  name: "getDividendPayments",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: async (ctx: Ctx, input: ListInput): Promise<Listed<PaymentRow> & { currency: string }> => {
    const { currency, summary } = await dividendsOf(ctx);
    /* A TOTAL ORDER, so two reads of one history page it identically: newest
       first, then payer, then amount. */
    const all = summary.payers.flatMap((p) => p.days)
      .sort((a, b) => b.date.localeCompare(a.date) || a.payer.localeCompare(b.payer) || b.amount - a.amount);
    return { ...pageOf(all, input, {}), currency };
  },
});

/* ----------------------------------- lots ----------------------------------- */

export type LotRow = LotHolding & { securityId: string; name: string };

export type LotsData = Listed<LotRow> & {
  currency: string;
  /** The date `heldDays` is counted to. Read once, here, never from a client's clock. */
  asOf: string;
  /** Trades the ledgers could not account for. Always complete; the rows are the page. */
  refusals: number;
};

async function namesOfSecurities(ctx: Ctx): Promise<Map<string, string>> {
  /* THE NAMES THIS READER'S IMPORTS GAVE, not the shared row's: that name came
     from whichever reader filed the instrument, so another reader could label
     this reader's lots (ADR-0041). `readerSecurities` is narrowed to the
     reader's own instruments as well. */
  return new Map((await readerSecurities(ctx.scope)).map((s) => [s.id, s.name]));
}

/** Open lots, how long each has been held, by cursor. */
export const getLots = defineOperation({
  name: "getLots",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: async (ctx: Ctx, input: ListInput & { securityId?: string }): Promise<LotsData> => {
    const asOf = new Date().toISOString().slice(0, 10);
    const [ledgers, names] = await Promise.all([lotsFor(ctx.scope), namesOfSecurities(ctx)]);

    const all: LotRow[] = [];
    let refusals = 0;
    for (const [securityId, ledger] of [...ledgers].sort(([a], [b]) => a.localeCompare(b))) {
      if (input.securityId !== undefined && securityId !== input.securityId) continue;
      refusals += ledger.refusals.length;
      for (const lot of ledger.lots) {
        all.push({ ...lotHoldingStatus(lot, asOf), securityId, name: names.get(securityId) ?? securityId });
      }
    }
    return {
      ...pageOf(all, input, { securityId: input.securityId }),
      currency: (await getProfile(ctx.scope)).currency, asOf, refusals,
    };
  },
});

/* ------------------------------ realised gains ------------------------------ */

/* TWO LISTS, BOTH PAGED. Sales grow with time and so do the trades the ledgers
   refuse, so neither travels whole. The tab's `REFUSALS_SHOWN` is what a screen
   shows; every refusal is reachable here. Both read the one derivation the tab
   does (`recordDisposals`). */
export type RealisedInput = ListInput & { year?: number };

export type RealisedGainsData = Listed<RealisedDisposal> & {
  currency: string;
  /** Whether any trade is on record at all: no sales and no history differ. */
  hasTrades: boolean;
  /** Over the selection, never the page. */
  totals: { proceeds: number; cost: number; net: number };
  /** Every year on record, whatever year was asked for, as the tab's picker. */
  years: RealisedYear[];
  refused: number;
  /** Of `refused`, units transferred out: not sales (`RealisedYear.transferred`). */
  transferred: number;
};

async function recordOf(ctx: Ctx, year: number | undefined) {
  const [ledgers, names] = await Promise.all([lotsFor(ctx.scope), namesOfSecurities(ctx)]);
  return { record: recordDisposals(ledgers, { names, year }), hasTrades: ledgers.size > 0 };
}

/** Each sale and what it made, newest first, by cursor, with the totals and per-year breakdown. */
export const getRealisedGains = defineOperation({
  name: "getRealisedGains",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: async (ctx: Ctx, input: RealisedInput): Promise<RealisedGainsData> => {
    const { record, hasTrades } = await recordOf(ctx, input.year);
    return {
      ...pageOf(record.rows, input, { list: "realised-gains", year: input.year }),
      currency: (await getProfile(ctx.scope)).currency,
      hasTrades,
      totals: { proceeds: record.proceeds, cost: record.cost, net: record.net },
      years: record.years,
      refused: record.refusals.length,
      transferred: record.refusals.filter((r) => r.kind === "transferred").length,
    };
  },
});

/** Every trade the ledgers could not account for, newest first, by cursor. */
export const getRefusedTrades = defineOperation({
  name: "getRefusedTrades",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: async (ctx: Ctx, input: RealisedInput): Promise<Listed<RealisedRefusal>> => {
    const { record } = await recordOf(ctx, input.year);
    return pageOf(record.refusals, input, { list: "refused-trades", year: input.year });
  },
});

/* ------------------------------ the page's read ----------------------------- */

/** The eight Portfolio tabs, by key. Checked against `PORTFOLIO_VIEWS` by a test. */
export type PortfolioReading =
  | "holdings" | "today" | "returns" | "months" | "income" | "crypto" | "realised";

/**
 * What one Portfolio tab draws. EVERY FIELD BUT `data` IS OPTIONAL BECAUSE A TAB
 * READS ONLY ITS OWN (ADR-0030): `performance` is the 331ms walk and only Returns
 * and By month need it. A field that is absent was not computed, which is
 * different from `performance: null`, which means "computed, and there are no
 * trades".
 */
export type PortfolioPageData = {
  data: FinanceData;
  lots?: Record<string, LotHolding[]>;
  realised?: RealisedSummary;
  /** Whether any trade is on record, from the lot ledgers: Realised's empty-state test. */
  hasTrades?: boolean;
  lotsAsOf?: string;
  dividends?: DividendSummary;
  performance?: Performance | null;
  /** The value over time beside what was paid in; null when no trade rebuilds one. */
  curve?: ValueCurve | null;
};

/**
 * Everything ONE Portfolio tab draws, in one read. The expensive parts (`lotsFor`,
 * `analysePerformance`) are memoised per request and are paid only by the tabs
 * that show them:
 *
 *     holdings, today                the holdings only
 *     curve                          the performance walk, thinned. Not a tab: it is the
 *                                    picture under Holdings' figure, streamed in after it
 *     returns, months                the performance walk
 *     income                         dividends (sized against the portfolio total)
 *     crypto                         the lot ledgers
 *     realised                       the lot ledgers, sliced to the URL's window
 *
 * `params` IS THE URL's QUERY, parsed here: the disposal window (`?year=`,
 * `?page=`) is derived from the ledgers and sliced on the server, so only the
 * requested page crosses to the browser (AGENTS.md § A paginated table).
 */
export const getPortfolioPage = defineOperation({
  name: "getPortfolioPage",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: async (
    ctx: Ctx,
    input: { reading: PortfolioReading | "curve"; params: Record<string, string | string[] | undefined> },
  ): Promise<PortfolioPageData> => {
    const { scope } = ctx;
    const { reading } = input;
    const data = await getFinanceData(scope);
    const page: PortfolioPageData = { data };

    if (reading === "curve") {
      page.curve = valueCurve(await analysePerformance(scope), analysePortfolio(portfolioHoldings(data)).total);
    }

    if (reading === "returns" || reading === "months") {
      const bench = await defaultBenchmark(scope);
      page.performance = await analysePerformance(scope, {
        benchmarkSymbol: bench?.symbol, benchmarkLabel: bench?.label,
      });
    }

    if (reading === "income") {
      page.dividends = await analyseDividends(scope, analysePortfolio(portfolioHoldings(data)).total);
    }

    if (reading === "crypto" || reading === "realised") {
      /* THE CLOCK IS READ HERE, ONCE, because a client rendering "held for N days"
         from the browser's own clock would disagree with the server that rendered
         the page, and `lotHoldingStatus` takes the date so it can be tested at a
         boundary. No holding period is applied: it came from the jurisdiction pack,
         which left core (#177). */
      const asOf = new Date().toISOString().slice(0, 10);
      const ledgers = await lotsFor(scope);
      page.lotsAsOf = asOf;
      page.hasTrades = ledgers.size > 0;
      if (reading === "crypto") {
        const lots: Record<string, LotHolding[]> = {};
        for (const [securityId, ledger] of ledgers) {
          lots[securityId] = ledger.lots.map((l) => lotHoldingStatus(l, asOf));
        }
        page.lots = lots;
      } else {
        /* THE DISPOSALS ARE DERIVED AND SLICED ON THE SERVER; there is no table to
           page, and storing them would break "aggregates are derived on read". */
        page.realised = summariseDisposals(ledgers, {
          ...parseDisposalWindow(input.params),
          names: await namesOfSecurities(ctx),
        });
      }
    }
    return page;
  },
});

/* ---------------------------------- the write -------------------------------- */

export type ManualValueInput = {
  id: number;
  /** In the reporting currency; `null` clears a figure typed by hand. */
  value: number | null;
  /** Optional on the form, and when given it must be the reporting currency. */
  currency?: string;
};

export type ManualValueResult = {
  id: number;
  message: string;
  /** The position as the write left it, read inside its transaction so a dry run can answer too. */
  holding: {
    id: number; name: string; cost: number; marketValue: number | null;
    marketValueAsOf: string | null; marketValueSource: string | null; currency: string;
  };
};

/**
 * Set a position's current market value by hand, or clear it.
 *
 * Deliberately manual. A price feed fills the same field, but exports carry a
 * `symbol` rather than an ISIN, so an automatic lookup needs a mapping step that
 * is wrong often enough to matter. Marked `manual`, or the next price sync
 * silently discards it: `valueHoldings` defends a hand-entered figure only when
 * the source says so, and nothing else wrote that value, so for a while the
 * conflict report the docstring relied on was unreachable and every typed-in
 * number lasted until the next refresh.
 */
export const setManualMarketValue = defineOperation<ManualValueInput, ManualValueResult>({
  name: "setManualMarketValue",
  permission: "khipu.portfolio.write",
  kind: "write",
  target: (i) => `holding:${i.id}`,
  run: async (ctx, input) => {
    const { scope } = ctx;
    const { value } = input;
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      throw new OperationRefused("Value must be a positive number.");
    }
    const currency = (await getProfile(scope)).currency;
    if (input.currency !== undefined && input.currency !== currency) {
      /* REFUSED, NOT CONVERTED. A value stored as if it were in the reporting
         currency, when it is not, is a figure that is wrong by the exchange rate
         and looks perfect; the caller states the amount in the one currency a
         holding is kept in. */
      throw new OperationRefused(
        `Market values are kept in the reporting currency, ${currency}; ${input.currency} was given. Convert it first.`,
      );
    }
    /* OWNERSHIP IS CHECKED HERE. `setManualValue` scopes by user in its WHERE and
       silently updates nothing for a row that is not the caller's, which is right
       for a form and wrong for an API: an id that is somebody else's must read as
       one that does not exist. */
    const held = (await scope.store.holdings.list()).find((h) => h.id === input.id);
    if (!held) throw new OperationNotFound("No such position.");

    await scope.store.holdings.setManualValue(input.id, value === null ? null : {
      marketValue: value,
      marketValueAsOf: new Date().toISOString().slice(0, 10),
      marketValueSource: "manual",
    });

    const after = (await scope.store.holdings.list()).find((h) => h.id === input.id);
    if (!after) throw new Error(`Position ${input.id} vanished inside its own transaction.`);
    return {
      id: input.id,
      message: value === null ? "Cleared." : "Saved.",
      holding: {
        id: after.id, name: after.name, cost: after.costBasis ?? after.value, currency,
        marketValue: after.marketValue, marketValueAsOf: after.marketValueAsOf,
        marketValueSource: after.marketValueSource,
      },
    };
  },
});
