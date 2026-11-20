"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import { Callout } from "@/components/ui/section";
import { AmountEcho } from "@/components/ui/amount-echo";
import { amountOf } from "@/lib/money/parse";
import { Money } from "@/components/ui/money";
import { assumptionFrom, type Assumption } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   Try a price. Have none of them saved.

   khipu-private#46's STORY 32 IN AS MANY WORDS: "try several scenarios without any of them
   being saved, so that a number I was speculating with never becomes a number the
   app believes." Everything here lives in component state and dies with the page.
   There is no action, no endpoint, and nothing to persist it with.

   IT IS A PRICE OR A VALUATION, AND NEVER A DILUTION PERCENTAGE. The comparable
   offers "Dilution (optional) — e.g. 15%", and khipu-private#46 refuses that in as many words:
   a haircut looks like modelling and is only a smaller number nobody can check. A
   fully-diluted share count is a figure that appears on a cap table, so a
   valuation over a share count is arithmetic the reader can verify. Those are the
   same two inputs the real price on file takes, which is deliberate — the what-if
   is the same kind of claim, held for one screen instead of on file.

   AND IT IS VISIBLY NOT THE ONE ON FILE. Every figure it produces is drawn in a
   panel that says whose guess it is, because the failure this whole section is
   built around is a reader who stops seeing the condition.
--------------------------------------------------------------------------- */

export function WhatIfPrice({ current, currency: grantCurrency, onChange }: {
  /** The price on file, so "reset" has something to go back to. */
  current: Assumption | null;
  /**
   * The GRANT's currency, which is what a what-if has to be in.
   *
   * The first version fell back to EUR when nothing was on file, so a dollar
   * grant could never produce a usable what-if — `scenarioOf` refuses a price and
   * a grant denominated differently, correctly, and the reader would have met a
   * currency-mismatch refusal for a figure they had just typed.
   */
  currency: string;
  /** Null puts the page back on the price on file. */
  onChange: (a: Assumption | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState("");
  const [valuation, setValuation] = useState("");
  const [shares, setShares] = useState("");
  const [applied, setApplied] = useState<Assumption | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currency = current?.currency ?? grantCurrency;

  function apply() {
    setError(null);
    const a = assumptionFrom({
      sharePrice: price.trim() ? amountOf(price) : null,
      valuation: valuation.trim() ? amountOf(valuation) : null,
      fullyDilutedShares: shares.trim() ? amountOf(shares) : null,
      currency,
      /* DATED TODAY-ISH? NO — dated as the price on file is, or not at all. A
         what-if has no date because it is not a claim about a day; it is a
         question. `assumptionFrom` needs one, so it borrows the real one and the
         panel says plainly that this is not on file. */
      on: current?.on ?? "1970-01-01",
      source: "estimate",
    });
    if (!a) {
      setError("Enter a price per share, or a valuation and a fully-diluted share count.");
      return;
    }
    /* MARKED PROVISIONAL, so nothing downstream prints the borrowed date as
       provenance or looks up an FX rate against it. The date exists only because
       `Assumption` requires one; a what-if is a question, not a claim about a day. */
    const provisional: Assumption = { ...a, provisional: true };
    setApplied(provisional);
    onChange(provisional);
  }

  function reset() {
    setApplied(null);
    setPrice(""); setValuation(""); setShares("");
    setError(null);
    onChange(null);
  }

  if (!open) {
    return (
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Try a different price
      </Button>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Callout variant="warn">
        Nothing here is saved. Whatever you type is used for this screen only and is gone
        when you leave it — the price on file does not change, and neither does any figure
        Khipu keeps.
      </Callout>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={`Price per share, in ${currency}`}>
          <NumberInput
            placeholder="900"
            value={price}
            onValueChange={(v) => setPrice(v)}
          />
          <AmountEcho text={price} currency={currency} />
        </Field>
        <Field label="Or a valuation">
          <NumberInput
            placeholder="2000000000"
            value={valuation}
            onValueChange={(v) => setValuation(v)}
          />
          <AmountEcho text={valuation} currency={currency} />
        </Field>
        <Field
          label="…over this many shares"
          /* NOT A DILUTION PERCENTAGE, and the hint says why. A haircut looks
             like modelling and is only a smaller number; a share count is a
             figure on a cap table that somebody can check. */
          hint="A fully-diluted count, not a dilution percentage — a percentage is a smaller number nobody can check."
        >
          <NumberInput
            placeholder="2500000"
            value={shares}
            onValueChange={(v) => setShares(v)}
          />
          <AmountEcho text={shares} unit="shares" />
        </Field>
      </div>

      {error && <p className="text-[12.5px] text-destructive">{error}</p>}

      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" onClick={apply}>See it at this price</Button>
        {applied && (
          <>
            <Button size="sm" variant="ghost" onClick={reset}>
              Back to the price on file
            </Button>
            <span className="text-[12px] text-muted-foreground">
              Showing your what-if: <Money n={applied.sharePrice} currency={currency} decimals /> a share.
            </span>
          </>
        )}
      </div>
    </div>
  );
}
