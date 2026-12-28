/* ---------------------------------------------------------------------------
   `getNetWorth` — the API's view of the Net worth page's own Operation, and the
   FIRST USER OF THE FIGURE MAPPER (`../figure.ts`). Read that header for the
   union; this file is where the domain's numbers become KNOWN or WITHHELD.

   WHEN THIS WITHHOLDS, AND WHY EACH REASON NAMES A CONDITION:
     - nothing recorded: every total is WITHHELD, because 0 would read as "worth
       nothing" when the truth is "told nothing". The page shows its empty state
       for the same case;
     - leverage with no assets: a ratio over zero. The domain returns 0 here,
       which reads as "no debt"; on the wire it is withheld;
     - market value while any position is unpriced: a part-priced total set
       beside a full cost base is a wrong gain, so the whole figure waits.
   A total that LEFT SOMETHING OUT (no exchange rate) is still KNOWN, because the
   figure is right for what it covers, and `excluded` names what it does not.

   PROVENANCE per bucket: a total is DERIVED when a balance inside it was worked
   out from transactions (`lib/balances.ts`), and `derived_from` names those
   accounts. `net`, `assets` and `leverage_ratio` carry every such account; each
   bucket carries only its own.
--------------------------------------------------------------------------- */
import type { NetWorthBucket } from "@/lib/selectors";
import { getNetWorth as readNetWorth, type NetWorthData } from "@/services/net-worth";
import { moneyFigure, money, numberFigure, type Withhold } from "../figure";
import { need, type Handler } from "../handler-types";
import type { components } from "../generated/openapi";

type WireNetWorth = components["schemas"]["NetWorth"];

const NOTHING_RECORDED: Withhold = {
  withheld: "nothing is recorded yet: no accounts, holdings, property, pensions or loans, so there is no total to state",
};

/** Takes only what it states, so `GET /overview` can hand over the Overview's own net worth. */
export function toWire(d: Pick<NetWorthData, "netWorth" | "currency" | "empty">, nothing = NOTHING_RECORDED): WireNetWorth {
  const { netWorth: nw, currency, empty } = d;
  const named = (bucket?: NetWorthBucket) =>
    nw.derived.filter((a) => bucket === undefined || a.bucket === bucket).map((a) => a.name);
  const total = (v: number, bucket?: NetWorthBucket) =>
    moneyFigure(empty ? nothing : v, currency, { derivedFrom: named(bucket) });
  const plain = (v: number) => moneyFigure(empty ? nothing : v, currency);

  const unpriced = nw.unpricedPositions;
  return {
    base_currency: currency,
    net: total(nw.net),
    assets: total(nw.assets),
    liabilities: plain(nw.liabilities),
    liquid: total(nw.liquid, "liquid"),
    investments_cost_basis: total(nw.investments, "investments"),
    // What `net` and `assets` count: market value per priced position, cost for the rest.
    investments_value: total(nw.investmentsValue, "investments"),
    // Upper-case on the wire: the API's enum rule (Zalando, `x-extensible-enum`) is UPPER_SNAKE_CASE.
    investments_basis: nw.investmentsBasis === "market" ? "MARKET" : "MIXED",
    investments_market_value: moneyFigure(
      empty ? nothing
        : nw.investmentsMarketValue === null
          ? {
            withheld: `${unpriced} of the invested positions ${unpriced === 1 ? "has" : "have"} no market price, `
              + "so a market value would set part-priced holdings against a full cost basis",
          }
          : nw.investmentsMarketValue,
      currency, { derivedFrom: named("investments") },
    ),
    property: plain(nw.property),
    pensions: total(nw.pensions, "pensions"),
    leverage_ratio: numberFigure(
      empty ? nothing
        : nw.assets > 0 ? nw.leverageRatio
          : { withheld: "there are no assets to measure debt against" },
      { derivedFrom: named() },
    ),
    excluded: nw.unconvertible.map((x) => ({ name: x.name, balance: money(x.balance, x.currency) })),
    derived: nw.derived.map((x) => ({ name: x.name, balance: money(x.balance, x.currency) })),
    // Accounts with no known balance: named with why and NO amount, so none can be read as a zero.
    unvalued: nw.unvalued.map((x) => ({ name: x.name, reason: x.reason })),
  };
}

export const getNetWorth: Handler<"getNetWorth"> = async ({ ctx }) => {
  return { status: 200, body: toWire(await readNetWorth(need(ctx), undefined)) };
};
