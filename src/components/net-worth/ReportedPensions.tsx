"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dt } from "@/components/ui/date-text";
import { Money } from "@/components/ui/money";
import { Callout, Section } from "@/components/ui/section";
import { PensionDialog } from "@/components/net-worth/PensionDialog";
import { removePension } from "@/app/pensions/actions";
import { callAction } from "@/lib/call-action";
import type { Pension } from "@/lib/schema";
import { useRefresh } from "@/lib/use-refresh";

/* ---------------------------------------------------------------------------
   Reported pensions, listed where they are counted (khipu-private#60, #173).

   A Reported pension is a provider's figure and the day they gave it. Net worth
   adds it to Pensions, so it is recorded, changed and removed on the page whose
   total it moves. It used to live on the Retirement reading under Goals; when
   that left core the record stayed, because dropping it would have changed the
   total for a reason that has nothing to do with the reader's money.

   THE DATE BESIDE THE FIGURE, and its absence said aloud. Nothing can refresh a
   Reported pension, so a value with no date would read as today's; rows that
   predate the column say "no date given".

   A FUNDED PENSION IS NOT HERE: it is an account, listed with the accounts, and
   read live. Only the reader's own typed figures are edited in this section.
--------------------------------------------------------------------------- */

export function ReportedPensions({ pensions, currency }: { pensions: Pension[]; currency: string }) {
  const [editing, setEditing] = useState<Pension | "new" | null>(null);
  const [removing, setRemoving] = useState<Pension | null>(null);
  const [pending, setPending] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const refresh = useRefresh();

  const done = (message: string) => { setFlash(message); refresh(); };

  const remove = async () => {
    if (!removing) return;
    setPending(true);
    const r = await callAction(() => removePension(removing.id));
    setPending(false);
    setRemoving(null);
    done(r.kind === "done" && r.value.ok ? r.value.message : "Could not remove that pension.");
  };

  return (
    <Section
      title="Reported pensions"
      description="A provider's own figure, as of the date beside it. Counted under Pensions above."
      actions={
        <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
          <Plus /> Record a pension
        </Button>
      }
    >
      {flash && <Callout variant="info">{flash}</Callout>}
      {pensions.length === 0
        ? <p className="text-base text-muted-foreground">None recorded.</p>
        : <div className="flex flex-col gap-3">
            {pensions.map((p) => (
              <div
                key={p.id} data-record
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-xl bg-surface-2 px-4 py-3.5"
              >
                <div className="flex flex-col gap-0.5">
                  <span className="text-base font-medium">{p.name}</span>
                  <span className="text-sm text-muted-foreground">
                    reported{p.kind ? ` · ${p.kind}` : ""}
                  </span>
                </div>
                <div className="flex items-center gap-3 max-sm:w-full">
                  <span className="flex flex-col text-base tabular-nums max-sm:flex-1 sm:items-end">
                    <strong><Money n={p.currentValue} currency={currency} /></strong>
                    <span className="text-sm text-muted-foreground">
                      {p.valueDate ? <>as of <Dt iso={p.valueDate} /></> : "no date given"}
                    </span>
                  </span>
                  <Button size="icon-sm" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>
                    <Pencil />
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Remove ${p.name}`} onClick={() => setRemoving(p)}>
                    <Trash2 />
                  </Button>
                </div>
              </div>
            ))}
          </div>}
      {removing && (
        <div className="mt-3 flex flex-wrap items-center gap-2.5 border-t border-border pt-3">
          <span className="text-base">Remove {removing.name}?</span>
          <Button size="sm" variant="destructive" onClick={remove} disabled={pending}>
            {pending ? "Removing…" : "Remove"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
        </div>
      )}
      {editing && (
        <PensionDialog
          existing={editing === "new" ? null : editing} currency={currency}
          onClose={() => setEditing(null)} onSaved={done}
        />
      )}
    </Section>
  );
}
