import type { Scope } from "@/lib/scope";
import { addCycle, today, type Cycle } from "@/lib/subscriptions/cadence";
import { listSubscriptions } from "@/lib/subscriptions";
import { isPrimaryKind } from "@/lib/subscriptions/kinds";
import { convert, loadFxRates } from "@/lib/money/currency";
import { getProfile } from "@/lib/profile";
import type { ExcludedCharge, ExpectationSource, ExpectedCharge, Expectations } from "../types";

/* ---------------------------------------------------------------------------
   Subscriptions, as seen by the rest of the app.

   THE ONLY PLACE OUTSIDE lib/subscriptions THAT KNOWS SUBSCRIPTIONS EXIST. The
   budget screen and the cashflow screen consume `ExpectedCharge`, which says
   nothing about notice periods, rollovers or price history. Deleting this file
   would remove subscriptions from the budget and the forecast and break nothing
   else — which is the test of whether the seam is real.

   THE BILLING DATES ARE ENUMERATED, NOT DIVIDED. A yearly policy is one charge
   in one month, not a twelfth every month, and a budget screen that smooths it
   would show a reader a month that never happens. The smoothing is a separate
   question, answered by `committedByCategory` where it belongs and labelled as a
   run-rate when it is one.
--------------------------------------------------------------------------- */

/** Guard against a bad anchor spinning: 400 weekly charges is nearly eight years. */
const MAX_CHARGES = 400;

/* CONVERTED, WHICH IT WAS NOT UNTIL NOW. `expectedByMonth` sums `amount` with
   no regard for currency, and this source emitted whatever currency the
   subscription was billed in — so a reader with one dollar subscription had
   dollars added to a euro month total, at par, on the cashflow screen. That is
   the 1:1 assumption `lib/money/currency.ts` says IN CAPITALS it exists to kill,
   sitting in the forecast the whole time the property source was carefully
   avoiding it one file over.

   AT TODAY'S RATE, because there is no rate for a future date and inventing one
   would be worse than using the only one that exists. A charge with no rate at
   all goes into `excluded` and is named beside the total. */

export const subscriptionExpectations: ExpectationSource = {
  id: "subscriptions",
  label: "Subscriptions",

  async expected(scope: Scope, from: string, to: string): Promise<Expectations> {
    const out: ExpectedCharge[] = [];
    const excluded: ExcludedCharge[] = [];
    const base = (await getProfile(scope)).currency;
    const asOf = new Date().toISOString().slice(0, 10);

    /* ONCE, OUTSIDE BOTH LOOPS. This walks up to four hundred billing dates per
       subscription and converts at every one of them; it already reads the
       profile and the subscription table, so it is the right place to read the
       rates too — and the walk itself stays pure arithmetic over dates, which
       is the whole reason khipu-private#153 moved the read up here. */
    const rates = (await loadFxRates(scope));

    for (const sub of await listSubscriptions(scope, from)) {
      // Only live ones. An ended subscription commits nobody to anything, and an
      // ignored one is a row the reader has already said is not a commitment.
      if (sub.status === "ended" || sub.status === "ignored") continue;

      /* THE RUNG IT CLIMBS (#118): the same split the Subscriptions page makes between what a
         reader could cancel and what merely recurs. Decided once, here, where the kind is known. */
      const scope = isPrimaryKind(sub.kind) ? "subscriptions" : "other-recurring";
      const anchor = sub.observed?.last ?? sub.anchorOn ?? sub.startedOn;
      const amount = sub.effectiveAmount;
      // No anchor means no schedule, and a guessed one would put invented money
      // in somebody's forecast. Silence is the correct output.
      if (!anchor || amount === null || amount <= 0) continue;

      let date = anchor;
      for (let i = 0; i < MAX_CHARGES; i++) {
        date = addCycle(date, sub.cycle as Cycle);
        if (date > to) break;
        // STRICTLY AFTER `from`. Anything on or before it has already been
        // booked as a transaction, and emitting it here would count the same
        // euro twice — once as history, once as a plan.
        if (date <= from) continue;

        // Inside a trial the trial price is what leaves the account. A forecast
        // that bills a free trial at full price is wrong in the direction that
        // makes the reader distrust the total.
        const inTrial = sub.trialEndsOn != null && date <= sub.trialEndsOn;
        const due = inTrial ? (sub.trialAmount ?? 0) : amount;
        if (due <= 0) continue;

        const converted = sub.currency === base
          ? due
          : convert(due, sub.currency, base, asOf, rates);
        if (converted == null) {
          excluded.push({
            date, amount: due, currency: sub.currency, label: sub.name,
            sourceId: "subscriptions", ref: String(sub.id),
            reason: `no rate for ${sub.currency} is available`, scope,
          });
          continue;
        }

        out.push({
          date,
          amount: Math.round(converted * 100) / 100,
          // The reporting currency, always. The native figure travels with the
          // exclusion when there is no rate; it never travels with the total.
          currency: base,
          categoryId: sub.categoryId,
          label: sub.name,
          sourceId: "subscriptions",
          ref: String(sub.id),
          scope,
        });
      }
    }

    return {
      charges: out.sort((a, b) => a.date.localeCompare(b.date)),
      excluded: excluded.sort((a, b) => a.date.localeCompare(b.date)),
    };
  },
};

/** Convenience for callers that want the default window: from today, n months. */
export const defaultFrom = () => today();
