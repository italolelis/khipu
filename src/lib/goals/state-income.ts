import type { StoredStateProvision } from "@/domain/state-provisions";
import { convert, type FxRates } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   State provision as INCOME ARRIVING (khipu-private#63). PURE, like `provisionFrom` beside it.

   IT TAKES `StoredStateProvision` ROWS, NOT `FinanceData`, and that is the point:
   nothing here can be handed the read model net worth sums, and nothing in that
   read model can be handed this. The two have no type in common that a careless
   `[...pots, ...income]` could unify. The unit is a rate (`perYear`), never a
   worth, and this module has no function that turns a rate into a stock.

   ANNUALISED AT THE FACE VALUE: a monthly amount is twelve of them. No
   indexation, no tax, no rise at the start date is guessed — those are facts
   about a jurisdiction and a future this app does not know, and silence is the
   valid answer (AGENTS.md § The discipline that matters most).

   ANOTHER CURRENCY IS CONVERTED AT THE LATEST RATE, AND SAYS SO (`perYearBase`).
   The rule "convert at the date of the valuation" is for a figure measured on a
   past date. This is the opposite case: an amount fixed in today's money, valued
   today, so the rate that belongs to it is today's (the latest published on or
   before `on`). It is an estimate of a future payment in the reader's currency,
   the rate may move, and the view labels it as converted rather than measured.
   WITH NO RATE THERE IS NO FIGURE: `perYearBase` is null, the entitlement is
   named in `excluded`, and the shortfall WITHHOLDS rather than total a partial
   picture. Dropping it would only ever raise the apparent gap, but it would do
   so without saying whose money was left out.
--------------------------------------------------------------------------- */

export type StateIncomeItem = {
  id: string;
  name: string;
  /** The amount as recorded, with its period and currency. */
  amount: number;
  period: "month" | "year";
  currency: string;
  /** `YYYY-MM-DD` the income begins. */
  startsOn: string;
  /** Per year, in `currency`. */
  perYear: number;
  /** Per year in the reporting currency: `perYear` itself when the currency matches, converted at the latest rate otherwise, null when no rate exists. */
  perYearBase: number | null;
};

export type StateIncome = {
  items: StateIncomeItem[];
  /** Per year, summed in the reporting currency over the items that have a figure there. Zero when there are none, which is true. */
  perYear: number;
  /** Items with no rate to the reporting currency: named, and not in `perYear`. */
  excluded: Array<{ id: string; name: string; reason: string }>;
};

const PERIODS_PER_YEAR = { month: 12, year: 1 } as const;

export function stateIncomeFrom(
  rows: StoredStateProvision[], currency: string,
  /** The rate table and the day to read it on; without one, another currency has no rate. */
  fx?: { rates: FxRates; on: string },
): StateIncome {
  const items: StateIncomeItem[] = rows.flatMap((r) => {
    /* A stored period outside the two is a row this code did not write; it is left
       out rather than annualised by a guess. */
    if (r.period !== "month" && r.period !== "year") return [];
    const perYear = r.amount * PERIODS_PER_YEAR[r.period];
    return [{
      id: r.id, name: r.name, amount: r.amount, period: r.period, currency: r.currency,
      startsOn: r.startsOn, perYear,
      perYearBase: r.currency === currency ? perYear
        : fx ? convert(perYear, r.currency, currency, fx.on, fx.rates) : null,
    }];
  });
  return {
    items,
    perYear: items.reduce((s, i) => s + (i.perYearBase ?? 0), 0),
    excluded: items.filter((i) => i.perYearBase === null).map((i) => ({
      id: i.id, name: i.name,
      reason: `paid in ${i.currency}, and no exchange rate is available to ${currency}, `
        + `so it is not in the yearly total in ${currency}`,
    })),
  };
}
