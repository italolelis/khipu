/* ---------------------------------------------------------------------------
   WHERE EACH FIGURE OF THE INCOME SECTION LEADS (khipu-private#420): the Transactions All tab,
   filtered to the window and to what the figure stands for. `parseFilter`
   (`lib/transactions/query.ts`) is the only reader of these parameters, and the
   test round-trips every link through it.

   A LINK MATCHES THE FIGURE'S DEFINITION, NOT ITS EXACT ROWS. The figures are
   closed months of the rollup (converted, minus internal moves and claimed
   allocations, floor applied to untagged credits), and the All tab's filter is
   a date range, a direction and a Category or Bucket. A bucket or a direction
   leaves out internal moves in the query itself, as the figures do; the rest
   is NOT matched row for row — the floor, claimed allocations and currency
   conversion are the rollup's alone — so the list can still differ at the
   edges, and the Transactions page prints its own total rather than the tile's.
--------------------------------------------------------------------------- */

export type Span = { from: string; to: string };

/** The last day of a `YYYY-MM` month, as an ISO date. */
export const lastDayOf = (month: string): string => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};

/** The span from the first day of the oldest month to the last day of the newest. Null for none. */
export function spanOfMonths(ids: readonly string[]): Span | null {
  if (ids.length === 0) return null;
  const sorted = [...ids].sort();
  return { from: `${sorted[0]}-01`, to: lastDayOf(sorted.at(-1)!) };
}

const href = (span: Span, extra: Record<string, string>) =>
  `/transactions?${new URLSearchParams({ ...extra, from: span.from, to: span.to })}`;

/** Credits over a window (Money in) and money out of the Invest bucket over it. */
export const windowIncomeLink = (span: Span): string => href(span, { direction: "in" });
export const windowInvestedLink = (span: Span): string => href(span, { bucket: "invest", direction: "out" });

/** One month's credits on the All tab: where a bar of the income chart leads. */
export const monthIncomeLink = (month: string): string =>
  href({ from: `${month}-01`, to: lastDayOf(month) }, { direction: "in" });

export function incomeLinks(span: Span) {
  return {
    income: href(span, { direction: "in" }),
    stream: (categoryId: string) => href(span, { category: categoryId, direction: "in" }),
    unsorted: href(span, { category: "none", direction: "in" }),
    committed: href(span, { bucket: "fixed", direction: "out" }),
    discretionary: href(span, { bucket: "variable", direction: "out" }),
    invested: href(span, { bucket: "invest", direction: "out" }),
    uncategorised: href(span, { category: "none", direction: "out" }),
  };
}
