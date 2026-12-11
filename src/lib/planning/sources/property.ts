import type { Scope } from "@/lib/scope";
import { convert, loadFxRates } from "@/lib/money/currency";
import { getProfile } from "@/lib/profile";
import { listProperties, loanPayments } from "@/lib/property";
import { INSTALMENT_KIND_LABEL } from "@/lib/property/labels";
import type { ExcludedCharge, ExpectationSource, ExpectedCharge, Expectations } from "../types";

/* ---------------------------------------------------------------------------
   Property, as the forecast sees it.

   THE ONLY PLACE OUTSIDE lib/property THAT PUTS A PROPERTY IN THE CASHFLOW. The
   budget and cashflow screens consume `ExpectedCharge`, which knows nothing about
   transfer duty, jurisdiction packs or acquisition-versus-financing. Deleting this
   file would remove property from the forecast and break nothing else, which is
   the test of whether the seam is real — the same test the subscriptions source
   passes beside it.

   THREE KINDS OF PROMISED MONEY, FROM THREE TABLES.

   1. A COMMITTED COST is invoiced or contractually due and unpaid: certain money
      leaving in a known month. Incurred costs already happened and are
      Transactions; undated ones count toward nothing and are named on the
      property rather than guessed at here.

   2. AN UNPAID INSTALMENT is owed to the seller. On an indexed series the stored
      figure is the CONTRACT figure and not what will actually leave — so the
      label says "contract figure" on exactly those rows and on no others. The
      alternative was to project the indexation forward, which would put a
      computed guess in the forecast wearing the same clothes as a certainty.

   3. A LOAN REPAYMENT comes from the derived schedule, one charge per payment
      date. Nothing about a loan is stored except its terms, so this is the only
      honest source for it.

   ONE `ref` PER THING, NAMESPACED BY TABLE. `committedByCategory` merges items on
   `(sourceId, ref)`, so a bare row id meant cost 7 and instalment 7 became one
   line carrying both amounts under one label — invisible on screen, and wrong
   precisely in the provenance list a reader opens when a figure looks off. Three
   tables feed one source, so the id was never unique on its own. A loan shares
   ONE ref across all twelve of its repayments, deliberately: twelve repayments
   are one commitment, and listing them twelve times makes provenance useless.

   AN OVERDUE ANYTHING IS NOT EMITTED, and that is the decision this file exists
   to record. The port's first rule is that an Expectation is strictly in the
   future — it is what stops one euro being counted once as a Transaction and once
   as a plan. Overdue money is real and unpaid, but it is not future money.
   Shifting it to today fabricates a date; dropping it quietly would make a bill
   already missed less visible than one that is not yet due. So it is left out
   here and carried on the property itself — a cost with its age in days, an
   instalment inside `instalmentsOutstanding` and flagged `overdue` — where the
   reader will act on it.

   CONVERTED HERE, AND THAT IS NOT WHERE IT BELONGS. `expectedByMonth` sums
   `amount` with no regard for currency, so emitting a Swiss franc invoice would
   add francs to a euro month total — the 1:1 assumption again, this time inside
   the forecast. Until the port carries a converted figure of its own, this source
   converts and a charge with no rate is not emitted at all. A source that does
   not convert is therefore still wrong in that total, which is the argument for
   moving this into the port rather than copying it sideways.

   AND WHAT CANNOT BE CONVERTED IS REPORTED, NOT DROPPED. The port carries a
   second list for exactly this, so a charge with no rate is named beside the
   total rather than disappearing from it. Before that channel existed, a row in
   the property's own currency with no rate to the REPORTING currency was
   invisible everywhere — the property named only rows whose currency differed
   from its OWN, which is a different exclusion.

   AT TODAY'S RATE, because there is no rate for a future date and inventing one
   would be worse than using the only one that exists.

   PROPERTY LOANS ONLY. `loans.property_id` is nullable — a car loan is borrowing
   with nothing behind it — and emitting one from a source labelled "Property"
   would attribute it to a property on the screen that explains where figures came
   from. A wrong sentence is worse than a missing one. Repayments on unsecured
   borrowing therefore reach no forecast yet; that is one file plus a registry
   line, and it is not this file.
--------------------------------------------------------------------------- */

export const propertyExpectations: ExpectationSource = {
  id: "property",
  label: "Property",

  async expected(scope: Scope, from: string, to: string): Promise<Expectations> {
    const out: ExpectedCharge[] = [];
    const excluded: ExcludedCharge[] = [];
    const base = (await getProfile(scope)).currency;
    const asOf = new Date().toISOString().slice(0, 10);
    /* ONCE, ABOVE `emit`, WHICH IS CALLED PER COST, PER INSTALMENT AND PER LOAN
       REPAYMENT — a twelve-month window over a handful of loans is already
       dozens of conversions. This function reads the profile, the properties
       and the repayment schedules, so one more read is in keeping. */
    const rates = (await loadFxRates(scope));

    /**
     * Convert, round and record — or record nothing, if there is no rate.
     *
     * One helper because the alternative is the same six lines three times, and
     * the currency check is the one this feature has now got wrong five times.
     */
    const emit = (
      date: string, amount: number, currency: string, label: string, ref: string,
    ) => {
      // Strictly after `from`, and not after `to`. The lower bound is the port's
      // own invariant; the upper is the window the caller asked for, and a charge
      // four years out is not something a twelve-month forecast should include.
      if (date <= from || date > to) return;

      const converted = currency === base ? amount : convert(amount, currency, base, asOf, rates);
      /* NO RATE, SO NOT IN THE TOTAL — BUT SAID OUT LOUD. This used to return
         here and the money vanished: out of the forecast, out of every test, and
         invisible to the reader unless the row also happened to differ from the
         PROPERTY's currency, which is a different exclusion entirely. Now it
         goes in the other list and the screen names it beside the total. */
      if (converted == null) {
        excluded.push({
          date, amount, currency, label, sourceId: "property", ref,
          reason: `no rate for ${currency} is available`, scope: "property",
        });
        return;
      }

      out.push({
        date,
        // Magnitude, in the reporting currency. The sign is implied by an
        // expectation being an outflow.
        amount: Math.round(converted * 100) / 100,
        currency: base,
        // Nothing here is a budget category — nobody budgets a transfer duty or a
        // handover instalment monthly — so nobody has filed it, and null is the
        // honest answer rather than inventing a home for it.
        categoryId: null,
        label,
        sourceId: "property",
        ref,
        scope: "property",
      });
    };

    const properties = await listProperties(scope);

    for (const property of properties) {
      for (const cost of property.costs) {
        if (cost.state !== "committed" || !cost.dueOn) continue;
        // The property first, because "Notary" alone is unreadable once a reader
        // has two of them.
        emit(cost.dueOn, cost.amount, cost.currency,
          `${property.name} — ${cost.label}`, `cost:${cost.id}`);
      }

      for (const instalment of property.instalments) {
        if (instalment.state === "paid") continue;
        const kind = INSTALMENT_KIND_LABEL[instalment.kind];
        emit(
          instalment.dueOn, instalment.baseAmount, instalment.currency,
          /* Said on the indexed rows and on no others. If every row carried the
             caveat it would stop distinguishing anything, and the reader would
             learn to ignore it on the one row where it is the whole point. */
          instalment.indexed
            ? `${property.name} — ${kind} (contract figure)`
            : `${property.name} — ${kind}`,
          `instalment:${instalment.id}`,
        );
      }
    }

    /* ONE QUERY FOR EVERY LOAN, rather than one per property: the schedules are
       derived from terms and events, and asking per property would re-read the
       events table once per property to answer the same question. */
    const mine = new Map(properties.map((p) => [p.id, p.name]));
    for (const payment of await loanPayments(scope, from, to)) {
      const propertyName = payment.propertyId == null ? null : mine.get(payment.propertyId);
      // Not a property loan, or not one of this reader's properties. Either way
      // this source has nothing truthful to say about it.
      if (!propertyName) continue;
      emit(payment.date, payment.amount, payment.currency,
        `${propertyName} — ${payment.name}`, `loan:${payment.loanId}`);
    }

    return { charges: out, excluded };
  },
};
