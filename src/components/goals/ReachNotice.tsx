import { Callout } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { Money } from "@/components/ui/money";
import type { GoalPlan, SetReach } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   What the SET says about itself: one surplus, the emergency fund first, and the
   Goal that gives way first.

   THE GOAL IS FOUND BY ID. `breaksFirst` is an id, so the name printed here is
   looked up rather than parsed out of anything, and a rename cannot detach it.

   NOTHING HERE IS A ZERO FOR AN UNKNOWN. With no closed month of cashflow the
   surplus is not known, and the tile says why instead of printing a figure.
--------------------------------------------------------------------------- */

export function ReachStat({ reach }: { reach: SetReach }) {
  if ("withheld" in reach) return <Stat label="Reachable" withheld={reach.withheld} />;
  return reach.breaksFirst === null
    ? <Stat label="Reachable" value="All fit" note="against one monthly surplus" tone="pos" />
    : <Stat
        label="Reachable"
        value="Not all"
        note={reach.jointlyImpossible
          ? "each fits alone, not together"
          : "one surplus cannot serve every goal"}
        tone="warn"
      />;
}

export function ReachNotice({ plan, currency }: { plan: GoalPlan; currency: string }) {
  const r = plan.reach;
  if ("withheld" in r) return null;
  const fmt = (n: number) => <Money n={n} currency={currency} decimals />;
  const breaks = plan.goals.find((g) => g.id === r.breaksFirst);
  const call = "withheld" in r.emergency ? null : r.emergency;

  return (
    <>
      {call && call.gap > 0 && (
        <Callout variant="info" title="The emergency fund comes first">
          It is short by {fmt(call.gap)}; building it takes {fmt(call.taken)} a month of
          the {fmt(r.surplus)} surplus before any goal is served.
        </Callout>
      )}
      {breaks && (
        <Callout
          variant="warn"
          title={<>{breaks.name} is where the plan breaks first</>}
        >
          {r.jointlyImpossible
            ? "Every goal fits the surplus on its own, but not all of them together. "
            : ""}
          Goals are served earliest date first against one surplus of {fmt(r.surplus)} a month;
          this is the first that does not fit.
        </Callout>
      )}
    </>
  );
}
