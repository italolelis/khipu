/* ---------------------------------------------------------------------------
   YEAR-END TAX FINDINGS (#50, ADR-0036, ADR-0006): the engine that runs a
   jurisdiction's dated rules over the reader's facts and hands `/insights`
   ordinary `Signal`s in the `tax` domain.

   TWO HALVES, DIVIDED AT THE CLOCK AND THE DATABASE. This file is pure: rules
   and facts in, dated findings out, so a test can stand on either side of a
   deadline, and a jurisdiction's rules can import its helpers without a cycle
   (the registry imports the rules). `year-end-read.ts` reads the reader's scope
   and builds the facts. Neither reads a clock; `buildSignals` passes today in once.

   NOTHING HERE KNOWS A COUNTRY. A residence whose pack declares no forms, or no
   `yearEnd` rules, produces no findings: silence is the output for a country
   nobody has researched, and borrowing Germany's deadlines for it would be the
   confident wrong date the pack exists to refuse. A year marked as a change of
   residence produces none either, as its pack does.

   THE WINDOW IS THE ENGINE'S, NOT EACH RULE'S. A finding shows from
   `horizonDays` before its last day through that day, inclusive, and not a day
   after: a deadline reminder left up a day late says something false, and a
   rule that had to remember to check would be the one that forgot. Findings
   that arrive already past are dropped here, and a rule with a fixed `due` is
   not even run outside its window, because the ledger it reads is a walk over
   every trade the reader ever made and the overview asks for these on every
   render.

   WORTH ATTENTION, NEVER WORTH MONEY. A finding carries a severity and no annual
   value: `YearEndFinding` has no such field, for the reason written there. The
   overview's cards follow the rule they already have (critical and high only),
   so an ordinary reminder reaches `/insights` and an imminent one the overview.
--------------------------------------------------------------------------- */

import type { Signal } from "@/lib/signals";
import { addDays, daysUntil } from "@/lib/holding-period";
import type { YearEndFacts, YearEndFinding, YearEndRule } from "@/lib/tax/types";

/** A finding with its window resolved, ready to be shown. */
export type DatedFinding = YearEndFinding & { date: string; until: string; authority: string };

/**
 * Run the rules whose window `facts.asOf` is in, and keep the findings still
 * standing. Pure over its arguments.
 */
export async function runYearEnd(rules: YearEndRule[], facts: YearEndFacts): Promise<DatedFinding[]> {
  const out: DatedFinding[] = [];
  for (const rule of rules) {
    const dueOn = rule.due ? `${facts.year}-${rule.due}` : undefined;
    if (dueOn) {
      const left = daysUntil(dueOn, facts.asOf);
      if (left < 0 || left > rule.horizonDays) continue;
    }
    for (const f of await rule.derive(facts)) {
      const date = f.date ?? dueOn ?? f.until;
      const until = f.until ?? date;
      /* A finding with no date cannot be said to be gone after it. */
      if (!date || !until) continue;
      const left = daysUntil(until, facts.asOf);
      if (left < 0 || left > rule.horizonDays) continue;
      out.push({ ...f, date, until, authority: rule.authority });
    }
  }
  return out;
}

/** The severity of a deadline, on the scale the rest of the report uses: close ones reach the overview. */
export function urgency(daysLeft: number): YearEndFinding["severity"] {
  return daysLeft <= 14 ? "high" : "medium";
}

/** The day before a date: the last day a period that ends on `date` is still running. */
export const dayBefore = (date: string): string => addDays(date, -1);

/** A finding as the report carries every other: severity, no annual value, the figures it rests on. */
export function toSignal(f: DatedFinding, year: number): Signal {
  return {
    id: f.id, domain: "tax", title: f.title, detail: f.detail,
    ...(f.action ? { action: f.action } : {}),
    href: `/tax/${year}`,
    severity: f.severity,
    basedOn: [...f.basedOn, f.authority],
  };
}
