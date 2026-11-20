"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/ui/money";
import type { TakeHomeInference } from "@/lib/categories";
import { Num } from "./profile-card";

/* ---------------------------------------------------------------------------
   TAKE-HOME PAY, as About you shows it and as it edits it (khipu-private#436, khipu-private#438).

   THE FIGURE IS A MONTHLY AMOUNT, so it goes through `<Money>` and masks under privacy
   mode. A saved 0 means "work it out from what lands in the accounts", and the card used
   to print that as a bare 0, which reads as a statement about the reader's pay. It now
   shows what Khipu inferred and what it was read from, which is the figure Budget
   measures against: `inferTakeHomePay`, one function, so the two screens cannot name
   different pay for the same person.

   THREE STATES, AND THE THIRD IS A REASON. A figure set by hand (it wins, and is said to be
   the reader's); an inferred figure with its provenance; or the reason Khipu has none
   yet. Never a dash, never a zero standing in for "unknown". `inferred` is optional only
   because a caller with no read (a test of another card) has nothing to say: the card then
   says that a figure is inferred and not what it is, which is true and claims nothing.

   "SET IT YOURSELF" ONLY OPENS THE FIELD. Saving 0 is still "infer it", so a reader who opens
   the field and types nothing has changed nothing; "Use the inferred figure" sends 0 back.
--------------------------------------------------------------------------- */

type Props = { value: number; currency: string; inferred?: TakeHomeInference };

const months = (n: number) => `${n} complete ${n === 1 ? "month" : "months"}`;

/** The saved figure, for the card's shut summary. */
export function TakeHomePaySummary({ value, currency, inferred }: Props) {
  if (value > 0) return <>take-home <Money n={value} currency={currency} /> a month (set by you)</>;
  if (!inferred) return <>take-home pay inferred from your accounts</>;
  if ("withheld" in inferred) return <>take-home pay not inferred: {inferred.withheld}</>;
  return <>take-home about <Money n={inferred.monthly} currency={currency} /> a month, inferred from {months(inferred.months)} of income</>;
}

/** The typed figure, for the open card. */
export function TakeHomePayRow({ value, currency, onChange, inferred }: Props & { onChange: (v: number) => void }) {
  const [setting, setSetting] = useState(false);
  const byHand = value > 0 || setting;

  const reading = !inferred ? null
    : "withheld" in inferred ? <>Khipu cannot infer one yet: {inferred.withheld}.</>
    : <>Khipu would read <Money n={inferred.monthly} currency={currency} /> a month from the last{" "}
      {months(inferred.months)} of income.</>;

  if (!byHand) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-[11.5px] font-medium text-muted-foreground">Take-home pay a month ({currency})</span>
        <p className="text-[13px]">
          {!inferred ? "Inferred from your accounts."
            : "withheld" in inferred ? <>Not inferred yet: {inferred.withheld}.</>
            : <>About <Money n={inferred.monthly} currency={currency} /> a month, read from the last {months(inferred.months)} of income.</>}
        </p>
        <p className="text-[11px] text-muted-foreground">
          Read from the last complete months of income, the same figure Budget uses. A bonus or a quiet month distorts it.
        </p>
        <div><Button type="button" size="sm" variant="outline" onClick={() => setSetting(true)}>Set it yourself</Button></div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Num label={`Take-home pay a month (${currency}), set by you`}
        value={value} onChange={onChange} step={100}
        help="After tax, from your payslip. Budgets are measured against this." />
      {reading && <p className="text-[11px] text-muted-foreground">{reading}</p>}
      <div>
        <Button type="button" size="sm" variant="outline" onClick={() => { setSetting(false); onChange(0); }}>
          Use the inferred figure
        </Button>
      </div>
    </div>
  );
}
