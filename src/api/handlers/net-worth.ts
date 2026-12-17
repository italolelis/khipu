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

   The totals are calculated, not reported. Name any balances Khipu also
   worked out from transactions, or describe the inputs when there are none.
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

const ALL_COST_NOT_DERIVABLE: Withhold = {
  withheld: "no position's cost is derivable from the imported history, so there is no total to state",
};

export function toWire(d: NetWorthData): WireNetWorth {
  const { netWorth: nw, currency, empty } = d;
  const named = (bucket?: NetWorthBucket) =>
    nw.derived.filter((a) => bucket === undefined || a.bucket === bucket).map((a) => a.name);
  const source = (inputs: readonly string[], bucket?: NetWorthBucket) => {
    const accounts = named(bucket);
    return { derivedFrom: accounts.length ? accounts : inputs };
  };
  const total = (v: number, inputs: readonly string[], bucket?: NetWorthBucket) =>
    moneyFigure(empty ? NOTHING_RECORDED : v, currency, source(inputs, bucket));

  const unpriced = nw.unpricedPositions;
  return {
    base_currency: currency,
    net: total(nw.net, ["assets", "liabilities"]),
    assets: total(nw.assets, ["liquid cash", "investments", "property", "pensions"]),
    liabilities: moneyFigure(empty ? NOTHING_RECORDED : nw.liabilities, currency, { derivedFrom: ["loan balances outstanding"] }),
    liquid: total(nw.liquid, ["liquid account balances"], "liquid"),
    investments_cost_basis: moneyFigure(
      empty ? NOTHING_RECORDED : nw.investments ?? ALL_COST_NOT_DERIVABLE, currency,
      nw.costUnknownPositions.length
        ? { derivedFrom: [`positions with a known cost; excludes ${nw.costUnknownPositions.join(", ")}`, "broker cash"] }
        : source(["position costs", "broker cash"], "investments"),
    ),
    // What `net` and `assets` count: market value per priced position, cost for the rest.
    investments_value: total(nw.investmentsValue, ["position values", "broker cash"], "investments"),
    // Upper-case on the wire: the API's enum rule (Zalando, `x-extensible-enum`) is UPPER_SNAKE_CASE.
    investments_basis: nw.investmentsBasis === "market" ? "MARKET" : "MIXED",
    investments_market_value: moneyFigure(
      empty ? NOTHING_RECORDED
        : nw.investmentsMarketValue === null
          ? {
            withheld: `${unpriced} of the invested positions ${unpriced === 1 ? "has" : "have"} no market price, `
              + "so a market value would set part-priced holdings against a full cost basis",
          }
          : nw.investmentsMarketValue,
      currency, source(["position market values", "broker cash"], "investments"),
    ),
    property: moneyFigure(empty ? NOTHING_RECORDED : nw.property, currency, { derivedFrom: ["property values"] }),
    pensions: total(nw.pensions, ["reported pensions", "funded pension holdings and cash"], "pensions"),
    leverage_ratio: numberFigure(
      empty ? NOTHING_RECORDED
        : nw.assets > 0 ? nw.leverageRatio
          : { withheld: "there are no assets to measure debt against" },
      source(["assets", "liabilities"]),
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
