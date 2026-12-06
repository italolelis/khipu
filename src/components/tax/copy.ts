/* ---------------------------------------------------------------------------
   A Form input as the filing tool wants it typed (#46).

   IN THE PACK'S LOCALE, NOT THE READER'S. The figure is pasted into the tax
   office's own software, which reads "1234,56" in Germany and would take
   "1,234.56" as a different number or refuse it. Two decimals, because the forms
   ask for cents, and no grouping, because a pasted separator is the commonest way
   a filing field rejects a figure.
--------------------------------------------------------------------------- */

export function copyText(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false,
  }).format(value);
}
