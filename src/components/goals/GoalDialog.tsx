"use client";

import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { AmountEcho } from "@/components/ui/amount-echo";
import { amountOf } from "@/lib/money/parse";
import { callAction } from "@/lib/call-action";
import { createGoal, updateGoal } from "@/app/goals/actions";
import type { GoalReading } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   Three fields, and the third is the one that makes the feature work.

   NAME, TARGET, ACCOUNTS. The date is optional because an open-ended pot is a
   real thing somebody saves into, and refusing it would mean inventing a
   deadline to record a goal that has none.

   THE ACCOUNT PICKER IS NOT AN OPTIONAL EXTRA, and the copy says why: without
   it the goal has no progress at all, rather than a progress of zero. Every
   other form in this app can be half-filled and still produce something true;
   this one produces a goal that has to explain itself on every render. Better
   to say that here than to let the reader discover it.

   AN ACCOUNT ALREADY FUNDING ANOTHER GOAL IS NOT IN THE LIST. The server
   refuses it too — the schema guarantees it — but a picker that offers a choice
   the save will reject is a picker that wastes the reader's time and returns an
   error they cannot act on.
--------------------------------------------------------------------------- */

export type FundableAccount = {
  id: string;
  name: string;
  currency: string;
  /** The Goal this account already funds, or null. */
  takenBy: string | null;
};

export function GoalDialog({ existing, fundable, currency, onClose, onSaved }: {
  /** The Goal being edited, or null when adding. */
  existing: GoalReading | null;
  /** Every account that could fund a Goal, each saying which Goal has it. */
  fundable: FundableAccount[];
  /** The reporting currency, which is what a target is always in. */
  currency: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(existing?.name ?? "");
  const [target, setTarget] = useState(existing ? String(existing.target) : "");
  const [targetDate, setTargetDate] = useState(existing?.targetDate ?? "");
  const [chosen, setChosen] = useState<string[]>(existing?.fundedBy.map((a) => a.id) ?? []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string) =>
    setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  const amount = amountOf(target);

  /* AN ACCOUNT SPOKEN FOR BY ANOTHER GOAL IS SHOWN AND DISABLED, not hidden.
     Silently omitting it leaves the reader hunting for an account they can see
     in Settings; naming the Goal that has it answers the question they are
     about to ask. The Goal being edited keeps its own. */
  const available = fundable.filter((a) => a.takenBy === null || chosen.includes(a.id));

  const submit = async () => {
    setPending(true); setError(null);
    const draft = { name, target: amount ?? 0, targetDate, fundedBy: chosen };
    const r = await callAction(() =>
      existing ? updateGoal(existing.id, draft) : createGoal(draft));
    setPending(false);

    if (r.kind !== "done") return setError(r.message);
    if (!r.value.ok) return setError(r.value.message);
    onSaved(r.value.message);
    onClose();
  };

  return (
    <Dialog
      label={existing ? `Edit ${existing.name}` : "Add a goal"}
      title={existing ? `Edit ${existing.name}` : "Add a goal"}
      description={`A target in ${currency}, and the accounts it is saved in. `
        + "Progress reads itself from those accounts."}
      error={error}
      busy={pending}
      submitLabel={existing ? "Save" : "Add goal"}
      submitDisabled={!name.trim() || amount === null || amount <= 0}
      onCancel={onClose}
      onSubmit={submit}
    >
      <Field label="Name">
        <input
          className={inputClass} value={name} autoFocus
          onChange={(e) => setName(e.target.value)}
          placeholder="New roof"
        />
      </Field>

      <Field label={`Target (${currency})`}>
        <NumberInput value={target} onValueChange={setTarget} placeholder="10,000" />
        <AmountEcho text={target} currency={currency} />
      </Field>

      <Field label="Target date" optional hint="Leave empty for an open-ended goal.">
        <DateInput value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
      </Field>

      <Field
        label="Saved in"
        optional
        hint={chosen.length
          ? "Progress is the balance of these accounts, read every time the page loads."
          : "Without an account this goal cannot show progress at all — it will say so "
            + "rather than showing nothing saved."}
      >
        {available.length === 0
          ? (
            <p className="text-[12.5px] leading-relaxed text-muted-foreground">
              No account is available. A goal can be funded from a current, savings, cash or
              brokerage account that is not already funding another goal.
            </p>
          )
          : (
            <div className="flex flex-col gap-1.5">
              {available.map((a) => (
                <label
                  key={a.id}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg border
                    border-border px-3 py-2 text-[12.5px] hover:bg-surface-2"
                >
                  <input
                    type="checkbox" checked={chosen.includes(a.id)}
                    onChange={() => toggle(a.id)}
                  />
                  <span className="flex-1">{a.name}</span>
                  <span className="text-[11.5px] text-muted-foreground">{a.currency}</span>
                </label>
              ))}
            </div>
          )}
      </Field>
    </Dialog>
  );
}
