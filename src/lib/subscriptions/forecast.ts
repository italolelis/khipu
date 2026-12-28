import type { Scope } from "@/lib/scope";
import { committedOfScope } from "@/lib/planning";
import { getProfile } from "@/lib/profile";
import { listSubscriptions } from "@/lib/subscriptions";
import { today } from "@/lib/subscriptions/cadence";
import { isPrimaryKind } from "@/lib/subscriptions/kinds";
import { cliffPins, type Pin } from "@/lib/subscriptions/pins";

/* ---------------------------------------------------------------------------
   What the reader is committed to over the next twelve months: subscriptions,
   memberships and insurance, month by month and subscription by subscription,
   with the notice deadlines that fall in those months (#200).

   ONE COMPUTATION FOR THE OVERVIEW, THE SUBSCRIPTIONS PAGE AND THE API. The
   months came from the server and the deadlines were worked out in the view, so
   a client of the API could draw the bars and not the diamonds, and the totals
   beside them were summed wherever they were shown.

   THE CHARGES ARE IN THE REPORTING CURRENCY; A DEADLINE'S COST IS NOT. It is one
   further term in the subscription's own currency and carries it. A commitment
   with no rate is in no month and is named in `leftOut`, never added at par.
--------------------------------------------------------------------------- */

export type CommitmentForecast = {
  /** What `months`, `subscriptions` and `total` are in. */
  currency: string;
  total: number;
  months: Array<{
    month: string;
    total: number;
    charges: Array<{ subscriptionId: number; name: string; date: string; amount: number }>;
  }>;
  /** Each subscription's share of `total`, largest first. */
  subscriptions: Array<{ subscriptionId: number; name: string; total: number }>;
  pins: Pin[];
  leftOut: Array<{ subscriptionId: number; name: string; currency: string; reason: string }>;
};

const cents = (n: number) => Math.round(n * 100);

export async function commitmentForecast(scope: Scope): Promise<CommitmentForecast> {
  const asOf = today();
  const [ahead, subs, profile] = await Promise.all([
    committedOfScope(scope, "subscriptions"), listSubscriptions(scope, asOf), getProfile(scope),
  ]);

  /* `ref` is the subscription's id: only the subscriptions source emits this scope. */
  const months = ahead.months.map((m) => ({
    month: m.month,
    total: m.total,
    charges: m.charges.map(({ ref, name, date, amount }) => ({ subscriptionId: Number(ref), name, date, amount })),
  }));

  const per = new Map<number, { name: string; cents: number }>();
  for (const c of months.flatMap((m) => m.charges)) {
    const sum = per.get(c.subscriptionId) ?? { name: c.name, cents: 0 };
    sum.cents += cents(c.amount);
    per.set(c.subscriptionId, sum);
  }

  const shown = new Set(months.map((m) => m.month));
  return {
    currency: profile.currency,
    total: months.reduce((n, m) => n + cents(m.total), 0) / 100,
    months,
    subscriptions: [...per]
      .map(([subscriptionId, s]) => ({ subscriptionId, name: s.name, total: s.cents / 100 }))
      .sort((a, b) => b.total - a.total || a.subscriptionId - b.subscriptionId),
    pins: cliffPins(subs.filter((s) => isPrimaryKind(s.kind)), asOf)
      .filter((p) => shown.has(p.date.slice(0, 7)))
      .sort((a, b) => a.date.localeCompare(b.date) || a.subscriptionId - b.subscriptionId),
    leftOut: ahead.leftOut.map((e) => ({
      subscriptionId: Number(e.ref), name: e.label, currency: e.currency, reason: e.reason,
    })),
  };
}
