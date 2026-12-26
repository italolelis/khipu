"use client";
import { useState } from "react";
import { Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { Money, WithAmounts } from "@/components/ui/money";
import type { DismissedProposal } from "@/lib/property";
import { restoreProposal } from "@/app/property/actions";

/* ---------------------------------------------------------------------------
   The proposals the reader dismissed, offered back.

   IT WAS ALSO THE LIST OF CHARGES THE PACK RECOGNISED: substring matching against
   the statutory cost names a jurisdiction pack carried (Grunderwerbsteuer, ITBI),
   accepted or dismissed one at a time. The packs left core (#177, ADR-0044), so no
   charge is proposed that way any more. What the reader already dismissed, a
   charge or a run of instalments, is still listed here, because a decision the
   reader cannot find is a decision they cannot change. Nothing here calls a model
   (the page's AI `Assist` went when Khipu stopped calling one, #180).

   NOTHING IS WRITTEN UNTIL A BUTTON IS PRESSED, including by looking at this page.
--------------------------------------------------------------------------- */

export function CostProposals({
  propertyId, currency, dismissed, onDone,
}: {
  propertyId: number;
  currency: string;
  dismissed: DismissedProposal[];
  onDone: (message: string) => void;
}) {
  /* Not `useTransition`: `onDone` refreshes the page, and `router.refresh()`
     inside a transition keeps it pending after the work is done. */
  const [pending, setPending] = useState<string | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);

  if (!dismissed.length) return null;

  const run = async (key: string, fn: () => Promise<{ ok: boolean; message: string }>) => {
    setPending(key);
    const r = await fn();
    setPending(null);
    onDone(r.message);
  };

  return (
    <Section
      title="Proposals you dismissed"
      description="Payments you said are not costs of this property. Bring one back to see it proposed again."
      actions={(
        <Button variant="ghost" size="sm" onClick={() => setShowDismissed((v) => !v)}>
          {showDismissed ? "Hide" : `Dismissed (${dismissed.length})`}
        </Button>
      )}
    >
      {showDismissed && (
        <div className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2.5">
          <p className="text-[11.5px] text-muted-foreground">
            You said these are not costs of this property. They stay out of the list until you say
            otherwise.
          </p>
          {dismissed.map((d) => (
            <div key={d.key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 flex-1 truncate text-[12px]"><WithAmounts text={d.description} verbatim /></span>
              <span className="text-[11.5px] tnum text-muted-foreground">
                {/* A series has no single date — it is a run of them. Printing an
                    empty string where a date goes reads as missing data. */}
                {d.date ?? `a run of payments`} · <Money n={d.amount} currency={currency} />
              </span>
              <Button
                size="sm" variant="ghost" disabled={pending !== null}
                onClick={() => run(d.key, () => restoreProposal(propertyId, d.key))}
              >
                <Undo2 className="size-3.5" />
                Bring back
              </Button>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}
