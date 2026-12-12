"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { Callout } from "@/components/ui/section";
import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import { saveTranche, removeTranche } from "@/app/equity/actions";
import { formatDate, unitCount } from "@/lib/format";
import { useRefresh } from "@/lib/use-refresh";
import type { Grant } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   The schedule somebody types, for a plan three numbers cannot describe.

   THE COMMON SHAPE DERIVES AND THIS IS FOR THE REST. "Four years, one-year
   cliff, monthly thereafter" is a start date and three integers, and deriving it
   means a reader corrects one number rather than editing forty-eight rows. What
   does not derive is real and not rare enough to refuse: a back-loaded schedule,
   two cliffs, a negotiated acceleration, a plan that vests on the anniversary of
   something other than the start.

   SO IT IS EITHER-OR RATHER THAN BOTH, and the server refuses the collision from
   both directions. Two schedules on one grant is two answers to "what have I
   vested", and the failure is the silent kind: the reading picks one and nothing
   on the screen says the other exists. This dialog only opens on a grant whose
   terms are already clear, and says so where they are not.

   NO TOTAL IS ENFORCED AGAINST THE GRANT. Typing tranches that add to less than
   the award is allowed and reported — a half-entered schedule is a normal state
   halfway through typing one, and refusing to save it would mean the reader
   cannot stop. What is not allowed is the app quietly scaling them to fit.
--------------------------------------------------------------------------- */

export function TrancheDialog({ grant, onClose, onSaved }: {
  grant: Grant;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [vestsOn, setVestsOn] = useState("");
  const [units, setUnits] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useRefresh();
  const dateFormat = useDateFormat();

  const scheduled = grant.stated.reduce((n, t) => n + t.units, 0);
  const short = grant.units - scheduled;

  async function run(action: () => Promise<{ ok: boolean; message: string }>) {
    setError(null);
    setPending(true);
    const r = await action();
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    refresh();
  }

  return (
    <Dialog
      label={`Tranches for the grant from ${grant.employer}`}
      title="Type the schedule by hand"
      description={`${grant.employer} · ${unitCount(grant.units)} units. Each row is a date and the units that vest on it.`}
      error={error}
      busy={pending}
      submitLabel="Done"
      onCancel={onClose}
      onSubmit={() => { onSaved("Schedule saved."); onClose(); }}
    >
      {grant.vesting && (
        /* THE DIALOG SHOULD NOT BE REACHABLE HERE, and says so rather than
           failing on save. The server refuses the write either way; a form that
           lets a reader type six rows before telling them is a form that wasted
           their time. */
        <Callout variant="warn">
          This grant derives its schedule from vesting terms. Clear them on the grant
          first — a grant has terms or typed tranches, never both.
        </Callout>
      )}

      {grant.stated.length > 0 && (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {grant.stated.map((t, i) => (
            <li key={`${t.vestsOn}-${i}`} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
              <Dt iso={t.vestsOn} />
              <span className="ml-auto tnum">{unitCount(t.units)} units</span>
              <button
                type="button"
                aria-label={`Remove the tranche vesting on ${formatDate(t.vestsOn, dateFormat)}`}
                disabled={pending}
                onClick={() => void run(() => removeTranche(grant.id, t.vestsOn))}
                className="text-muted-foreground hover:text-destructive disabled:opacity-55"
              >
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* WHAT THE SCHEDULE DOES NOT ACCOUNT FOR, stated rather than reconciled.
          Scaling the rows to fit would invent a schedule nobody wrote; saying
          nothing would let the Grants and Vesting readings print different
          totals for one award. */}
      {grant.stated.length > 0 && Math.abs(short) > 1e-9 && (
        <Callout variant="warn">
          {short > 0
            ? `${unitCount(short)} of the ${unitCount(grant.units)} units have no tranche yet.`
            : `The tranches add up to ${unitCount(scheduled)}, which is more than the ${unitCount(grant.units)} units granted.`}
        </Callout>
      )}

      <div className="grid gap-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Field label="Vests on">
          <DateInput
            value={vestsOn}
            onChange={(e) => setVestsOn(e.target.value)}
          />
        </Field>
        <Field label="Units">
          <NumberInput
            value={units}
            onValueChange={(v) => setUnits(v)}
          />
        </Field>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={pending || !vestsOn || !units.trim() || !!grant.vesting}
          onClick={async () => {
            await run(() => saveTranche(grant.id, vestsOn, units));
            setVestsOn("");
            setUnits("");
          }}
        >
          <Plus className="size-3.5" />
          Add
        </Button>
      </div>
    </Dialog>
  );
}
