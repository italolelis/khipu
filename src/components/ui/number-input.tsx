"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { inputClass } from "./field";

/* ---------------------------------------------------------------------------
   A number, typed.

   `inputMode="decimal"` IS A HINT TO A PHONE KEYBOARD AND NOTHING ELSE. Thirty-four
   fields across thirteen files carried it and every one of them accepted letters
   from a hardware keyboard — which would be merely untidy if the value were then
   rejected. It is not: `parseAmount` strips anything that is not a digit or a
   separator, deliberately, so that pasting "€ 1.234,56" works. Together those two
   reasonable decisions meant "ddd6.72" was accepted in a strike field and quietly
   read as 6.72, with the echo underneath confirming the number as though nothing
   had happened.

   SO THE REFUSAL BELONGS HERE, AT THE KEYSTROKE. The parser must keep stripping —
   a pasted amount with a currency symbol is a real thing a reader does — but a
   field that silently discards half of what was typed is a field that will one
   day discard the half that mattered.

   `type="number"` IS NOT THE ANSWER, AND THIS IS THE INTERESTING PART. It looks
   like exactly this component and is wrong three ways for this app: it rejects
   "1.234,56" outright in a locale that writes money that way, it attaches a
   spinner nobody wants on a share price, and — the one that matters — its
   `value` reads back as the empty string when the contents are invalid, so the
   app cannot tell "nothing typed" from "typed something odd" and cannot echo
   what it made of it. A text field that refuses the wrong characters keeps the
   string, which is what `AmountEcho` needs to show its working.

   Knows nothing about this application, as everything in `ui/` must not.
--------------------------------------------------------------------------- */

/**
 * Digits and separators. Nothing else.
 *
 * BOTH SEPARATORS, ALWAYS. `parseAmount` resolves "1.500" and "1,500" by rule
 * rather than by locale, so the input cannot decide that one of them is a typo —
 * a German reader writes the first and an American the second, and both are
 * meant. Spaces stay for the same reason: "1 234,56" is how a French statement
 * prints, and the parser reads it.
 *
 * NO MINUS, AND THAT IS CHECKED RATHER THAN ASSUMED. An `allowNegative` prop was
 * written first and had no call sites: every one of the thirty-five fields is a
 * count, a price, an area, a rate or a span of months, and the two that looked
 * arguable are refused downstream anyway — `property/index.ts` throws on a
 * negative interest rate and `portfolio/actions.ts` rejects a negative value. An
 * option nothing selects is an option that will be wrong when something finally
 * does, so it is gone until a field needs it.
 *
 * ONE FIELD NOW DOES (#47): a tax form line that is a net of gains and losses
 * (Anlage KAP Zeile 19, KAP-INV's sale lines) is negative in a year that lost,
 * and the reader's own figure for it has to be able to say so. `signed` keeps
 * one leading minus and nothing else.
 */
const ALLOWED = /[^\d.,\s]/g;
const ALLOWED_SIGNED = /[^\d.,\s-]/g;
/** Only a leading minus is a sign; one anywhere else is a typo. */
const oneLeadingMinus = (s: string) => (s.startsWith("-") ? "-" : "") + s.replace(/-/g, "");
/** A count has no decimal part and no thousands separator to get wrong. */
const ALLOWED_INTEGER = /[^\d]/g;

export function NumberInput({ value, onValueChange, integer = false, signed = false, prefix, className, ...props }: {
  value: string;
  /** The sanitised string, not an event — there is nothing else to want here. */
  onValueChange: (v: string) => void;
  /**
   * A count or a number of months, so no separator and a plain numeric keypad.
   *
   * IT EXISTS BECAUSE THE SWEEP LOST SOMETHING. Six fields — a cliff in months, a
   * vesting period, a loan term, how many instalments — carried
   * `inputMode="numeric"`, and folding them into one component that hardcodes
   * `decimal` gave a phone a decimal keypad for a whole number. Small, and
   * exactly the kind of thing a mechanical rewrite of thirty-five call sites
   * takes away without anybody noticing.
   */
  integer?: boolean;
  /** A figure that may be negative: one leading minus is kept. Ignored with `integer`. */
  signed?: boolean;
  /**
   * What the number is in, drawn inside the box before the digits — "€", "$".
   *
   * A PREFIX RATHER THAN A LABEL BESIDE IT, because a column of editable cells has
   * no room for a label per row and a reader still has to be able to tell which
   * unit a typed figure is saved in. Decorative (`aria-hidden`): the field's own
   * accessible name says what it is. Replaces the HTML `prefix` attribute, which
   * is an RDFa vocabulary string nothing here uses.
   */
  prefix?: ReactNode;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "prefix">) {
  const field = (
    <input
      type="text"
      inputMode={integer ? "numeric" : "decimal"}
      data-slot="number-input"
      /* AUTOCORRECT AND CAPITALISATION OFF. On iOS both act on a field like this
         and can insert a character the reader did not type. */
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      value={value}
      onChange={(e) => {
        const el = e.currentTarget;
        const typed = el.value;
        const next = integer ? typed.replace(ALLOWED_INTEGER, "")
          : signed ? oneLeadingMinus(typed.replace(ALLOWED_SIGNED, ""))
            : typed.replace(ALLOWED, "");
        if (next !== value) { onValueChange(next); return; }

        /* ---------------------------------------------------------------------
           THE KEYSTROKE WAS REJECTED, AND THE CARET HAS TO BE PUT BACK.

           An earlier comment here claimed that returning early avoided a caret
           jump. IT DOES NOT, and the review that caught it was right: React
           restores a controlled input's DOM value after an event that produced no
           re-render, and the restore drops the caret at the END. So typing a
           letter in the middle of "1234" left the caret after the 4, and the next
           digit went somewhere the reader was not looking.

           The correction is by how much the input shrank, which handles a pasted
           "ab12" as well as one stray letter. Deferred, because it has to happen
           after React's restore rather than before it.
        --------------------------------------------------------------------- */
        const caret = el.selectionStart ?? typed.length;
        const back = Math.max(0, caret - (typed.length - next.length));
        queueMicrotask(() => el.setSelectionRange(back, back));
      }}
      className={cn(inputClass, "text-right tnum", prefix != null && "pl-6", className)}
      {...props}
    />
  );
  if (prefix == null) return field;
  /* `inline-block` and no width of its own: the caller's `w-*` is on the input, and
     the wrapper takes that width, so a prefix never changes how wide a cell is. */
  return (
    <span className="relative inline-block">
      <span
        data-slot="input-prefix" aria-hidden
        className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-[12.5px] text-muted-foreground"
      >
        {prefix}
      </span>
      {field}
    </span>
  );
}
