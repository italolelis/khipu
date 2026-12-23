/* ---------------------------------------------------------------------------
   THE SUBSCRIPTIONS CARD'S FACTS (#155, proposal § 5 and § 13.1).

   TRACKED, AND ACTIVE AT ANY POINT IN THE WINDOW. A subscription the reader keeps
   on the Subscriptions page counts when its life overlaps 1 January to the cutoff:
   it started on or before the cutoff and had not ended before 1 January. One that
   ended in May was still paid for in 2026, so it is in the count. An ignored
   proposal is not tracked and never counts.

   WHEN IT STARTED is the reader's start date, else the first attached charge,
   else the day it was added: the same order `listSubscriptions` reads its terms in.
   When it ended is the reader's end date, else, for one marked ended, its last
   charge. One marked ended with neither is counted as still running, because
   nothing says when it stopped.

   THE COST IS WHAT THEY COST A YEAR, NOT WHAT WAS PAID IN THE WINDOW (§ 13.1): the
   `perYear` Subscriptions already shows, summed, converted into the reporting
   currency at the cutoff, since it is a figure about the subscriptions as they
   stood then. One with no price yet is COUNTED and left out of the cost, and the
   card says how many; pricing it at zero would make the total look complete.
   A currency with no rate withholds the cost rather than leaving its share out.
--------------------------------------------------------------------------- */
import type { Scope } from "@/lib/scope";
import { convert, loadFxRates } from "@/lib/money/currency";
import { listSubscriptions, type Subscription } from "@/lib/subscriptions";
import type { Figure, WrappedSubscriptions } from "./facts";

const dayOf = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

const startOf = (s: Subscription) => s.startedOn ?? s.observed?.first ?? dayOf(s.createdAt);
const endOf = (s: Subscription) => s.endedOn ?? (s.status === "ended" ? s.observed?.last ?? null : null);

/** The tracked subscriptions active in `[from, through]` and what they cost a year, or none when there are none. */
export async function subscriptionFacts(
  scope: Scope, base: string, from: string, through: string,
): Promise<{ facts: WrappedSubscriptions | undefined; inputs: unknown }> {
  const all = await listSubscriptions(scope, through);
  const counted = all.filter((s) => {
    if (s.status === "ignored") return false;
    const end = endOf(s);
    return startOf(s) <= through && (end === null || end >= from);
  });
  const inputs = counted.map((s) => [s.id, s.perYear, s.currency, s.effectiveAmount, startOf(s), endOf(s)]);
  if (counted.length === 0) return { facts: undefined, inputs };

  const priced = counted.filter((s) => s.effectiveAmount !== null);
  const rates = priced.some((s) => s.currency !== base) ? await loadFxRates(scope) : new Map();
  let sum = 0;
  const noRate = new Set<string>();
  for (const s of priced) {
    const v = convert(s.perYear, s.currency, base, through, rates);
    if (v === null) noRate.add(s.currency); else sum += v;
  }
  const costPerYear: Figure = noRate.size
    ? { kind: "withheld", reason: `there is no exchange rate from ${[...noRate].sort().join(", ")} into ${base} on or before ${through}` }
    : priced.length === 0
      ? { kind: "withheld", reason: "none of them has a price yet" }
      : { kind: "known", value: Math.round(sum * 100) / 100 };

  /* The newest is the one that started last; a tie goes to the one added last. */
  const newest = [...counted].sort((a, b) => startOf(b).localeCompare(startOf(a)) || b.id - a.id)[0]!;

  return {
    inputs,
    facts: {
      count: counted.length,
      costPerYear,
      unpriced: counted.length - priced.length,
      newest: { name: newest.name, since: startOf(newest) },
    },
  };
}
