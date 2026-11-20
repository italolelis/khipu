"use client";
import { Money } from "@/components/ui/money";
import { parseAmount } from "@/lib/money/parse";

/* ---------------------------------------------------------------------------
   What the app understood by what you typed.

   BECAUSE "1.500" CANNOT BE SETTLED FROM THE STRING. It is fifteen hundred to a
   German and one and a half to an American, and `parse.ts` decides in favour of
   grouping — right for this reader, and still a decision made on their behalf.
   A parser making a silent judgement about somebody's purchase price is exactly
   what put 287.351 in the database in the first place.

   So it is shown. Not as a warning, which would nag on every field for a
   decision that is almost always right, but as a quiet echo under the input:
   type "287.351" and read "= €287,351" before you save.

   ONLY WHERE THERE IS SOMETHING TO SAY. A bare "287351" is not ambiguous and
   echoing it would be noise, so the echo appears only once a separator is
   present. The ambiguous case is the one that gets the stronger colour.
--------------------------------------------------------------------------- */

export function AmountEcho({ text, currency, unit }: {
  text: string;
  /** Renders as money. Omit for a plain quantity like an area. */
  currency?: string;
  /** For a quantity: "m²". */
  unit?: string;
}) {
  const { value, ambiguous } = parseAmount(text);
  // Nothing typed, nothing parseable, or nothing to disambiguate.
  if (value === null || !/[.,\s]/.test(text.trim())) return null;

  /* DECIMALS WHENEVER THERE ARE ANY. `money()` rounds to whole units by default,
     so typing "12,50" echoed "€13" — which reads as the parser having got it
     wrong when it had got it exactly right. An echo that rounds is worse than no
     echo: it manufactures the doubt it exists to remove. */
  const hasFraction = !Number.isInteger(value);
  const shown = currency
    ? <Money n={value} currency={currency} decimals={hasFraction} />
    : `${value.toLocaleString("en-GB", { maximumFractionDigits: 4 })}${unit ? ` ${unit}` : ""}`;

  return (
    <span className={`text-[11px] leading-snug tnum ${ambiguous ? "text-[var(--warn)]" : "text-muted-foreground"}`}>
      = {shown}
      {ambiguous && " — read as thousands, not a decimal"}
    </span>
  );
}
