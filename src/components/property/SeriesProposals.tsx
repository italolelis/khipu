"use client";
import { useState } from "react";
import { Check, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { INSTALMENT_KIND_LABEL } from "@/lib/property/labels";
import type { InstalmentKind } from "@/lib/property";
import type { InstalmentProposal } from "@/lib/property/series";
import { acceptSeries, dismissProposal } from "@/app/property/actions";
import { Dt } from "@/components/ui/date-text";

/* ---------------------------------------------------------------------------
   Runs of payments that look like instalments owed to the seller.

   A SECTION, NOT AN ASSIST, for the same reason the cost proposals are: no model
   is involved. This is a rhythm found in the reader's own payment history.

   WHAT IS RECORDED IS HISTORY. Accepting writes one PAID instalment per detected
   charge, pointing at the transaction it came from — so the payments leave
   ordinary spending and appear on the property where they belong. It does not
   project the remaining instalments, and the button says so, because the
   detector knows how many have been paid and nothing at all about how many are
   left. Inventing a tail would put obligations on the screen that no contract
   says exist.

   THE MEASURED RATE IS SHOWN AND CALLED MEASURED. It is arithmetic over the
   reader's own charges, not a term read off a contract, and the difference
   matters: it is evidence to check the contract against, never a substitute for
   having read it.
--------------------------------------------------------------------------- */

const KINDS: InstalmentKind[] = ["instalment", "deposit", "top-up", "handover"];

export function SeriesProposals({
  propertyId, proposals, onDone,
}: {
  propertyId: number;
  proposals: InstalmentProposal[];
  onDone: (message: string) => void;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [kinds, setKinds] = useState<Record<string, InstalmentKind>>({});

  if (!proposals.length) return null;

  const run = async (key: string, fn: () => Promise<{ ok: boolean; message: string }>) => {
    setPending(key);
    const r = await fn();
    setPending(null);
    onDone(r.message);
  };

  return (
    <Section
      title="Runs of payments that look like an instalment plan"
      description={
        "Found by rhythm in your own history, not by a model. Recording one files the payments "
        + "already made against this property and takes them out of ordinary spending. It does "
        + "not add the instalments still to come — nothing here knows how many those are."
      }
      badges={<Badge variant="outline">{proposals.length}</Badge>}
    >
      {proposals.map((p) => {
        const kind = kinds[p.key] ?? "instalment";
        return (
          <div
            key={p.key}
            className="flex flex-wrap items-start gap-x-3 gap-y-2 border-b border-border pb-3 last:border-0 last:pb-0"
          >
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium">{p.name}</p>
              <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                {p.charges.length} payments, <Dt iso={p.first} /> to <Dt iso={p.last} /> · latest{" "}
                <Money n={p.latestAmount} currency={p.currency} /> · next about <Dt iso={p.nextDue} />
              </p>

              <p className="mt-1 text-[11.5px] text-muted-foreground">
                {p.indexed
                  ? `Rising about ${p.impliedRatePct}% ${p.every} — measured from these payments, so check it against the contract.`
                  : "The amount has not moved, so this is a fixed plan rather than an indexed one."}
              </p>

              {p.excluded.length > 0 && (
                <p className="mt-1 text-[11.5px] text-[var(--warn)]">
                  {p.excluded.length === 1 ? "One payment is" : `${p.excluded.length} payments are`}{" "}
                  far off this level and left out —{" "}
                  {p.excluded.map((c, i) => (
                    <span key={`${c.date}-${i}`}>{i > 0 && ", "}<Money n={c.amount} currency={p.currency} /> on {c.date}</span>
                  ))}.
                  A handover or a top-up is its own instalment; add it separately.
                </p>
              )}

              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {KINDS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKinds((prev) => ({ ...prev, [p.key]: k }))}
                    aria-pressed={kind === k}
                    className={`cursor-pointer rounded-md border px-2 py-1 text-[11.5px] ${
                      kind === k
                        ? "border-[var(--brand)] text-foreground"
                        : "border-border text-muted-foreground"
                    }`}
                  >
                    {INSTALMENT_KIND_LABEL[k]}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex shrink-0 gap-1.5">
              <Button
                size="sm" variant="outline" disabled={pending !== null}
                onClick={() => run(p.key, () => acceptSeries(propertyId, p.key, kind))}
              >
                <Check className="size-3.5" />
                Record {p.charges.length}
              </Button>
              <Button
                size="sm" variant="ghost" disabled={pending !== null}
                aria-label={`Dismiss ${p.name}`}
                onClick={() => run(p.key, () => dismissProposal(propertyId, p.key))}
              >
                <X className="size-3.5" />
              </Button>
            </div>
          </div>
        );
      })}
    </Section>
  );
}
