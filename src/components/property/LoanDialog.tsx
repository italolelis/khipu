"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { DAY_COUNT_CHOICES, METHOD_CHOICES } from "@/lib/property/labels";
import type { LoanView } from "@/lib/property";
import { saveLoan } from "@/app/property/loan-actions";
import { amountOf } from "@/lib/money/parse";
import type { CurrencyOption } from "@/lib/money/currency";
import { CurrencyPicker } from "@/components/currency-picker";

/* ---------------------------------------------------------------------------
   Recording a loan.

   THE FIELDS THAT MATTER ARE NOT THE OBVIOUS ONES. A rate and a principal are
   easy; the two that decide whether the purchase survives are the REPAYMENT
   METHOD and the FIXED-RATE EXPIRY, and neither is the end of the term.

   Method is a choice of three because that is genuinely all there is — an
   annuity and a Tabela Price are the same formula, SAC is constant-principal,
   endfälliges is bullet. The labels say both names where a reader might know
   either.

   NO BALANCE FIELD. What is owed is derived from these terms plus the
   disbursements and overpayments recorded against the loan, every time it is
   asked for. The table this replaced stored it, and a stored balance is wrong by
   next month.
--------------------------------------------------------------------------- */

export function LoanDialog({ propertyId, currency, currencies, existing, onClose, onSaved }: {
  propertyId: number;
  currency: string;
  /** What the currency picker offers. From `getCurrencyOptions`. */
  currencies: readonly CurrencyOption[];
  existing: LoanView | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    name: existing?.name ?? "",
    lender: existing?.lender ?? "",
    principal: existing ? String(existing.facility) : "",
    currency: existing?.currency ?? currency,
    annualRate: existing ? String(existing.annualRate) : "",
    method: existing?.method ?? "annuity",
    dayCount: existing?.dayCount ?? "" as const,
    /* SEEDED FROM THE EXISTING LOAN, all of them. These were empty strings even
       when editing, which sent nulls that `updateLoan` wrote — so changing a rate
       erased the term and the start date, the schedule disappeared and the
       balance jumped back to the full facility. */
    termMonths: existing?.termMonths != null ? String(existing.termMonths) : "",
    firstPaymentOn: existing?.firstPaymentOn ?? "",
    fixedUntil: existing?.fixedUntil ?? "",
    interestOnlyMonths: existing?.interestOnlyMonths ? String(existing.interestOnlyMonths) : "",
    monthlyFees: existing?.monthlyFees != null ? String(existing.monthlyFees) : "",
    commitmentRate: existing?.commitmentRate != null ? String(existing.commitmentRate) : "",
    note: existing?.note ?? "",
  });
  const [more, setMore] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const num = amountOf;

  async function submit() {
    setError(null);
    setPending(true);
    const r = await saveLoan(existing?.id ?? null, {
      propertyId,
      name: form.name,
      lender: form.lender.trim() || null,
      principal: amountOf(form.principal) ?? Number.NaN,
      currency: form.currency.trim() || currency,
      annualRate: amountOf(form.annualRate) ?? Number.NaN,
      method: form.method,
      dayCount: form.dayCount || null,
      termMonths: num(form.termMonths),
      firstPaymentOn: form.firstPaymentOn.trim() || null,
      fixedUntil: form.fixedUntil.trim() || null,
      interestOnlyMonths: num(form.interestOnlyMonths) ?? 0,
      monthlyFees: num(form.monthlyFees),
      commitmentRate: num(form.commitmentRate),
      note: form.note.trim() || null,
    });
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  }

  return (
    <Dialog
      label={existing ? `Edit ${existing.name}` : "Add a loan"}
      title={existing ? existing.name : "Add a loan"}
      description={"What is owed is worked out from these terms every time it is shown, so there is no balance to enter and none to keep up to date."}
      error={error}
      busy={pending}
      submitLabel={existing ? "Save" : "Add loan"}
      onCancel={onClose}
      onSubmit={submit}
    >

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" className="sm:col-span-2">
            <input
              className={inputClass} value={form.name} disabled={pending}
              placeholder="Annuitätendarlehen"
              onChange={(e) => set("name", e.target.value)}
            />
          </Field>

          <Field label="Lender">
            <input
              className={inputClass} value={form.lender} disabled={pending}
              onChange={(e) => set("lender", e.target.value)}
            />
          </Field>

          <Field label={`Facility (${form.currency || currency})`} hint="What was agreed, not what has been drawn.">
            <NumberInput value={form.principal} disabled={pending} placeholder="300000"
              onValueChange={(v) => set("principal", v)}
            />
          </Field>

          <Field label="Rate (% a year)" hint="Nominal. Zero is allowed — a family loan is a real thing.">
            <NumberInput value={form.annualRate} disabled={pending} placeholder="3.85"
              onValueChange={(v) => set("annualRate", v)}
            />
          </Field>

          <Field label="Repayment method">
            <select
              className={inputClass} value={form.method} disabled={pending}
              onChange={(e) => set("method", e.target.value as typeof form.method)}
            >
              {METHOD_CHOICES.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </select>
          </Field>

          <Field
        optional label="Term (months)" hint="Leave empty and no schedule is guessed.">
            <NumberInput
            integer value={form.termMonths} disabled={pending} placeholder="360"
              onValueChange={(v) => set("termMonths", v)}
            />
          </Field>

          <Field label="First payment" hint="Needed before a schedule can be built. A payout more than a month earlier is charged one month of interest.">
            <DateInput value={form.firstPaymentOn} disabled={pending}
              onChange={(e) => set("firstPaymentOn", e.target.value)}
            />
          </Field>

          <Field
            label="Fixed until"
            className="sm:col-span-2"
            hint="The most consequential date on a loan — what has to be refinanced, and when. Not the end of the term."
          >
            <DateInput value={form.fixedUntil} disabled={pending}
              onChange={(e) => set("fixedUntil", e.target.value)}
            />
          </Field>
        </div>

        <button
          type="button"
          aria-expanded={more}
          onClick={() => setMore((v) => !v)}
          className="flex items-center gap-1.5 self-start text-[12.5px] font-medium text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={`size-3.5 transition-transform ${more ? "rotate-180" : ""}`} />
          {more ? "Fewer details" : "More details"}
        </button>

        {more && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Currency" hint="Defaults to the property's.">
              <CurrencyPicker
                className={inputClass} value={form.currency} disabled={pending}
                currencies={currencies} onChange={(c) => set("currency", c)}
              />
            </Field>

            <Field label="Interest-only months" hint="A repayment-free head period, where the programme allows one.">
              <NumberInput
            integer value={form.interestOnlyMonths}
                disabled={pending}
                onValueChange={(v) => set("interestOnlyMonths", v)}
              />
            </Field>

            <Field
              label="Day count" className="sm:col-span-2"
              hint="How the contract counts interest days (Zinsberechnungsmethode). Left undeclared, 30/360 is assumed."
            >
              <select
                className={inputClass} value={form.dayCount} disabled={pending}
                onChange={(e) => set("dayCount", e.target.value as typeof form.dayCount)}
              >
                <option value="">Not declared</option>
                {DAY_COUNT_CHOICES.map((d) => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
              </select>
            </Field>

            <Field label="Monthly fees" hint="Insurance or administration charged inside the instalment.">
              <NumberInput value={form.monthlyFees}
                disabled={pending}
                onValueChange={(v) => set("monthlyFees", v)}
              />
            </Field>

            <Field
              label="Commitment rate (% a year)"
              hint="Charged on money agreed but not yet drawn. Real, and almost never modelled."
            >
              <NumberInput value={form.commitmentRate}
                disabled={pending}
                onValueChange={(v) => set("commitmentRate", v)}
              />
            </Field>

            <Field label="Note" className="sm:col-span-2">
              <input
                className={inputClass} value={form.note} disabled={pending}
                onChange={(e) => set("note", e.target.value)}
              />
            </Field>
          </div>
        )}

    </Dialog>
  );
}
