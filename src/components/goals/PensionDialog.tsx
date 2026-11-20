"use client";

import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { AmountEcho } from "@/components/ui/amount-echo";
import { amountOf } from "@/lib/money/parse";
import { callAction } from "@/lib/call-action";
import { createPension, updatePension } from "@/app/goals/actions";
import type { ProvisionItem } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   Four fields, and the date is the one that makes this a Reported pension.

   THE DATE IS NOT OPTIONAL HERE, and the form says why before the reader has to
   find out from a refusal: the provider's figure cannot be refreshed, so a value
   with no date reads as today's and a statement from three years ago is worse
   than no figure.

   NO CURRENCY FIELD. The figure is in the reporting currency, as a Goal's target
   is; a plan held in another currency is recorded at the provider's statement
   in the reporting currency, and the label says so.
--------------------------------------------------------------------------- */

export function PensionDialog({ existing, currency, onClose, onSaved }: {
  /** The Reported pension being edited, or null when recording one. */
  existing: ProvisionItem | null;
  currency: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(existing?.name ?? "");
  const [kind, setKind] = useState(existing?.provider ?? "");
  const [value, setValue] = useState(existing?.value != null ? String(existing.value) : "");
  const [valueDate, setValueDate] = useState(existing?.valueDate ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amount = amountOf(value);

  const submit = async () => {
    setPending(true); setError(null);
    const draft = { name, kind, currentValue: amount ?? 0, valueDate };
    const r = await callAction(() =>
      existing ? updatePension(existing.id, draft) : createPension(draft));
    setPending(false);

    if (r.kind !== "done") return setError(r.message);
    if (!r.value.ok) return setError(r.value.message);
    onSaved(r.value.message);
    onClose();
  };

  return (
    <Dialog
      label={existing ? `Edit ${existing.name}` : "Record a pension"}
      title={existing ? `Edit ${existing.name}` : "Record a pension"}
      description={"The value your provider last stated, and the day they stated it for. "
        + "Nothing refreshes it — it stays as typed until you record a newer statement."}
      error={error}
      busy={pending}
      submitLabel={existing ? "Save" : "Record pension"}
      submitDisabled={!name.trim() || amount === null || amount < 0 || !valueDate}
      onCancel={onClose}
      onSubmit={submit}
    >
      <Field label="Name">
        <input
          className={inputClass} value={name} autoFocus
          onChange={(e) => setName(e.target.value)}
          placeholder="Employer scheme"
        />
      </Field>

      <Field label="Kind" optional hint="Private, state, an insurer — in your own words.">
        <input className={inputClass} value={kind} onChange={(e) => setKind(e.target.value)} />
      </Field>

      <Field label={`Value (${currency})`}>
        <NumberInput value={value} onValueChange={setValue} placeholder="18,000" />
        <AmountEcho text={value} currency={currency} />
      </Field>

      <Field label="Value as of" hint="The date on the provider's statement.">
        <DateInput value={valueDate} onChange={(e) => setValueDate(e.target.value)} />
      </Field>
    </Dialog>
  );
}
