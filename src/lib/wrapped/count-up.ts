/* ---------------------------------------------------------------------------
   The arithmetic of a figure counting up (proposal § 10: "figures count up").

   FROM THE FORMATTED TEXT, NOT FROM A NUMBER AND A FORMATTER. A card is drawn on
   the server and its figure arrives at the client as text, already formatted by
   the card ("+6.4%", "€52,400"); a formatter is a function and cannot cross into
   a client component. So the count-up finds the one number in that text and
   redraws the text around a smaller value, keeping the sign, the decimals, the
   grouping and the symbols. The text itself is the last frame, so what the
   server sent is always what the reader is left with.

   NO NUMBER, NO COUNT. A masked amount ("•••") has nothing to count, and
   counting one would print the very digits the mask is hiding.
--------------------------------------------------------------------------- */

export type Countable = { before: string; value: number; decimals: number; after: string };

/** The first number in `text`, with what comes before and after it, or null when there is none. */
export function countable(text: string): Countable | null {
  const m = /^(\D*?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(.*)$/s.exec(text);
  if (!m) return null;
  const [, before = "", whole = "", fraction = "", after = ""] = m;
  const value = Number(`${whole.replaceAll(",", "")}${fraction ? `.${fraction}` : ""}`);
  return Number.isFinite(value) ? { before, value, decimals: fraction.length, after } : null;
}

/** The figure's text at `value`, drawn as the figure itself is: same decimals, thousands grouped when it grouped them. */
export function frameOf(c: Countable, value: number): string {
  const grouped = c.value >= 1000;
  const n = value.toLocaleString("en-GB", {
    minimumFractionDigits: c.decimals, maximumFractionDigits: c.decimals, useGrouping: grouped,
  });
  return `${c.before}${n}${c.after}`;
}
