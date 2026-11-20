"use client";
import { useState, useTransition } from "react";
import { Callout } from "@/components/ui/section";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { Money } from "@/components/ui/money";
import { linkInstalmentPayment } from "@/app/property/loan-actions";
import type { UnlinkedInstalment } from "@/lib/property";

/* ---------------------------------------------------------------------------
   Paid instalments with no payment linked.

   WHY A MISSING LINK COSTS SOMETHING. `transaction_allocations` reads the link to
   claim the charge, which is what takes the payment out of ordinary spending. An
   instalment recorded as paid with nothing linked therefore counts the same money
   twice — once as the plan, once as the month's run rate — and no screen said so.

   TWO ANSWERS, AND THEY ARE NOT THE SAME FACT. Where a charge matches, this is an
   offer the reader confirms. Where none does, the imported statements contain
   nothing that could have paid it: a statement never pulled, or an account nobody
   connected. That is a gap in the DATA, and the same gap would be hiding other
   spending, so it is said out loud rather than shown as a row with a blank.

   RANKED AND QUANTIFIED, NOT LISTED. Most unlinked instalments on a real plan
   have no candidate at all — they predate the bank history — and a row each would
   be the "twelve amber badges is not advice" failure AGENTS.md names. The count
   carries them; only the actionable offers get a row.
--------------------------------------------------------------------------- */

export function UnlinkedPayments({ rows, onFlash }: {
  rows: UnlinkedInstalment[];
  onFlash: (message: string) => void;
}) {
  const [pending, start] = useTransition();
  const [done, setDone] = useState<number[]>([]);

  const open = rows.filter((r) => !done.includes(r.id));
  if (!open.length) return null;

  const offers = open.filter((r) => r.match && !r.match.ambiguous);
  const ambiguous = open.filter((r) => r.match?.ambiguous);
  const none = open.filter((r) => !r.match);

  const link = (id: number, transactionId: number) => start(async () => {
    const r = await linkInstalmentPayment(id, transactionId);
    onFlash(r.message);
    if (r.ok) setDone((d) => [...d, id]);
  });

  const parts = [
    offers.length && `${offers.length} can be matched now`,
    ambiguous.length && `${ambiguous.length} ambiguous`,
    none.length && `${none.length} with no payment in the statements`,
  ].filter(Boolean);

  return (
    <Callout
      variant="warn"
      defaultOpen={offers.length > 0}
      title={<>
        {open.length} paid {open.length === 1 ? "instalment has" : "instalments have"} no
        payment linked — {parts.join(" · ")}
      </>}
    >
      <div className="flex flex-col gap-3">
        <p className="text-[11.5px] leading-relaxed">
          A linked payment is claimed by the plan instead of counted as spending. Without the
          link the same money appears twice: once here and once in the month it left the
          account.
        </p>

        {offers.map((r) => (
          <div key={r.id} className="rounded-lg bg-surface-2 px-3.5 py-3">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-[12px] font-medium text-foreground">
                {r.kind} due <Dt iso={r.dueOn} />
              </span>
              <span className="text-[11.5px] text-muted-foreground tnum">
                recorded <Money n={r.paidAmount} currency={r.currency} decimals />
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[11.5px] tnum">
                <Money n={Math.abs(r.match!.amount)} currency={r.currency} decimals /> on{" "}
                <Dt iso={r.match!.date} />
              </span>
              {/* WHAT IS IMPERFECT ABOUT THE OFFER, shown rather than smoothed.
                  The reader is being asked to confirm a link that moves money
                  between two totals; the gap is how they check it. */}
              {(r.match!.amountApart > 0 || r.match!.daysApart > 0) && (
                <span className="text-[10.5px] text-muted-foreground">
                  {r.match!.amountApart > 0
                    && <><Money n={r.match!.amountApart} currency={r.currency} decimals /> apart</>}
                  {r.match!.amountApart > 0 && r.match!.daysApart > 0 && ", "}
                  {r.match!.daysApart > 0
                    && `${r.match!.daysApart} ${r.match!.daysApart === 1 ? "day" : "days"} later`}
                </span>
              )}
              <Button
                size="sm" variant="outline" disabled={pending}
                onClick={() => link(r.id, r.match!.id)}
              >
                Link this payment
              </Button>
            </div>
          </div>
        ))}

        {/* AMBIGUOUS IS NOT OFFERED, and says why. Two charges fitting equally
            well is a conflict, and this app surfaces a conflict rather than
            picking from it — the reader links it from the plan below. */}
        {ambiguous.length > 0 && (
          <p className="text-[11.5px] leading-relaxed">
            {ambiguous.length} {ambiguous.length === 1 ? "instalment matches" : "instalments match"}
            {" "}more than one charge equally well, so none is offered — picking between them
            would move money out of a month on a guess. Link those from the plan below.
          </p>
        )}

        {none.length > 0 && (
          <p className="text-[11.5px] leading-relaxed text-muted-foreground">
            {none.length} {none.length === 1 ? "has" : "have"} no candidate in the imported
            statements at all. Either the statement covering it was never imported, or it was
            paid from an account that is not connected — and whichever it is, the same gap
            would be hiding other spending, not just this.
          </p>
        )}
      </div>
    </Callout>
  );
}
