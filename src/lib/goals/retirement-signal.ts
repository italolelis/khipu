import { money, pct } from "@/lib/format";
import type { Signal } from "@/lib/signals";
import type { Projection } from "./projection";
import { contributionToClose, type Shortfall } from "./shortfall";

/* ---------------------------------------------------------------------------
   A retirement Shortfall, as a finding on the overview.

   WORTH ATTENTION, NEVER WORTH MONEY. The gap is a monthly figure in TODAY'S
   money against a target the reader chose, not a yield that can be banked this
   year; ranking it beside "€90,000 of idle cash" by a made-up annual value would
   corrupt the ordering every other finding relies on. So it carries a severity
   and no `annualValue`, which also keeps it out of "total on the table".

   READ, NEVER RECOMPUTED. The gap is the `Shortfall`'s own `perMonth` (and its
   `fromPot`, `fromState` and `targetPerYear`), the figures the Retirement panel
   prints, so the two agree. The extra contribution is `contributionToClose`'s own
   result, the one the Goal ladder uses (`ladder.ts`); the panel does not show it.
   Money is formatted in WHOLE UNITS, as the panel does (`ProjectedPot`): cents
   on a figure that is a decades-ahead estimate would claim a precision it lacks,
   and "€1,333.33" here beside "€1,333" there reads as two different gaps. The
   Shortfall is already in the reporting currency, which is the one figure here
   that is converted, and it says so (`basis: "todays-money"`) rather than this
   file assuming it. Where state income was itself converted at the latest rate
   the panel warns that the gap may move, so `basedOn` says so too.

   SILENCE IS THE DEFAULT. A surplus produces nothing, and so does every withheld
   reason (no target, no date, an unconvertible state pension, a refused pot): a
   gap in the DATA is not a gap in the FINANCES, and a finding about one would be
   a guess at what the reader wants or owns.

   SEVERITY: `high` when the pot and the state income that has started cover
   under half the target, `medium` otherwise. Under half means that moving the
   date or the funding will not close it — the target itself has to change — the
   same cut `goalSignals` makes for an unreachable Goal. Neither is `critical`,
   which is reserved for what is already costing money.
--------------------------------------------------------------------------- */

/** The share of the target that provision must cover to stay clear of `high`. */
const COVERED_SHARE_FOR_MEDIUM = 0.5;

export function retirementSignals(
  reading: { projection: Projection; shortfall: Shortfall },
  currency: string,
): Signal[] {
  const { projection, shortfall } = reading;
  /* A Shortfall exists only over a projected pot, so the second test never
     refuses a real one; it is what lets `contributionToClose` take its types. */
  if (shortfall.kind !== "shortfall" || projection.kind !== "projected") return [];

  const fmt = (n: number) => money(n, currency);
  const { assumptions, fromPot, fromState, targetPerYear } = shortfall;
  const extra = contributionToClose(shortfall, projection);
  /* A contribution that overflows is a rate the compounding cannot support, not a
     figure; it is left out rather than printed as one. */
  const closes = Number.isFinite(extra) && extra > 0;
  const date = shortfall.retirementDate;

  return [{
    id: "retirement-shortfall",
    domain: "retirement",
    title: `Retirement income falls ${fmt(shortfall.perMonth)} a month short, in today's money`,
    detail:
      `Your pot and state income would cover ${fmt((fromPot + fromState) / 12)} of the ` +
      `${fmt(targetPerYear / 12)} a month you want from ${date}.` +
      (closes
        ? ` Paying in ${fmt(extra)} a month more would close it, at your own assumed ` +
          `${pct(projection.assumptions.realReturn)} real return.`
        : ""),
    action: "Raise what you pay in, move the retirement date, or lower the target; the Retirement reading shows each effect.",
    href: "/goals/retirement",
    severity: (fromPot + fromState) < targetPerYear * COVERED_SHARE_FOR_MEDIUM ? "high" : "medium",
    basedOn: [
      `target income ${fmt(assumptions.targetMonthlyIncome)}/mo`,
      `withdrawal rate ${pct(assumptions.withdrawalRate)}`,
      `real return ${pct(projection.assumptions.realReturn)}`,
      `retirement date ${date}`,
      ...(shortfall.converted.length > 0 ? ["state income converted at the latest rate"] : []),
      `gap ${fmt(shortfall.perMonth)}/mo`,
      ...(closes ? [`extra contribution ${fmt(extra)}/mo`] : []),
    ],
  }];
}
