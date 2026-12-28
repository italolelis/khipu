/* ---------------------------------------------------------------------------
   `GET /overview` (#201): the web's landing page as one read, so an app's first
   screen shows what the page does.

   THE SAME THREE READS THE PAGE MAKES (`app/(dashboard)/page.tsx`): `getOverview`,
   `getMoneyFlow` for the default window, and whether a Wrapped year is ready.
   Left over, net worth and each finding go through the mappers their own
   resources use, and Left over's terms and charts stay on `GET /money-flow`.
   The health score is left out: the app does not draw it.

   WITHHELD WHERE THE PAGE HIDES. With nothing imported the page is the setup
   checklist and no figure, so every figure here is withheld with that. While a
   Source is broken the month in flight has no card, so its figures are withheld
   with the Source's name.
--------------------------------------------------------------------------- */
import {
  attentionOf, getMoneyFlow, getOnboarding, getOverview as getOverviewOp, monthPace, type Overview,
} from "@/services/overview";
import { getWrappedYears } from "@/services/wrapped";
import { money, moneyFigure, type DomainFigure, type Withhold } from "../figure";
import { need, type Handler } from "../handler-types";
import { signalToWire } from "./cashflow";
import { typicalMonth, windowToWire } from "./money-flow";
import { toWire as netWorthToWire } from "./net-worth";

const NO_COST = "no price is recorded, so what missing this date costs is unknown";

const PACE = { under: "UNDER", on: "ABOUT_TYPICAL", over: "OVER" } as const;

export function monthSoFarToWire({ currency, soFar: f, soFarWithheld }: Pick<Overview, "currency" | "soFar" | "soFarWithheld">) {
  const hidden: Withhold | undefined = !f ? { withheld: soFarWithheld ?? "there is no month to report yet" }
    : f.incompleteBecause
      ? { withheld: `${f.incompleteBecause} has stopped syncing, so this month is short of its spending` }
      : undefined;
  const pace = f && !hidden ? monthPace(f) : {};
  const amount = (v: DomainFigure) => moneyFigure(v, currency);
  return {
    ...(f ? { label: f.label, day: f.day, days_in_month: f.days } : {}),
    discretionary_spent: amount(hidden ?? f!.spentVariable),
    typical_month: amount(hidden ?? f!.typicalVariable),
    projected: amount(hidden ?? pace.projected ?? { withheld: "it is too early in the month to call a pace" }),
    ...(pace.verdict ? { pace: PACE[pace.verdict] } : {}),
  };
}

export const getOverview: Handler<"getOverview"> = async ({ ctx }) => {
  const context = need(ctx);
  const [data, flow, wrapped, setup] = await Promise.all([
    getOverviewOp(context), getMoneyFlow(context, { query: {} }),
    getWrappedYears(context, undefined), getOnboarding(context),
  ]);
  const cur = data.currency;
  const nothing: Withhold | undefined = setup.empty
    ? { withheld: `nothing is imported yet (${setup.done} of ${setup.total} setup steps done)` }
    : undefined;
  const typical = typicalMonth(flow);
  const none = nothing && moneyFigure(nothing, cur);
  const attention = attentionOf(data);
  const change = data.portfolioChange;

  return {
    status: 200,
    body: {
      base_currency: cur,
      ...(data.greetName ? { greet_name: data.greetName } : {}),
      ...(!nothing && wrapped.notice !== null ? { wrapped_year: wrapped.notice } : {}),
      window: windowToWire(flow.resolved),
      left_over: none ?? typical.left_over,
      left_over_share: nothing ? { status: "WITHHELD" as const, reason: nothing.withheld } : typical.left_over_share,
      attention: nothing ? { gaps: [], findings: [], total_findings: 0 } : {
        gaps: attention.gaps.map((g) => ({ source: g.name, since: g.since, failing: g.failing })),
        findings: attention.findings.map((s) => signalToWire(s, data.signals.currency)),
        total_findings: attention.total,
      },
      month_so_far: monthSoFarToWire(nothing ? { currency: cur, soFarWithheld: nothing.withheld } : data),
      net_worth: netWorthToWire(
        { netWorth: data.netWorth, currency: cur, empty: !!nothing || data.netWorthEmpty },
        nothing,
      ),
      portfolio_change: {
        amount: moneyFigure(nothing ?? (change ? change.amount : { withheld: data.portfolioChangeWithheld! }), cur),
        ...(!nothing && change ? { since: change.since } : {}),
      },
      assets: nothing ? [] : data.assets.map((a) => ({ label: a.label, value: money(a.value, cur) })),
      commitments: {
        total: moneyFigure(nothing ?? data.committedTotal, cur),
        left_out: nothing ? 0 : data.committedLeftOut,
        months: nothing ? [] : data.committed.map((m) => ({
          month: m.month, total: money(m.total, cur),
          charges: m.charges.map((c) => ({ name: c.name, date: c.date, amount: money(c.amount, cur) })),
        })),
        deadlines: nothing ? [] : data.pins.map((p) => ({
          date: p.date, name: p.name, urgent: p.urgent,
          cost_of_missing: moneyFigure(p.cost ?? { withheld: NO_COST }, p.currency),
        })),
      },
    },
  };
};
