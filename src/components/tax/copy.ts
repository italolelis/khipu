/* ---------------------------------------------------------------------------
   A Form input as the filing tool wants it typed (#46).

   IN THE PACK'S LOCALE, NOT THE READER'S. The figure is pasted into the tax
   office's own software, which reads "1234,56" in Germany and would take
   "1,234.56" as a different number or refuse it. No grouping, because a pasted
   separator is the commonest way a filing field rejects a figure.

   CENTS ONLY WHERE THE FORM HAS THEM. Most German fields take whole euros (a
   field printed ",–"), and the pack has already rounded those lines in the
   filer's favour (`PackLine.cents`); two decimals pasted into a whole-euro field
   are rounded again by the filing tool, its own way. A line that takes cents
   (Anlage KAP Zeile 41) gets two.
--------------------------------------------------------------------------- */

export function copyText(value: number, locale: string, cents = true): string {
  const digits = cents ? 2 : 0;
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false,
  }).format(value);
}
