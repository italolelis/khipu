/* ---------------------------------------------------------------------------
   SECURITIES, THE BENCHMARK AND LIVE PRICES OVER HTTP (khipu-private#251). The Operations are
   `services/prices.ts`'s, the ones the settings table, the positions table and
   the Today reading call. Read `../figure.ts` for the figure union.

   WHAT A PRICE IS HERE. A `last_price` is in the LISTING's own currency, which is
   not the reporting one and is not always a whole unit (London quotes pence, and
   `GBp` is kept as it is: a bare number invites a hundredfold error). So the
   figure carries `currency` from the security, and where that is unknown the
   price is WITHHELD rather than read as the reporting currency, which is what
   summing a USD quote and a EUR quote looks like when nobody says which.

   A FEED THAT DID NOT ANSWER IS 502 `upstream-unavailable`, not a portfolio with
   no prices: an empty list would read as "you hold nothing quoted", and the page
   keeps its last drawing through the same failure.
--------------------------------------------------------------------------- */
import {
  getBenchmark as getBenchmarkOp, getLivePrices as getLivePricesOp, getSecurities as getSecuritiesOp,
  parseLiveRange, positionChange, PriceFeedUnavailable, setBenchmark as setBenchmarkOp,
  setSecuritySymbol as setSecuritySymbolOp, totalChange, type BenchmarkData, type LivePrices, type RangeChange,
  type SecuritiesData,
} from "@/services/prices";
import { ApiProblem } from "../problem";
import { moneyFigure, money, numberFigure, withheld } from "../figure";
import { need, type Handler } from "../handler-types";
import { NO_POSITIONS } from "./portfolio";
import { writeCall, deleted } from "./writes";
import type { components } from "../generated/openapi";

type S = components["schemas"];

/** What is not known is absent, not `null`; see `./portfolio.ts` § opt. */
function opt<T extends Record<string, unknown>>(o: T): Partial<{ [K in keyof T]: NonNullable<T[K]> }> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as never;
}

const upper = <T extends string>(v: T) => v.toUpperCase();

/* -------------------------------- securities -------------------------------- */

export function securitiesToWire(d: SecuritiesData): S["SecurityList"] {
  return {
    items: d.securities.map((x) => {
      const noPrice = x.lastPrice === undefined
        ? x.symbol ? "no close is stored for this symbol yet" : "no listing has been resolved, so there is no price to read"
        : x.currency ? null
          : "the currency this listing quotes in is not known, so a bare price would read as the reporting currency";
      return {
        id: x.id, name: x.name,
        ...opt({
          isin: x.isin, symbol: x.symbol, currency: x.currency, exchange: x.exchange,
          resolve_error: x.resolveError, last_price_date: x.lastPriceDate,
        }),
        manual_symbol: x.manualSymbol,
        last_price: noPrice === null ? moneyFigure(x.lastPrice!, x.currency!) : withheld(noPrice),
        price_days: x.priceDays,
      };
    }),
    coverage: d.coverage,
  };
}

export const getSecurities: Handler<"getSecurities"> = async ({ ctx }) =>
  ({ status: 200, body: securitiesToWire(await getSecuritiesOp(need(ctx), undefined)) });

export const setSecuritySymbol: Handler<"setSecuritySymbol"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await setSecuritySymbolOp(need(ctx), { id: path.id, symbol: body.symbol }, w.options);
  return {
    status: 200,
    body: { id: out.id, manual_symbol: out.manualSymbol, message: out.message, ...w.marker() },
    headers: w.headers(),
  };
};

export const clearSecuritySymbol: Handler<"clearSecuritySymbol"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await setSecuritySymbolOp(need(ctx), { id: path.id, symbol: null }, w.options);
  return deleted(w, path.id, out);
};

/* -------------------------------- benchmark --------------------------------- */

export const toBenchmark = (d: BenchmarkData): S["BenchmarkChoice"] =>
  ({ ...(d.selected ? { selected: d.selected } : {}), available: d.available });

export const getBenchmark: Handler<"getBenchmark"> = async ({ ctx }) =>
  ({ status: 200, body: toBenchmark(await getBenchmarkOp(need(ctx), undefined)) });

export const setBenchmark: Handler<"setBenchmark"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await setBenchmarkOp(need(ctx), { symbol: body.symbol, label: body.label }, w.options);
  return { status: 200, body: { ...out, ...w.marker() }, headers: w.headers() };
};

/* ------------------------------- live prices -------------------------------- */

/** `change` and `change_pct`: both known, or both withheld for one reason. */
function changeToWire(
  c: RangeChange | typeof NO_POSITIONS, currency: string, from = ["market_value", "previous_close"],
): Pick<S["LivePosition"], "change" | "change_pct"> {
  if ("withheld" in c) return { change: withheld(c.withheld), change_pct: withheld(c.withheld) };
  const source = { derivedFrom: from };
  return { change: moneyFigure(c.amount, currency, source), change_pct: numberFigure(c.pct, source) };
}

function effectiveToWire(d: LivePrices): Pick<S["LivePrices"],
  "effective_value" | "effective_previous_close" | "effective_change" | "effective_change_pct" | "effective_points"> {
  const e = d.effective;
  const { change, change_pct } = changeToWire(
    e?.change ?? NO_POSITIONS, d.reporting, ["effective_value", "effective_previous_close"],
  );
  return {
    effective_value: moneyFigure(e?.value ?? NO_POSITIONS, d.reporting),
    effective_previous_close: moneyFigure(e?.previous ?? NO_POSITIONS, d.reporting),
    effective_change: change,
    effective_change_pct: change_pct,
    effective_points: (e?.points ?? []).map((x) => ({ at: x.t, effective_value: money(x.value, d.reporting) })),
  };
}

export function livePricesToWire(d: LivePrices): S["LivePrices"] {
  const m = (v: number) => money(v, d.reporting);
  const latest = d.total.points.at(-1);
  return {
    range: upper(d.range),
    base_currency: d.reporting,
    fetched_at: d.fetchedAt,
    items: d.holdings.map((p) => ({
      security_id: p.key, name: p.name, symbol: p.symbol, quantity: p.quantity,
      cost_basis: m(p.cost),
      previous_close: p.previous
        ? moneyFigure(p.previous.value, d.reporting)
        : withheld("the feed gave no previous close for this listing"),
      ...changeToWire(positionChange(p), d.reporting),
      ...(p.session ? { session: p.session } : {}),
      points: p.points.map((x) => ({ at: x.t, price: money(x.price, p.currency), market_value: m(x.value) })),
    })),
    /* The key is for the web, which matches on it; the wire names the holding. */
    excluded: d.excluded.map(({ name, reason }) => ({ name, reason })),
    coins: d.coins,
    market_value: latest
      ? moneyFigure(latest.value, d.reporting)
      : withheld("no instant has a price for every position that is priced live"),
    previous_close: d.total.previous !== undefined
      ? moneyFigure(d.total.previous, d.reporting)
      : withheld("a total previous close needs one for every position priced live, and at least one has none"),
    ...changeToWire(totalChange(d.total), d.reporting),
    points: d.total.points.map((x) => ({ at: x.t, market_value: m(x.value) })),
    ...effectiveToWire(d),
  };
}

export const getLivePrices: Handler<"getLivePrices"> = async ({ ctx, query }) => {
  const range = parseLiveRange((query.range ?? "DAY").toLowerCase());
  if (!range) {
    throw new ApiProblem("invalid-request", "query.range must be one of DAY, WEEK, MONTH, YEAR.", {
      errors: [{ location: "query.range", message: "must be one of DAY, WEEK, MONTH, YEAR." }],
    });
  }
  try {
    return { status: 200, body: livePricesToWire(await getLivePricesOp(need(ctx), { range })) };
  } catch (e) {
    if (e instanceof PriceFeedUnavailable) throw new ApiProblem("upstream-unavailable", e.message);
    throw e;
  }
};
