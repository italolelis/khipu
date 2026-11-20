import type { CurrencyOption } from "@/lib/money/currency";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Choosing a currency, in one place (khipu-private#350).

   SEVEN FORMS TOOK A CURRENCY AS FREE TEXT, and each formatted money in it
   while it was being typed. `Intl.NumberFormat` throws a RangeError for any
   code that is not three letters, so deleting one letter of "EUR" left "EU",
   the dialog's own preview threw during render, and React tore the form down
   with whatever had been typed into it. There was no way through by keyboard:
   any other code is reached through one or two letters of itself first. The
   server refused a malformed code correctly; the form never got that far.

   A LIST, NOT A VALIDATED TEXT BOX. Checking the draft before formatting would
   stop the crash and still let "ZZZ" through, since Intl checks only the shape
   of a code and the services check only three letters. A select can hold
   nothing but a finished code, so no half-typed value exists to format, and
   every code it offers is one ISO knows.

   THE LIST IS HANDED IN, BUILT ON THE SERVER, for the reason `AccountsTable`
   gives: `currencyOptions` reads `Intl.supportedValuesOf("currency")` and the
   stored rates there, and puts the currencies the reader's accounts use first.
   A component holding its own array is wrong the day someone has money in a
   currency nobody thought of. The labels match the Accounts screen's, so a
   currency with no rate says "(no rate)" before it is saved rather than after.

   THE VALUE ON FILE IS ALWAYS AN OPTION. A select whose value is not among its
   options shows the first one while the form still holds the old value, so the
   screen and the save disagree. `category-picker.tsx` calls that the stray.
   Here it is a code ISO has since retired, or one stored before the list
   existed, or an empty value on a form that needs one, and it leads the list
   under its own name.

   NOT IN `ui/`: it knows what a currency option is, and `ui/` may not know
   about this application. The same argument puts `CategoryPicker` beside it.
--------------------------------------------------------------------------- */

/** One entry in the rendered list. */
export type CurrencyChoice = { value: string; label: string };

/** What a form with no code chosen says, where it must have one. */
const UNCHOSEN = "Choose a currency";

/**
 * The options a picker renders, in order. Pure, so the stray and the leading
 * option can be asserted without a `<select>` in the way.
 *
 * `unset` is the label of an empty option, for a form where no choice means a
 * default — the property form, where it is the country's currency.
 */
export function currencyChoices(
  currencies: readonly CurrencyOption[], value: string, unset?: string,
): CurrencyChoice[] {
  const lead = unset === undefined ? [] : [{ value: "", label: unset }];
  const listed = currencies.some((c) => c.code === value) || (value === "" && unset !== undefined);
  const stray = listed ? [] : [{ value, label: value || UNCHOSEN }];
  return [
    ...lead,
    ...stray,
    ...currencies.map((c) => ({
      value: c.code,
      label: `${c.code} — ${c.name}${c.convertible ? "" : " (no rate)"}`,
    })),
  ];
}

export function CurrencyPicker({
  value, onChange, currencies, unset, className, disabled,
}: {
  value: string;
  onChange: (code: string) => void;
  /** From `getCurrencyOptions`, on the server. */
  currencies: readonly CurrencyOption[];
  unset?: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <select
      data-slot="currency-picker"
      className={cn(className)} value={value} disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      {currencyChoices(currencies, value, unset).map((c) => (
        <option key={c.value} value={c.value}>{c.label}</option>
      ))}
    </select>
  );
}
