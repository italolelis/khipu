import { addMonths } from "@/lib/holding-period";
import { convert, loadFxRates } from "@/lib/money/currency";
import type { Scope } from "@/lib/scope";
import { costKind } from "@/lib/property/kinds";
import { listSubscriptions } from "@/lib/subscriptions";
import { CYCLES, type Cycle } from "@/lib/subscriptions/cadence";
import { forecast } from "@/lib/subscriptions/deadlines";
import { isPrimaryKind } from "@/lib/subscriptions/kinds";
import {
  SINKING_WINDOW_MONTHS, monthlyInstalmentStreams, sinkingFundFrom, splitKnownPayments,
  type IrregularCharge, type KnownPayment, type SinkingFund,
} from "./sinking";

/* ---------------------------------------------------------------------------
   THE KNOWN IRREGULAR CHARGES, READ (khipu-private#294): the I/O half of `sinking.ts`.

   REUSE, NOT REDEFINITION. A subscription's or commitment's next dates are
   `forecast`'s (the same arithmetic the Subscriptions calendar draws, trial and
   anchor handling included); "less often than monthly" is `CYCLES[cycle].perYear`
   below twelve, so a cycle added there is classified without a list to edit here.
   Property instalments owed to a seller and costs with a due date come from the
   property aggregate, unpaid and falling inside the window.

   NOTHING FROM CATEGORY HISTORY, and nothing from a loan's repayment schedule:
   `sinking.ts` says why on both counts.
--------------------------------------------------------------------------- */

/** Billings a year at or below which a cycle is "less often than monthly". */
const MONTHLY_PER_YEAR = CYCLES.monthly.perYear;

/*
   WHY THE SET-ASIDE IS ADDITIVE TO THE SURPLUS. The surplus the ladder spends is a
   MEDIAN month, and a median month has no quarterly or annual bill in it: those
   fall in a few months and the median sits among the rest. So what is set aside
   for them is not already counted in the surplus, and subtracting it is not a
   double count. Monthly bills are the opposite, which is why they are excluded
   above and loan repayments in `sinking.ts`.
*/
/** What a reader calls a property instalment, by kind. */
const INSTALMENT_LABEL: Record<string, string> = {
  deposit: "Property deposit", instalment: "Property instalment",
  "top-up": "Property top-up payment", handover: "Property handover payment",
};

/**
 * `living` splits off the large dated payments (`splitKnownPayments`), which are
 * Goals of their own; the fund returned holds the routine bills only.
 */
export async function sinkingFundFor(
  scope: Scope, currency: string, asOf: string, living: number,
): Promise<{ sinking: SinkingFund; payments: KnownPayment[] }> {
  const [subs, costs, instalments, rates] = await Promise.all([
    listSubscriptions(scope, asOf), scope.store.properties.costs(),
    scope.store.properties.instalments(), loadFxRates(scope),
  ]);
  const to = addMonths(asOf, SINKING_WINDOW_MONTHS);
  const charges: IrregularCharge[] = [];
  const add = (c: Omit<IrregularCharge, "base">) =>
    charges.push({ ...c, base: convert(c.amount, c.currency, currency, asOf, rates) });

  const irregular = subs.filter((s) => CYCLES[s.cycle as Cycle].perYear < MONTHLY_PER_YEAR);
  const byId = new Map(irregular.map((s) => [s.id, s]));
  const months = forecast(irregular.map((s) => ({
    id: s.id, name: s.name, amount: s.effectiveAmount, cycle: s.cycle,
    anchorOn: s.observed?.last ?? s.anchorOn, startedOn: s.startedOn, noticeDays: s.noticeDays,
    minTermMonths: s.minTermMonths, cancelAtTermOnly: s.cancelAtTermOnly, rollover: s.rollover,
    trialEndsOn: s.trialEndsOn, trialAmount: s.trialAmount, status: s.status,
  })), SINKING_WINDOW_MONTHS, asOf);
  for (const m of months) {
    for (const c of m.charges) {
      const s = byId.get(c.subscriptionId)!;
      add({
        source: isPrimaryKind(s.kind) ? "subscription" : "commitment",
        name: c.name, date: c.date, amount: c.amount, currency: s.currency,
      });
    }
  }

  const due = (d: string | null) => d !== null && d > asOf && d <= to;
  for (const c of costs) {
    if (c.paidOn === null && due(c.dueOn)) {
      add({ source: "property-cost", rowId: c.id, name: costKind(c.kind)?.label ?? c.kind, date: c.dueOn!, amount: c.amount, currency: c.currency });
    }
  }
  /* A plan billed monthly or more often is already inside monthly living costs, the
     way a loan repayment is (`sinking.ts`): setting it aside again counts it twice. */
  const monthly = monthlyInstalmentStreams(instalments);
  for (const i of instalments) {
    if (monthly.has(`${i.propertyId}:${i.kind}`)) continue;
    if (i.paidOn === null && due(i.dueOn)) {
      add({ source: "property-instalment", rowId: i.id, name: INSTALMENT_LABEL[i.kind] ?? `Property ${i.kind}`, date: i.dueOn, amount: i.baseAmount, currency: i.currency });
    }
  }
  const { routine, payments } = splitKnownPayments(charges, living);
  return { sinking: sinkingFundFrom(routine), payments };
}
