/* ---------------------------------------------------------------------------
   `GET /money-flow` (#197): one timeframe of the Overview's money flow, over the
   Operation the Overview's picker calls (`src/services/overview.ts`). Cashflow's
   Trend tab is the default window of the same read.

   ITS OWN RESOURCE, not more of `/cashflow-months`: the window is closed months
   only, picked by preset or range, and a running or short month is left out of
   it, where the month list carries every month there is.

   THE TYPICAL MONTH IS IN WHOLE UNITS, as the tiles print it: left over is what
   the other three leave after rounding (`lib/pillars.ts` § asPrinted), so an app that rounded for
   itself could put a different figure on the phone than on the web.

   A WINDOW THAT CANNOT BE MEASURED answers 200 with every figure WITHHELD and the
   screen's reason. An unreadable query is 400, where the page falls back to its
   default: a client that asked for a window must not be handed another.
--------------------------------------------------------------------------- */
import { getMoneyFlow as getMoneyFlowOp, MONEY_FLOW_PRESETS, type MoneyFlowRead, type PresetKey } from "@/services/overview";
import { ApiProblem } from "../problem";
import { money, moneyFigure, numberFigure, type DomainFigure } from "../figure";
import { need, type Handler } from "../handler-types";

/** The wire's names for the picker's presets. */
const PRESETS: Record<string, PresetKey> = {
  THIS_QUARTER: "this-quarter", THIS_YEAR: "this-year", LAST_MONTH: "last-month", LAST_QUARTER: "last-quarter",
  LAST_YEAR: "last-year", LAST_3_MONTHS: "3m", LAST_6_MONTHS: "6m", LAST_12_MONTHS: "12m",
};

function queryOf(period: string | undefined, from: string | undefined, to: string | undefined): Record<string, string> {
  const range = from !== undefined || to !== undefined;
  if (range && period !== undefined) throw new ApiProblem("invalid-request", "Give `period`, or `from` and `to`, not both.");
  if (range) {
    if (from === undefined || to === undefined) throw new ApiProblem("invalid-request", "Give `from` and `to` together.");
    if (from > to) throw new ApiProblem("invalid-request", "`from` is after `to`.");
    return { from, to };
  }
  if (period === undefined) return {};
  const preset = Object.hasOwn(PRESETS, period) ? PRESETS[period] : undefined;
  if (!preset || !MONEY_FLOW_PRESETS.includes(preset)) {
    throw new ApiProblem("invalid-request", `\`period\` is one of ${Object.keys(PRESETS).join(", ")}.`);
  }
  return { period: preset };
}

export function typicalMonth({ flow: f, printed, currency: cur }: MoneyFlowRead) {
  const known = f.kind === "known" ? { f, shown: printed! } : undefined;
  const no = f.kind === "withheld" ? { withheld: f.reason } : undefined;
  const amount = (n: number | undefined) => moneyFigure(no ?? n!, cur);
  const share = (v: DomainFigure | undefined) => numberFigure(no ?? v!);
  const withheldShare = known?.f.invested.withheld ? { withheld: known.f.invested.withheld } : undefined;
  return {
    income: amount(known?.shown.income),
    spent: amount(known?.shown.spent),
    invested: amount(known?.shown.invested),
    left_over: amount(known?.shown.left),
    spent_share: share(known?.shown.spentShare),
    invested_share: share(withheldShare ?? known?.shown.investedShare),
    left_over_share: share(known?.shown.leftShare),
    fixed_over_limit: amount(known?.f.fixed.over),
    day_to_day_over_limit: amount(known?.f.dayToDay.over),
    invested_short_of_target: amount(known?.f.invested.short),
  };
}

export const windowToWire = (resolved: MoneyFlowRead["resolved"]) => "withheld" in resolved
  ? { status: "WITHHELD", reason: resolved.withheld, months: [], open_months: [] }
  : { status: "KNOWN", months: resolved.ids, span: resolved.span, open_months: resolved.open };

export const getMoneyFlow: Handler<"getMoneyFlow"> = async ({ ctx, query }) => {
  const r = await getMoneyFlowOp(need(ctx), { query: queryOf(query.period, query.from, query.to) });
  const { resolved, view: { year, flow, dayToDay }, income, currency: cur } = r;
  const w = income.window;
  return {
    status: 200,
    body: {
      base_currency: cur,
      window: windowToWire(resolved),
      closed_months: r.closed,
      typical_month: typicalMonth(r),
      target_invested_share: r.investTarget,
      totals: {
        income: money(year.income, cur), fixed: money(year.fixed, cur),
        variable: money(year.variable, cur), invest: money(year.invest, cur),
        net_sales: money(year.netSales ?? 0, cur),
        own_transfers: { in: money(year.ownTransfers?.in ?? 0, cur), out: money(year.ownTransfers?.out ?? 0, cur) },
        months_counted: year.months,
        months_left_out: year.ownGapMonths ?? 0,
      },
      monthly: flow.map((m) => ({
        month: m.month, income: money(m.income, cur), fixed: money(m.fixed, cur),
        variable: money(m.variable, cur), invest: money(m.invest, cur),
      })),
      day_to_day: dayToDay.map((d) => ({ category: d.label, amount: money(d.amount, cur) })),
      income_streams: "withheld" in w
        ? { status: "WITHHELD", reason: w.withheld, rows: [] }
        : {
          status: "KNOWN",
          rows: w.rows.map((s) => ({
            key: s.key, kind: s.kind.toUpperCase().replace("-", "_"), label: s.label,
            category_id: s.categoryId, amount: money(s.amount, cur), share: s.share * 100,
          })),
          by_month: w.bars.map((b) => ({
            month: b.month,
            parts: Object.entries(b.parts).map(([key, amount]) => ({ key, amount: money(amount, cur) })),
          })),
          over_itemised: money(w.overItemised, cur),
        },
    },
  };
};
