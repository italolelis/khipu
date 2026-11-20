import { money } from "@/lib/format";
import type { GoalPlan } from "./plan";
import type { Signal } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   A Goal falling behind, as a finding on the overview.

   WORTH ATTENTION, NEVER WORTH MONEY. A Goal behind schedule is not worth a
   number of euros a year, and inventing one so it could rank beside the
   monetary findings would corrupt the ranking every other signal depends on.
   So it carries a severity and no `annualValue`, which also keeps it out of
   "total on the table" by construction.

   THE VERDICT IS READ, NOT RECOMPUTED. `reach.status` is the plan's own, so the
   finding cannot say "at risk" about a Goal whose card says "reachable".

   SILENCE IS THE DEFAULT. Reachable and met Goals produce nothing, and neither
   does a Goal whose Reach is withheld (no date, no surplus read): a withheld
   verdict is a gap in the data, and nagging about it would be a guess.

   SEVERITY: `unreachable` is `high` — less than half of what it needs is
   coverable, so the date will not be met without changing it. `at-risk` is
   `medium` — most of it is coverable. Neither is `critical`, which is reserved
   for what is about to cost money. Within a severity the report's sort is
   stable over the order given, which is the plan's (date, then id).
--------------------------------------------------------------------------- */

export function goalSignals(plan: GoalPlan, currency: string): Signal[] {
  const fmt = (n: number) => money(n, currency, { decimals: true });
  const out: Signal[] = [];
  /* BY ID, NOT BY THE ORDER THE GOALS WERE LISTED IN: the report's sort is stable
     over its input, so an input order that follows the database would make two
     equal-severity findings swap places between requests. */
  for (const g of [...plan.goals].sort((a, b) => a.id.localeCompare(b.id))) {
    const r = g.reach;
    if (g.met || "withheld" in r || r.status === "reachable") continue;
    out.push({
      id: `goal-${g.id}`,
      domain: "cash",
      title: r.status === "unreachable"
        ? `${g.name} is out of reach at this pace`
        : `${g.name} is at risk`,
      detail:
        `${g.name} needs ${fmt(r.needed)} a month to land on ${g.targetDate}; ${fmt(r.available)} ` +
        `is available after the goals ahead of it, ${fmt(r.shortfall)} short.` +
        (r.behindEmergency ? " With the emergency fund built, it would fit." : ""),
      action: "Move the date, lower the target, or free up surplus; the Goal shows each effect.",
      href: `/goals#goal-${g.id}`,
      severity: r.status === "unreachable" ? "high" : "medium",
      basedOn: [
        `needs ${fmt(r.needed)}/mo`,
        `available ${fmt(r.available)}/mo`,
        `short ${fmt(r.shortfall)}/mo`,
        ...(g.targetDate ? [`target date ${g.targetDate}`] : []),
        ...(r.behindEmergency ? ["behind the emergency fund"] : []),
      ],
    });
  }
  return out;
}
