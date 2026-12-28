import type { Subscription } from "@/lib/subscriptions";

/* ---------------------------------------------------------------------------
   Which notice deadlines a committed-spend chart pins — one rule, two pages.

   A PIN MEANS A CLIFF. A rolling contract has a notice date every month and
   none of them is a date the reader loses anything by missing, so pinning them
   would fill the chart with warnings about nothing. Moved out of the
   Subscriptions view when the overview started drawing the same chart, so the
   two cannot disagree about which dates matter.
--------------------------------------------------------------------------- */

export type Pin = {
  subscriptionId: number;
  date: string;
  name: string;
  /** What one further term costs, in `currency`. Null when no price is known: not zero. */
  cost: number | null;
  /** The subscription's own currency, never the reporting one: nothing here is converted. */
  currency: string;
  urgent: boolean;
};

/** Days inside which a deadline is drawn as urgent. */
export const URGENT_DAYS = 14;

export function cliffPins(
  subs: Pick<Subscription, "id" | "name" | "currency" | "effectiveAmount" | "decision">[], today: string,
): Pin[] {
  return subs
    .filter((s) => s.decision && s.decision.basis !== "rolling" && s.decision.lockInMonths > 1)
    .map((s) => ({
      subscriptionId: s.id,
      date: s.decision!.decideBy,
      name: s.name,
      cost: s.effectiveAmount === null ? null : s.decision!.costOfMissing,
      currency: s.currency,
      urgent: s.decision!.daysLeft <= URGENT_DAYS,
    }))
    .filter((p) => p.date >= today);
}
