"use client";

import { useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Field, inputClass } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { DateInput } from "@/components/ui/date-input";
import { AmountEcho } from "@/components/ui/amount-echo";
import { Callout } from "@/components/ui/section";
import { CurrencyPicker } from "@/components/currency-picker";
import { amountOf } from "@/lib/money/parse";
import { savePrice } from "@/app/equity/actions";
import { PRICE_SOURCES, type PriceSource } from "@/lib/equity";
import type { EmployerRow } from "@/lib/equity-records";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   The reader's own guess at what one share is worth.

   TWO FORMS, BECAUSE NOBODY IS TOLD A PRICE PER SHARE. They are told "we raised
   at €400m", and making them divide by a share count is asking them to do the
   arithmetic this app exists to do. Either form produces the same figure and both
   are stored as entered, so the form shows back what they typed rather than a
   quotient they never saw.

   THE DATE IS REQUIRED AND IS NOT "TODAY". It is when the price was TRUE, not
   when it was typed — a round from June priced in January is a June figure, and
   the whole defence against a reader mistaking a Scenario for money is that its
   age is printed beside it. Nothing refreshes this and nothing can.

   THE SOURCE IS ASKED FOR BECAUSE THE THREE ARE NOT EQUALLY GOOD. A round price,
   a bid somebody actually made, and a guess are three different degrees of
   confidence, ranked the way Property already ranks `valueBasis`, and the screen
   says which one it is beside every figure derived from it.

   NO PROVIDER, NO REFRESH, NO SUGGESTION. There is no feed for a private company
   and none will be added pretending to be one — the app never offers a price
   here, it only records the reader's.
--------------------------------------------------------------------------- */

type Form = "price" | "valuation";

export function PriceDialog({ employer, prefill, currencies, onClose, onSaved }: {
  employer: EmployerRow;
  /**
   * A valuation an article stated, offered for the reader to accept or ignore.
   *
   * THE SUGGESTED-TERM ARRANGEMENT khipu-private#52 BUILT, applied to the one figure a
   * financing article actually contains. The form opens filled in and SAVES
   * NOTHING until it is submitted — which is what "persists only on
   * confirmation" means, and why this is a prefill rather than a write.
   *
   * IT CANNOT FILL IN THE SHARE COUNT, and that gap is the whole design. An
   * article states what a company was valued at; it does not state how many
   * shares that was divided into, and the count is the denominator the payout
   * rests on. The reader supplies it, exactly as they do when typing a valuation
   * in by hand — see the note at the top of `equity-news.ts`.
   */
  prefill?: { valuation: number; currency: string; on: string; source: string } | null;
  /** What the currency picker offers. From `getCurrencyOptions`. */
  currencies: readonly CurrencyOption[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const existing = employer.price;
  const [form, setForm] = useState<Form>(
    prefill || existing.valuation != null ? "valuation" : "price");
  const [sharePrice, setSharePrice] = useState(
    existing.sharePrice != null ? String(existing.sharePrice) : "");
  const [valuation, setValuation] = useState(
    prefill ? String(prefill.valuation)
      : existing.valuation != null ? String(existing.valuation) : "");
  /* THE ONE FIELD A PREFILL LEAVES EMPTY, deliberately, even when a count is
     already on file: a new valuation against an old share count is two dates
     mixed into one price, and the reader should look at the number rather than
     inherit it. */
  const [shares, setShares] = useState(
    prefill ? "" : existing.fullyDilutedShares != null ? String(existing.fullyDilutedShares) : "");
  const [currency, setCurrency] = useState(prefill?.currency ?? existing.currency ?? "EUR");
  const [on, setOn] = useState(prefill?.on ?? existing.on ?? "");
  const [source, setSource] = useState<PriceSource>(existing.source ?? "round");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = PRICE_SOURCES.find((s) => s.key === source)!;

  async function submit(clear = false) {
    setError(null);
    setPending(true);
    const r = await savePrice(employer.id, clear ? null : {
      /* ONLY THE FORM THE READER IS ON IS SENT. Sending both would let a stale
         valuation sit behind a price and reappear the next time somebody
         switched — two answers to what a share is worth, on one employer. */
      sharePrice: form === "price" ? amountOf(sharePrice) ?? Number.NaN : null,
      valuation: form === "valuation" ? amountOf(valuation) ?? Number.NaN : null,
      fullyDilutedShares: form === "valuation" ? amountOf(shares) ?? Number.NaN : null,
      currency,
      on,
      source,
    });
    setPending(false);
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  }

  return (
    <Dialog
      label={`Share price for ${employer.name}`}
      title={`What is one ${employer.name} share worth?`}
      description="Your figure, not the app's. Nothing prices a private company, so nothing here refreshes — the date you give is printed beside every figure it produces."
      error={error}
      busy={pending}
      submitLabel="Save price"
      onCancel={onClose}
      onSubmit={() => void submit()}
    >
      <div className="flex gap-1.5 self-start rounded-lg bg-surface-2 p-1">
        {([["price", "Price per share"], ["valuation", "Valuation and shares"]] as const)
          .map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setForm(key)}
              aria-pressed={form === key}
              className={`rounded-md px-2.5 py-1 text-[12px] ${
                form === key ? "bg-background font-medium" : "text-muted-foreground"}`}
            >
              {label}
            </button>
          ))}
      </div>

      {form === "price" ? (
        <Field label="Price per share">
          <NumberInput
            placeholder="10.00"
            value={sharePrice}
            onValueChange={(v) => setSharePrice(v)}
          />
          <AmountEcho text={sharePrice} currency={currency || "EUR"} />
        </Field>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Company valuation">
            <NumberInput
              placeholder="400000000"
              value={valuation}
              onValueChange={(v) => setValuation(v)}
            />
            <AmountEcho text={valuation} currency={currency || "EUR"} />
          </Field>
          <Field
            label="Fully-diluted shares"
            hint="The denominator. Your ownership percentage is worked out from it rather than typed."
          >
            <NumberInput
              placeholder="40000000"
              value={shares}
              onValueChange={(v) => setShares(v)}
            />
            <AmountEcho text={shares} unit="shares" />
          </Field>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Currency" hint="The plan's, which is often not yours.">
          <CurrencyPicker
            className={inputClass} value={currency} currencies={currencies} onChange={setCurrency}
          />
        </Field>
        <Field label="True on" hint="When the price was true, not when you typed it.">
          <DateInput
            value={on}
            onChange={(e) => setOn(e.target.value)}
          />
        </Field>
      </div>

      <Field label="Where it came from" hint={chosen.blurb}>
        <select
          className={inputClass}
          value={source}
          onChange={(e) => setSource(e.target.value as PriceSource)}
        >
          {PRICE_SOURCES.map((s) => (
            <option key={s.key} value={s.key}>{s.label}</option>
          ))}
        </select>
      </Field>

      {existing.on && (
        /* TAKING IT OFF FILE HAS TO BE POSSIBLE, and inside this dialog rather
           than as a row action somewhere else: a reader who no longer stands
           behind a price should be able to remove it from the same place they
           entered it, and get the withheld hero back. */
        <Callout variant="info">
          <button
            type="button"
            disabled={pending}
            onClick={() => void submit(true)}
            className="underline underline-offset-2 hover:text-foreground"
          >
            Take this price off file
          </button>
          {" — every Scenario figure goes back to being withheld."}
        </Callout>
      )}
    </Dialog>
  );
}
