import { money } from "@/lib/format";

/* ---------------------------------------------------------------------------
   NET SALES, NAMED WHEREVER A SAVINGS RATE IS SHOWN.

   A month's investing is what its share trades BOUGHT, less what it SOLD, less
   the proceeds of earlier sales made within `SWITCH_WINDOW_DAYS` before each buy (`netTradesByMonth`
   below; trades come per day from `monthly-spend.sql` in both dialects). A month
   that sold more than it bought shows no investing — and no negative either,
   because a savings rate below zero is not what the bucket means. Left unsaid, that quiet zero reads as a month in which
   nothing was traded, and a reader comparing it with their broker finds sales
   they cannot see anywhere. A sale is not income (the income queries require
   `movement is null`) and it is not saving, so it is named instead, with that
   sentence, on every surface that prints the rate: Cashflow, the Overview, the
   health score and the API.

   ONE SENTENCE, HERE, because four surfaces wording it four ways is how two of
   them end up claiming a sale is income.
--------------------------------------------------------------------------- */

/** The line a month's share buying is filed under. The rollup matches on it, so it
    takes any row under that name for its own. */
export const NET_SALES_LINE = "Investments, net of sales";

/** The note that goes beside a savings rate whose period sold more than it bought. */
export function netSalesNote(amount: number, currency: string): string {
  return `Net sales ${money(Math.round(amount), currency)}, not counted as income or saving.`;
}

/* ---------------------------------------------------------------------------
   THE SWITCH WINDOW (ADR-0028).

   A sale is reinvestment only if the money goes back in soon. The carry that
   came first ran from the first trade ever until later buying absorbed it, so a
   reader who sold for a house deposit and let the cash leave read as investing
   nothing until their plan had bought back the whole sale. Nothing checks that a
   sale was reinvested, so the assumption is bounded instead: proceeds offset
   later buys for 31 days, and what is left is disinvestment.
--------------------------------------------------------------------------- */

/**
 * Days after a sale in which a purchase counts as the sale's money going back in.
 *
 * 31 so a monthly plan whose date falls a month after the sale (10 Jan, 10 Feb)
 * is still one switch, and a purchase from day 32 on is new saving. It is a
 * default of this ADR rather than a measured constant; the cost of choosing it
 * badly is named in the ADR's consequences: cash held longer than this and then
 * rebought is counted as saving, with the sale printed beside it as net sales.
 */
export const SWITCH_WINDOW_DAYS = 31;

/** One day's trades after source coverage: buys minus sells, positive when it bought. */
export type TradeDay = { day: string; net: number };

export type TradeMonth = {
  /** The month's buys, less its own sells, less earlier sale proceeds still inside the window. Never negative. */
  amount: number;
  /** What the month's sells exceeded its buys by. Zero when it did not. Not income, not saving. */
  netSales: number;
};

const EPS = 1e-9;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/**
 * Each month's investing from the whole trade history.
 *
 * TWO STEPS, in this order (ADR-0028: "a month's buys minus its sells", then the
 * window):
 *
 * 1. WITHIN A MONTH, buys and sells net, whichever came first. A switch booked
 *    buy-first on the 3rd and sell-second on the 10th is still one switch; an
 *    earlier version matched a sale only against LATER buys and read that month
 *    as saving the whole purchase, which the month aggregate it replaced did not.
 * 2. ACROSS MONTHS, what a month sold beyond what it bought is carried forward,
 *    dated by the month's LAST sale, and offsets later buys only within
 *    `SWITCH_WINDOW_DAYS` of that date, oldest first. The in-month netting is
 *    taken from the month's earliest buys, so the buys left to meet a carried
 *    sale are the later ones and the window is checked against their own dates.
 *
 * A PURE FUNCTION OF THE TRADES: it reads every trade there is, so a month is the
 * same figure whichever months a page slices off afterwards. `netSales` is the
 * month on its own, sells over buys, as the notes beside a rate have always said.
 */
export function netTradesByMonth(trades: TradeDay[]): Map<string, TradeMonth> {
  const perDay = new Map<string, number>();
  for (const t of trades) perDay.set(t.day, (perDay.get(t.day) ?? 0) + t.net);

  const months = new Map<string, Array<[string, number]>>();
  for (const [day, net] of [...perDay].sort(([a], [b]) => a.localeCompare(b))) {
    const list = months.get(day.slice(0, 7)) ?? [];
    list.push([day, net]);
    months.set(day.slice(0, 7), list);
  }

  const lots: Array<{ at: number; left: number }> = [];
  const out = new Map<string, TradeMonth>();
  for (const [month, days] of [...months].sort(([a], [b]) => a.localeCompare(b))) {
    const buys = days.filter(([, n]) => n > EPS);
    const sold = days.filter(([, n]) => n < -EPS).reduce((sum, [, n]) => sum - n, 0);
    const bought = buys.reduce((sum, [, n]) => sum + n, 0);
    let inMonth = Math.min(sold, bought);
    let amount = 0;
    for (const [day, net] of buys) {
      let left = net;
      const offset = Math.min(left, inMonth);
      left -= offset;
      inMonth -= offset;
      const at = dayNumber(day);
      while (lots.length && left > EPS) {
        const lot = lots[0]!;
        if (at - lot.at > SWITCH_WINDOW_DAYS) { lots.shift(); continue; }
        const used = Math.min(lot.left, left);
        lot.left -= used;
        left -= used;
        if (lot.left <= EPS) lots.shift();
      }
      amount += left;
    }
    const netSales = Math.max(0, sold - bought);
    if (netSales > EPS) {
      const lastSale = days.filter(([, n]) => n < -EPS).at(-1)![0];
      lots.push({ at: dayNumber(lastSale), left: netSales });
    }
    out.set(month, { amount, netSales });
  }
  return out;
}
