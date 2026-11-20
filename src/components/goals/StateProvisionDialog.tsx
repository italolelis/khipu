"use client";

import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { AmountEcho } from "@/components/ui/amount-echo";
import { amountOf } from "@/lib/money/parse";
import { callAction } from "@/lib/call-action";
import { createStateProvision, updateStateProvision } from "@/app/goals/actions";
import type { StateIncomeItem } from "@/lib/goals";
import type { CurrencyOption } from "@/lib/money/currency";
import { CurrencyPicker } from "@/components/currency-picker";

/* ---------------------------------------------------------------------------
   An amount, how often, and the day it starts (khipu-private#63). THERE IS NO "VALUE" FIELD,
   and the description says why before anyone looks for one: state provision has
   no pot behind it, so there is nothing to be worth. The figure the reader does
   know — what the statement says will be paid — is the only one asked for.

   CURRENCY DEFAULTS TO THE REPORTING CURRENCY and can be changed, because a
   state scheme can pay in another one; the reading then names it and keeps it
   out of the yearly total rather than converting a payment decades away.
--------------------------------------------------------------------------- */

export function StateProvisionDialog({ existing, currency, currencies, onClose, onSaved }: {
  /** The entitlement being edited, or null when recording one. */
  existing: StateIncomeItem | null;
  /** The reporting currency, offered as the default. */
  currency: string;
  /** What the currency picker offers. From `getCurrencyOptions`. */
  currencies: readonly CurrencyOption[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(existing?.name ?? "");
  const [amount, setAmount] = useState(existing ? String(existing.amount) : "");
  const [period, setPeriod] = useState<"month" | "year">(existing?.period ?? "month");
  const [startsOn, setStartsOn] = useState(existing?.startsOn ?? "");
  const [paidIn, setPaidIn] = useState(existing?.currency ?? currency);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = amountOf(amount);

  const submit = async () => {
    setPending(true); setError(null);
    const draft = { name, amount: parsed ?? 0, period, startsOn, currency: paidIn };
    const r = await callAction(() =>
      existing ? updateStateProvision(existing.id, draft) : createStateProvision(draft));
    setPending(false);

    if (r.kind !== "done") return setError(r.message);
    if (!r.value.ok) return setError(r.value.message);
    onSaved(r.value.message);
    onClose();
  };

  return (
    <Dialog
      label={existing ? `Edit ${existing.name}` : "Record state provision"}
      title={existing ? `Edit ${existing.name}` : "Record state provision"}
      description={"Income the state will pay you, and from when. It has no pot behind it, "
        + "so there is no value to enter — it is never counted in your net worth."}
      error={error}
      busy={pending}
      submitLabel={existing ? "Save" : "Record income"}
      submitDisabled={!name.trim() || parsed === null || parsed <= 0 || !startsOn || paidIn.trim().length !== 3}
      onCancel={onClose}
      onSubmit={submit}
    >
      <Field label="Name">
        <input
          className={inputClass} value={name} autoFocus
          onChange={(e) => setName(e.target.value)}
          placeholder="Statutory pension"
        />
      </Field>

      <Field label={`Income (${paidIn.toUpperCase()})`}>
        <NumberInput value={amount} onValueChange={setAmount} placeholder="1,850" />
        <AmountEcho text={amount} currency={paidIn} />
      </Field>

      <Field label="Paid">
        <select
          className={inputClass} value={period}
          onChange={(e) => setPeriod(e.target.value === "year" ? "year" : "month")}
        >
          <option value="month">per month</option>
          <option value="year">per year</option>
        </select>
      </Field>

      <Field label="Starts on" hint="The first day it is paid, from your statement.">
        <DateInput value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
      </Field>

      <Field label="Currency" optional hint="Another currency is shown, not totalled.">
        <CurrencyPicker
          className={inputClass} value={paidIn} currencies={currencies} onChange={setPaidIn}
        />
      </Field>
    </Dialog>
  );
}
