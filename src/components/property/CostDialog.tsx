"use client";

import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { Money } from "@/components/ui/money";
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

   A SUGGESTION PREFILLS AND IS NOT A ROW. The pack's expectation, priced against
   this purchase, fills the amount and the kind for the reader to confirm or
   correct. Pressing it writes nothing. This is the trap the three-way cost
   distinction exists to prevent: a guessed transfer duty is one keystroke from
   looking like a figure somebody checked.

   AND A RANGE STAYS A RANGE. Where the statutory scale is degressive the pack
   gives a band rather than a rate, and pressing it fills in the KIND ONLY — no
   amount. Deriving a midpoint would collapse the band into exactly the single
   figure the pack declined to give, and be confidently wrong by four figures on
   a normal purchase. The band stays on screen as a hint while the reader types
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

  /**
   * Prefills only. Nothing is written until the reader saves, and the amount
   * stays editable — the difference between a Suggested cost and an Incurred one.
   *
   * IT ALWAYS SETS THE AMOUNT, INCLUDING TO EMPTY. Leaving the previous figure
   * in place looked harmless and was not: press Grunderwerbsteuer, which has a
   * regional rate and fills in a five-figure sum, then change your mind and press
   * Maklerprovision, which is a band and fills in nothing — and the form now
   * shows an agent's commission of that same sum. Found by driving it. The field
   * always describes the kind sitting above it.
   */
  const applySuggestion = (kind: string, amount?: number) =>
    setForm((f) => ({ ...f, kind, amount: amount != null ? String(amount) : "" }));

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

        {!existing && options.suggestions.length > 0 && (
          <div className="flex flex-col gap-2">
            <span className="text-[11.5px] font-medium text-muted-foreground">
              What buying here usually involves
            </span>
            <div className="flex flex-wrap gap-1.5">
              {options.suggestions.map((sug) => (
                <button
                  key={sug.kind}
                  type="button"
                  disabled={pending}
                  /* A RANGE PREFILLS THE KIND AND NOT THE AMOUNT. Deriving a
                     midpoint would collapse the band into exactly the single
                     figure the pack declined to give — the statutory scale is
                     degressive, which is why it is a band at all. The reader
                     types what their own invoice says. */
                  onClick={() => applySuggestion(sug.kind, sug.amount)}
                  className="rounded-lg border border-border px-2 py-1 text-left text-[11.5px] hover:border-[var(--brand)] disabled:opacity-55"
                >
                  <span className="font-medium">{sug.localName ?? sug.label}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    {sug.amount != null
                      ? <Money n={sug.amount} currency={currency} />
                      : sug.typicalPctRange
                        ? `${sug.typicalPctRange[0]}–${sug.typicalPctRange[1]}%`
                        : sug.ratePct != null ? `${sug.ratePct}%` : ""}
                  </span>
                </button>
              ))}
            </div>
            <span className="text-[11px] leading-snug text-muted-foreground">
              These prefill the form. Nothing is saved until you do, and the figure to keep is the
              one on your own completion statement.
            </span>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Kind"
            className="sm:col-span-2"
            hint={[chosen?.note, bandFor(options, form.kind)].filter(Boolean).join(" ")}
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

/** The pack's band for a kind, as a sentence, or nothing. */
function bandFor(options: CostOptions, kind: string): string | undefined {
  const sug = options.suggestions.find((x) => x.kind === kind);
  if (!sug?.typicalPctRange) return undefined;
  const [lo, hi] = sug.typicalPctRange;
  return `Usually ${lo}–${hi}% here — a band, not a rate, because the scale is degressive.`;
}
