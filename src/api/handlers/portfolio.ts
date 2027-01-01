/* ---------------------------------------------------------------------------
   THE PORTFOLIO OVER HTTP (khipu-private#251). Every handler here calls the Operation the
   Portfolio page calls (`services/portfolio.ts`), so the screen and an agent read
   one portfolio. This file is where the domain's numbers become KNOWN or
   WITHHELD figures (`../figure.ts`); read that header for the union.

   WHEN THIS WITHHOLDS, AND WHAT EACH REASON NAMES. Each states a CONDITION, so a
   reader can tell whether to wait, import something or do nothing:
     - a position nobody has priced: its market value and gain wait, and its
       cost basis does not. The two are separate fields, so a missing price never
       turns into a cost standing in for a value;
     - a portfolio part-priced: the TOTAL market value and gain wait for every
       position. A part-priced total set beside a full cost base is a wrong gain
       (`analysePortfolio` makes the same call, at the same 99.5% line);
     - returns with no trade history: valuing today's shares against past prices is
       a backtest of the current portfolio and looks exactly like a performance
       chart, so with no trades every return is withheld and says so;
     - a money-weighted return: the SOLVER's reason, verbatim. Only the solver
       knows which of its three conditions stopped it, and rewording it here would
       put back the single blank that reason replaced.

   THE LISTS PAGE BY CURSOR with the same `next` link as `GET /transactions`: the
   request's own URL with `cursor` replaced, so a client follows and never builds.
--------------------------------------------------------------------------- */
import {
  getAllocation as getAllocationOp, getDividendPayments as getDividendPaymentsOp,
  getDividends as getDividendsOp, getHoldings as getHoldingsOp, getLots as getLotsOp,
  getPerformance as getPerformanceOp, getPerformancePoints as getPerformancePointsOp,
  getRealisedGains as getRealisedGainsOp, getRefusedTrades as getRefusedTradesOp, InvalidCursor, setManualMarketValue,
  type DividendsData, type HoldingsData, type ManualValueResult, type PerformanceData,
  type PerformancePointsData, type RealisedGainsData,
} from "@/services/portfolio";
import { ApiProblem } from "../problem";
import { moneyFigure, money, numberFigure, withheld, type Withhold } from "../figure";
import { need, type Handler } from "../handler-types";
import { writeCall, deleted } from "./writes";
import type { components } from "../generated/openapi";

type S = components["schemas"];

const upper = <T extends string>(v: T) => v.toUpperCase();
/**
 * WHAT IS NOT KNOWN IS ABSENT, NOT `null`. A figure that cannot be stated is
 * `WITHHELD` with a reason; a descriptive field nobody recorded (an ISIN, a
 * holding-period rule) is simply not there, so no member of a response is ever a
 * silent `null` an agent could read as a zero or invent a value for.
 */
function opt<T extends Record<string, unknown>>(o: T): Partial<{ [K in keyof T]: NonNullable<T[K]> }> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as never;
}

const pctText = (n: number) => `${n.toFixed(0)}%`;

export const NO_POSITIONS: Withhold = {
  withheld: "no positions are recorded yet, so there is nothing to total",
};

/** The same line `analysePortfolio` draws between "priced" and "partly priced". */
const FULLY_PRICED_FROM = 99.5;

/* --------------------------------- holdings -------------------------------- */

/** Why a position has no gain of its own. An unknown cost is a gap in the history, and says so. */
const noGain = (priced: boolean, costUnknown: boolean) =>
  !priced
    ? "gain needs a market value, and this position has none"
    : costUnknown
      ? "its cost is not derivable from the imported history, so a gain would be its whole value"
      : "there is no recorded cost to measure the gain against";

function holdingValue(
  cost: number, marketValue: number | null, source: string | null, currency: string,
): Pick<S["HoldingValue"], "cost_basis" | "market_value"> {
  return {
    cost_basis: moneyFigure(cost, currency),
    market_value: marketValue === null
      ? withheld("no market value is recorded for this position, and its cost basis is not a market value")
      : moneyFigure(marketValue, currency, {
        /* A figure a person typed is theirs; one a feed produced is shares times
           a stored close, which Khipu worked out. */
        derivedFrom: source === "manual" ? [] : ["shares times the latest stored close"],
      }),
  };
}

/**
 * A field the READ MODEL always sets and the shared row type merely allows to be
 * absent (a holding typed into a form has no row yet). Both `id` and the security
 * key are set for every row `getFinanceData` returns, so an absence here is a bug
 * upstream, and a 500 that says so beats `0` and `""`: an id of 0 addresses
 * nothing and an empty security key matches every position that has none.
 */
function present<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`A holding read from the database has no ${what}; refusing to invent one.`);
  return value;
}

export function holdingsToWire(d: HoldingsData): S["HoldingList"] {
  const { summary: s, currency, rows } = d;
  const empty = s.positions.length === 0;
  const full = !empty && s.pricedCoverage >= FULLY_PRICED_FROM;
  const unpriced = s.positions.length - s.pricedCount;

  /* A GAIN THAT LEAVES POSITIONS OUT SAYS WHICH, in the one place a wire figure can:
     the names of what it was worked out from. Empty for a gain over the whole
     portfolio, which stays REPORTED as before. */
  const gainCovers = s.gainExcludes.length
    ? [`positions with a known cost; excludes ${s.gainExcludes.join(", ")} — cost not derivable from the imported history`]
    : [];

  const gainWhy: Withhold = {
    withheld: s.costTotal > 0
      ? `gain needs every position priced; ${pctText(s.pricedCoverage)} of the portfolio is`
      : "gain needs a recorded cost to measure against",
  };

  return {
    base_currency: currency,
    items: rows.map(({ position: p, cost, costUnknown, assetClass, geography }) => ({
      id: present(p.id, "id"),
      name: p.name,
      ...opt({ isin: p.isin, account_id: p.accountId, symbol: p.symbol, shares: p.shares }),
      security_id: present(p.securityId, "security key"),
      asset_class: assetClass,
      geography,
      ...holdingValue(cost, p.priced && p.marketValue !== undefined ? p.marketValue : null, p.marketValueSource ?? null, currency),
      ...opt({
        market_value_as_of: p.marketValueAsOf,
        market_value_source: p.marketValueSource ? upper(p.marketValueSource) : undefined,
      }),
      gain: moneyFigure(p.gain ?? { withheld: noGain(p.priced, costUnknown) }, currency),
      gain_pct: numberFigure(p.gainPct ?? { withheld: noGain(p.priced, costUnknown) }),
      weight_pct: p.weight,
    })),
    totals: {
      positions: s.positions.length,
      cost_basis: moneyFigure(empty ? NO_POSITIONS : s.costTotal, currency),
      market_value: moneyFigure(
        empty ? NO_POSITIONS
          : full ? s.total
            : {
              withheld: `${unpriced} of ${s.positions.length} positions ${unpriced === 1 ? "has" : "have"} no market price, `
                + "so a total market value would set part-priced holdings against a full cost basis",
            },
        currency,
        { derivedFrom: full ? ["shares times the latest stored close"] : [] },
      ),
      gain: moneyFigure(empty ? NO_POSITIONS : s.gain ?? gainWhy, currency, { derivedFrom: gainCovers }),
      gain_pct: numberFigure(empty ? NO_POSITIONS : s.gainPct ?? gainWhy, { derivedFrom: gainCovers }),
      priced_coverage_pct: s.pricedCoverage,
    },
  };
}

export const getHoldings: Handler<"getHoldings"> = async ({ ctx }) =>
  ({ status: 200, body: holdingsToWire(await getHoldingsOp(need(ctx), undefined)) });

/* -------------------------------- allocation -------------------------------- */

export function allocationToWire(d: HoldingsData): S["Allocation"] {
  const { summary: s, currency } = d;
  const empty = s.positions.length === 0;
  const slice = (x: { label: string; value: number; weight: number; count: number }): S["AllocationSlice"] =>
    ({ label: x.label, effective_value: money(x.value, currency), weight_pct: x.weight, positions: x.count });
  const c = s.concentration;
  const share = (v: number) => numberFigure(empty ? NO_POSITIONS : v);
  return {
    base_currency: currency,
    effective_total: moneyFigure(empty ? NO_POSITIONS : s.total, currency),
    priced_coverage_pct: s.pricedCoverage,
    by_asset_class: s.byAssetClass.map(slice),
    by_geography: s.byGeography.map(slice),
    by_broker: s.byBroker.map(slice),
    top_1_pct: share(c.top1),
    top_3_pct: share(c.top3),
    top_5_pct: share(c.top5),
    herfindahl: share(c.herfindahl),
    overlaps: s.overlaps.map((o) => ({
      theme: o.theme, names: o.names, effective_value: money(o.value, currency), weight_pct: o.weight, note: o.note,
    })),
    duplicates: s.duplicates.map((x) => ({
      isin: x.isin, name: x.name, accounts: x.accounts, effective_value: money(x.value, currency), weight_pct: x.weight,
    })),
  };
}

export const getAllocation: Handler<"getAllocation"> = async ({ ctx }) =>
  ({ status: 200, body: allocationToWire(await getAllocationOp(need(ctx), undefined)) });

/* ------------------------------- performance -------------------------------- */

const NO_TRADES: Withhold = {
  withheld: "no trades are recorded, and a return needs trade history: valuing today's holdings "
    + "against past prices would be a backtest of the current portfolio, not a return",
};
const FROM_TRADES = ["trade history", "stored prices"];

export function performanceToWire(d: PerformanceData): S["Performance"] {
  const { performance: p, currency } = d;
  if (!p) {
    return {
      base_currency: currency,
      twr: numberFigure(NO_TRADES), twr_annualised: numberFigure(NO_TRADES), mwr: numberFigure(NO_TRADES),
      max_drawdown: numberFigure(NO_TRADES), volatility: numberFigure(NO_TRADES),
      current_value: moneyFigure(NO_TRADES, currency), total_invested: moneyFigure(NO_TRADES, currency),
      absolute_gain: moneyFigure(NO_TRADES, currency), dividends_received: moneyFigure(NO_TRADES, currency),
      warnings: [], by_month: [],
    };
  }

  const last = p.points.at(-1);
  const gap = last?.unpriced ?? 0;
  /* A VALUE THAT LEAVES A HELD POSITION OUT UNDERSTATES THE PORTFOLIO and the gain
     with it. The return index tolerates this (it is a chain of daily changes, and
     `warnings` and `by_month[].unpriced` carry the gap); an absolute amount does
     not, so it waits for a day on which every held position had a price. */
  const valueWhy: Withhold = {
    withheld: `${gap} of ${last?.held ?? 0} held positions had no price on ${last?.date}, `
      + "so a value that leaves them out would understate the portfolio",
  };
  const fromTrades = { derivedFrom: FROM_TRADES };
  /* A TRADE THAT COULD NOT BE CONVERTED withholds everything that rests on the
     money paid in (khipu-private#162); `p.tradesWithheld` is the reason, from whatever
     refused it. Applied over the figure rather than beside it, so no field can
     carry a number the reason says is wrong. */
  const tw: Withhold | undefined = p.tradesWithheld ? { withheld: p.tradesWithheld } : undefined;

  return {
    base_currency: currency,
    twr: numberFigure(tw ?? p.twr, fromTrades),
    twr_annualised: numberFigure(
      tw ?? p.twrAnnualised ?? { withheld: "the history is under a year long, and annualising a shorter window misleads" },
      fromTrades,
    ),
    mwr: numberFigure(tw ?? ("rate" in p.mwr ? p.mwr.rate : { withheld: p.mwr.withheld }), fromTrades),
    max_drawdown: numberFigure(tw ?? p.maxDrawdown, fromTrades),
    ...opt({ max_drawdown_from: p.maxDrawdownFrom, max_drawdown_to: p.maxDrawdownTo }),
    volatility: numberFigure(tw ?? p.volatility, fromTrades),
    ...opt({
      best_day: p.bestDay ? { on: p.bestDay.date, pct: p.bestDay.pct } : undefined,
      worst_day: p.worstDay ? { on: p.worstDay.date, pct: p.worstDay.pct } : undefined,
    }),
    current_value: moneyFigure(gap > 0 ? valueWhy : p.currentValue, currency, fromTrades),
    total_invested: moneyFigure(tw ?? p.totalInvested, currency, { derivedFrom: ["trade history"] }),
    absolute_gain: moneyFigure(tw ?? (gap > 0 ? valueWhy : p.absoluteGain), currency, fromTrades),
    dividends_received: moneyFigure(p.dividendsReceived, currency),
    warnings: p.warnings,
    ...opt({
      benchmark: p.benchmark
        ? {
          symbol: p.benchmark.symbol, label: p.benchmark.label,
          total_return_pct: numberFigure(p.benchmark.totalReturn),
        }
        : undefined,
      risk: p.risk
        ? {
          days: p.risk.days, from: p.risk.from, to: p.risk.to, label: p.risk.label,
          portfolio: { volatility_pct: p.risk.portfolio.volatility, max_drawdown_pct: p.risk.portfolio.maxDrawdown },
          benchmark: { volatility_pct: p.risk.benchmark.volatility, max_drawdown_pct: p.risk.benchmark.maxDrawdown },
        }
        : undefined,
    }),
    ...opt({ by_month_withheld: p.tradesWithheld }),
    by_month: p.byMonth.map((y) => ({
      year: y.year, total_pct: y.total, incomplete: y.incomplete, cumulative_pct: y.cumulative,
      months: y.months.flatMap((m, i) => m
        ? [{ month: i + 1, pct: m.pct, ...(m.unpriced ? { unpriced: m.unpriced, held: m.held } : {}) }]
        : []),
    })),
  };
}

export const getPerformance: Handler<"getPerformance"> = async ({ ctx }) =>
  ({ status: 200, body: performanceToWire(await getPerformanceOp(need(ctx), undefined)) });

/* --------------------------- the daily series ------------------------------ */

const PERIODS = ["day", "week", "month", "year", "all"] as const;

/**
 * THE CHART'S SERIES, DAY BY DAY (#198). Withholds what the chart does not draw:
 * with a trade that could not be converted, the money-paid-in line and the growth
 * index (and the benchmark beside it, which the domain already dropped) go, and
 * the value line stays, since it rests on quantities.
 *
 * A DAY WITH AN UNPRICED POSITION STATES NO PORTFOLIO VALUE. The chart draws the
 * sum of what was priced, so that sum is served too, under a name that says it is
 * not the portfolio's, with the day's `unpriced` of `held`.
 */
export function performancePointsToWire(d: PerformancePointsData): S["PerformancePoints"] {
  const { currency, performance: p, window } = d;
  const head = { base_currency: currency, period: upper(d.period) };
  if (!p || !window) return { ...head, points: [], points_withheld: NO_TRADES.withheld, warnings: [] };

  const fromTrades = { derivedFrom: FROM_TRADES };
  const broken: Withhold | undefined = p.tradesWithheld ? { withheld: p.tradesWithheld } : undefined;
  return {
    ...head,
    points: window.points.map((x, i) => ({
      date: x.date,
      value: moneyFigure(
        x.unpriced
          ? { withheld: `${x.unpriced} of ${x.held} held positions had no price on ${x.date}, `
            + "so a value that leaves them out would understate the portfolio" }
          : x.value,
        currency, fromTrades,
      ),
      ...(x.unpriced ? { unpriced: x.unpriced, held: x.held, priced_value: money(x.value, currency) } : {}),
      invested: moneyFigure(broken ?? x.invested, currency, { derivedFrom: ["trade history"] }),
      index: numberFigure(broken ?? window.growth[i]!.value, fromTrades),
    })),
    ...(window.tooLittle
      ? { points_withheld: `not enough days of history yet to draw ${window.scope}; ask for a longer period` }
      : {}),
    warnings: p.warnings,
    ...(p.benchmark && window.benchmark
      ? { benchmark: {
        symbol: p.benchmark.symbol, label: p.benchmark.label,
        points: window.benchmark.map((b) => ({ date: b.date, index: b.value })),
      } }
      : {}),
  };
}

export const getPerformancePoints: Handler<"getPerformancePoints"> = async ({ ctx, query }) => {
  const wanted = query.period ?? "ALL";
  const period = PERIODS.find((k) => upper(k) === wanted);
  if (!period) {
    const message = `must be one of ${PERIODS.map(upper).join(", ")}.`;
    throw new ApiProblem("invalid-request", `query.period ${message}`, {
      errors: [{ location: "query.period", message }],
    });
  }
  return { status: 200, body: performancePointsToWire(await getPerformancePointsOp(need(ctx), { period })) };
};

/* -------------------------------- dividends --------------------------------- */

const NO_DIVIDENDS: Withhold = {
  withheld: "no dividend or distribution is recorded yet, so there is nothing to total or project",
};

export function dividendsToWire(d: DividendsData): S["Dividends"] {
  const { summary: s, currency, empty } = d;
  const m = (v: number) => money(v, currency);
  /* A PAYMENT WITH NO RATE IS LEFT OUT, so a total that left one out says so.
     The page named the count; the wire returned the same partial sum as a plain
     KNOWN figure. With nothing converted at all there is no total to give. */
  const left = s.unconverted ?? 0;
  const noneConverted = left > 0 && s.payers.length === 0;
  const received = (v: number) => moneyFigure(
    empty ? NO_DIVIDENDS
      : noneConverted ? { withheld: `${left} payment-day${left === 1 ? "" : "s"} in a currency with no published rate on the day, so nothing could be converted` }
        : v,
    currency,
    left > 0 ? { derivedFrom: [`excludes ${left} payment-day${left === 1 ? "" : "s"} in a currency with no published rate on the day`] } : {},
  );
  return {
    base_currency: currency,
    total_received: received(s.totalReceived),
    trailing_12_months: received(s.trailing12),
    projected_12_months: moneyFigure(
      empty ? NO_DIVIDENDS
        : s.projected12 > 0 ? s.projected12
          : { withheld: "no open position has an established payment rhythm to project from" },
      currency, { derivedFrom: ["each open payer's median payment and cadence"] },
    ),
    yield_on_value_pct: numberFigure(
      s.yieldOnValue ?? { withheld: empty ? NO_DIVIDENDS.withheld : "a yield needs a priced portfolio to divide by, and this one is not priced" },
    ),
    payers: s.payers.map((p) => ({
      name: p.name, total: m(p.total), payment_count: p.count, recent_average: m(p.recentAverage),
      cadence: upper(p.cadence), median_gap_days: p.medianGapDays, open: p.open,
      ...opt({ last_paid: p.lastPaid, next_expected: p.nextExpected }), confidence: upper(p.confidence), outlier_count: p.outliers.length,
    })),
    months: s.months.map((x) => ({ month: x.month, amount: m(x.amount), payment_count: x.count })),
    calendar: s.calendar.map((x) => ({
      month: x.month, expected: m(x.expected),
      items: x.items.map((i) => ({ payer: i.payer, amount: m(i.amount), confidence: upper(i.confidence) })),
    })),
  };
}

export const getDividends: Handler<"getDividends"> = async ({ ctx }) =>
  ({ status: 200, body: dividendsToWire(await getDividendsOp(need(ctx), undefined)) });

/* ---------------------------------- the lists ------------------------------- */

const invalid = (location: string, message: string) =>
  new ApiProblem("invalid-request", `${location} ${message}`, { errors: [{ location, message }] });

/** The request's own URL with `cursor` replaced: a link a client follows and never builds. */
function nextLink(request: Request, cursor: string | null): { next?: string } {
  if (!cursor) return {};
  const url = new URL(request.url);
  url.searchParams.set("cursor", cursor);
  return { next: `${url.pathname}${url.search}` };
}

export const getDividendPayments: Handler<"getDividendPayments"> = async ({ request, ctx, query }) => {
  try {
    const out = await getDividendPaymentsOp(need(ctx), { limit: query.limit, cursor: query.cursor });
    return {
      status: 200,
      body: {
        items: out.rows.map((r) => ({ on: r.date, payer: r.payer, amount: money(r.amount, out.currency) })),
        ...nextLink(request, out.next),
        count: out.total,
      },
    };
  } catch (e) {
    if (e instanceof InvalidCursor) throw invalid("query.cursor", e.message);
    throw e;
  }
};

export const getLots: Handler<"getLots"> = async ({ request, ctx, query }) => {
  try {
    const out = await getLotsOp(need(ctx), {
      limit: query.limit, cursor: query.cursor, securityId: query.security_id,
    });
    return {
      status: 200,
      body: {
        base_currency: out.currency,
        as_of: out.asOf,
        items: out.rows.map((l) => ({
          security_id: l.securityId, name: l.name, acquired_on: l.date, quantity: l.quantity,
          unit_cost: money(l.unitCost, out.currency),
          cost_basis: money(l.quantity * l.unitCost, out.currency),
          held_days: l.heldDays,
        })),
        ...nextLink(request, out.next),
        count: out.total,
        refused_trades: out.refusals,
      },
    };
  } catch (e) {
    if (e instanceof InvalidCursor) throw invalid("query.cursor", e.message);
    throw e;
  }
};

/* ------------------------------ realised gains ------------------------------ */

const MATCHED = "trades matched first-in, first-out";

/**
 * The three totals of a selection, or of one year of it.
 *
 * NOTHING SOLD IS A ZERO; NOTHING COSTED IS NOT. A selection with no sale and a
 * refused trade has no matched money to add up, and `0` there would read as a
 * year that broke even. A TRANSFER OUT IS NOT A SALE: `/refused-trades` lists it, but it
 * leaves no sale unaccounted for, so it withholds nothing here. With no trade history at
 * all the gap is in the data.
 */
function realisedTotals(
  t: { proceeds: number; cost: number; net: number }, sales: number, unaccounted: number,
  currency: string, hasTrades: boolean,
): Pick<S["RealisedPeriod"], "proceeds" | "cost_basis" | "gain"> {
  const why: Withhold | undefined = !hasTrades
    ? { withheld: "no trade history is imported, so there are no sales to account for" }
    : sales === 0 && unaccounted > 0
      ? { withheld: `no sale here could be accounted for: ${unaccounted} ${unaccounted === 1 ? "trade is" : "trades are"} listed by GET /refused-trades, each with its reason` }
      : undefined;
  const derivedFrom = [MATCHED, ...(unaccounted > 0
    ? [`excludes ${unaccounted} ${unaccounted === 1 ? "trade" : "trades"} the ledgers could not account for`]
    : [])];
  const figure = (v: number) => moneyFigure(why ?? v, currency, { derivedFrom });
  return { proceeds: figure(t.proceeds), cost_basis: figure(t.cost), gain: figure(t.net) };
}

export function realisedGainsToWire(d: RealisedGainsData, year: number | undefined): Omit<S["RealisedGainList"], "next"> {
  const m = (v: number) => money(v, d.currency);
  return {
    base_currency: d.currency,
    ...opt({ year }),
    items: d.rows.map((r) => ({
      security_id: r.securityId, name: r.name, sold_on: r.date, quantity: r.quantity,
      proceeds: m(r.proceeds), cost_basis: m(r.cost), gain: m(r.gain),
    })),
    count: d.total,
    totals: realisedTotals(d.totals, d.total, d.refused - d.transferred, d.currency, d.hasTrades),
    periods: d.years.map((y) => ({
      year: y.year, sales: y.sales, refused_trades: y.refused, transferred_out: y.transferred,
      ...realisedTotals(y, y.sales, y.refused - y.transferred, d.currency, d.hasTrades),
    })),
    refused_trades: d.refused,
    transferred_out: d.transferred,
  };
}

export const getRealisedGains: Handler<"getRealisedGains"> = async ({ request, ctx, query }) => {
  try {
    const out = await getRealisedGainsOp(need(ctx), { limit: query.limit, cursor: query.cursor, year: query.year });
    return { status: 200, body: { ...realisedGainsToWire(out, query.year), ...nextLink(request, out.next) } };
  } catch (e) {
    if (e instanceof InvalidCursor) throw invalid("query.cursor", e.message);
    throw e;
  }
};

export const getRefusedTrades: Handler<"getRefusedTrades"> = async ({ request, ctx, query }) => {
  try {
    const out = await getRefusedTradesOp(need(ctx), { limit: query.limit, cursor: query.cursor, year: query.year });
    return {
      status: 200,
      body: {
        items: out.rows.map((r) => ({
          security_id: r.securityId, name: r.name, on: r.date, quantity: r.quantity,
          kind: upper(r.kind), reason: r.reason, gain: withheld(r.reason),
        })),
        ...nextLink(request, out.next),
        count: out.total,
      },
    };
  } catch (e) {
    if (e instanceof InvalidCursor) throw invalid("query.cursor", e.message);
    throw e;
  }
};

/* ---------------------------------- the write ------------------------------- */

export const toHoldingValue = (r: ManualValueResult): S["HoldingValue"] => ({
  id: r.holding.id,
  name: r.holding.name,
  ...holdingValue(r.holding.cost, r.holding.marketValue, r.holding.marketValueSource, r.holding.currency),
  ...opt({
    market_value_as_of: r.holding.marketValueAsOf,
    market_value_source: r.holding.marketValueSource ? upper(r.holding.marketValueSource) : undefined,
  }),
});

export const setHoldingMarketValue: Handler<"setHoldingMarketValue"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await setManualMarketValue(need(ctx), {
    id: path.id, value: body.market_value.amount, currency: body.market_value.currency,
  }, w.options);
  return { status: 200, body: { ...toHoldingValue(out), ...w.marker() }, headers: w.headers() };
};

export const clearHoldingMarketValue: Handler<"clearHoldingMarketValue"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await setManualMarketValue(need(ctx), { id: path.id, value: null }, w.options);
  return deleted(w, path.id, out);
};
