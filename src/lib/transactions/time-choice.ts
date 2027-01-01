/* ---------------------------------------------------------------------------
   "ANY TIME" ON THE LEDGER: the spans a reader asks for by name, as the `from` and `to` the
   query already takes (`parseFilter`).

   TWO DATES IN THE URL, NOT A NAME. A link that said `time=last-month` would be a different
   set of rows in January from the one it was sent as in December; two dates are the same rows
   for ever, and the Overview's figures already link that way.

   PURE, AND `today` IS HANDED IN, so the server and the browser offer the same list whatever
   either one's clock says.
--------------------------------------------------------------------------- */

export type TimeChoice = { key: string; label: string; from?: string; to?: string };

const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

export function timeChoices(today: string): TimeChoice[] {
  const [y, m] = today.split("-").map(Number) as [number, number];
  /** `n` whole months ending with the one `back` months ago; month arithmetic past January is `Date`'s. */
  const months = (n: number, back: number) => ({ from: iso(y, m - back - n, 1), to: iso(y, m - back, 0) });
  return [
    { key: "any", label: "Any time" },
    { key: "month", label: "This month", ...months(1, 0) },
    { key: "last-month", label: "Last month", ...months(1, 1) },
    { key: "3-months", label: "Last three months", ...months(3, 1) },
    { key: "year", label: `${y}`, from: iso(y, 0, 1), to: iso(y, 11, 31) },
    { key: "last-year", label: `${y - 1}`, from: iso(y - 1, 0, 1), to: iso(y - 1, 11, 31) },
  ];
}

/** Which of them the URL's dates are; undefined when they are some other span, a link's own. */
export const timeChoiceOf = (choices: TimeChoice[], from?: string, to?: string) =>
  choices.find((c) => c.from === from && c.to === to);
