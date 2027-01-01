"use client";

import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { PURPOSE_LABEL } from "@/lib/property/labels";
import type { CostOptions } from "@/lib/property/options";
import type { CostView } from "@/lib/property";
import { saveCost } from "@/app/property/actions";
import { amountOf } from "@/lib/money/parse";

/* ---------------------------------------------------------------------------
   Recording one cost.

   THE KIND IS A DROPDOWN AND NEVER A TEXT FIELD, in every country. That is the
   whole reason cost kinds are core rather than living on the packs: a reader in
   a jurisdiction nobody has researched used to get an empty list and type the
   kind by hand, and then `kind` drifts into "stamp-duty", "stamp duty", "SDLT"
   and "transfer tax" until nothing can group or total across properties.

   NOTHING HERE SUGGESTS AN AMOUNT. The jurisdiction packs used to offer a
   priced expectation per kind; they left with #177, and a guessed transfer duty
   is one keystroke from looking like a figure somebody checked. The reader types
   what their own invoice says.
--------------------------------------------------------------------------- */

export function CostDialog({ propertyId, currency, existing, options, onClose, onSaved }: {
  propertyId: number;
  currency: string;
  existing: CostView | null;
  options: CostOptions;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    kind: existing?.kind ?? "",
    amount: existing ? String(existing.amount) : "",
    dueOn: existing?.dueOn ?? "",
    paidOn: existing?.paidOn ?? "",
    note: existing?.note ?? "",
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const chosen = options.kinds.find((k) => k.key === form.kind);

  async function submit() {
    setError(null);
    setPending(true);
    const r = await saveCost(existing?.id ?? null, {
      propertyId,
      kind: form.kind,
      /* NULL, NOT NaN. Sending NaN worked — the model refuses it and returns the
         right sentence — but this repo's rule is that NaN reaching anywhere is a
         bug, and putting one on the wire as an "empty" sentinel invites somebody
         to trust it later. Null is absent, and absent is what an empty field is. */
      amount: amountOf(form.amount),
      dueOn: form.dueOn.trim() || null,
      paidOn: form.paidOn.trim() || null,
      note: form.note.trim() || null,
    });
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  }

  return (
    <Dialog
      label={existing ? `Edit ${existing.label}` : "Add a cost"}
      title={existing ? existing.label : "Add a cost"}
      description="Only paid costs count toward what the property cost. An invoice you have not settled yet needs a due date instead, and is carried as an expectation."
      error={error}
      busy={pending}
      submitLabel={existing ? "Save" : "Add cost"}
      onCancel={onClose}
      onSubmit={submit}
    >

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Kind"
            className="sm:col-span-2"
            hint={chosen?.note}
          >
            <select
              className={inputClass} value={form.kind} disabled={pending}
              onChange={(e) => set("kind", e.target.value)}
            >
              <option value="">Select a kind…</option>
              {options.kinds.map((k) => (
                <option key={k.key} value={k.key}>{k.label}</option>
              ))}
            </select>
          </Field>

          <Field label={`Amount (${currency})`}>
            <NumberInput value={form.amount} disabled={pending} placeholder="24000"
              onValueChange={(v) => set("amount", v)}
            />
          </Field>

          <Field label="Purpose">
            {/* READ-ONLY, because the kind decides it and no jurisdiction may
                vary it. Registering a lender's charge buys no asset in any legal
                system, and a row claiming otherwise overstates the property. */}
            <p className={`${inputClass} text-muted-foreground`}>
              {chosen ? PURPOSE_LABEL[chosen.purpose] : "—"}
            </p>
          </Field>

          <Field label="Paid on" hint="Set this and it counts toward what the property cost.">
            <DateInput value={form.paidOn} disabled={pending}
              onChange={(e) => set("paidOn", e.target.value)}
            />
          </Field>

          <Field label="Due on" hint="For an invoice you have not settled yet.">
            <DateInput value={form.dueOn} disabled={pending}
              onChange={(e) => set("dueOn", e.target.value)}
            />
          </Field>

          <Field label="Note" className="sm:col-span-2">
            <input
              className={inputClass} value={form.note} disabled={pending}
              onChange={(e) => set("note", e.target.value)}
            />
          </Field>
        </div>

    </Dialog>
  );
}
