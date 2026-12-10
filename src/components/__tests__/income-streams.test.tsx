import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render, text } from "@/views/__tests__/render";
import { incomeFlows } from "@/lib/income-flow";
import type { Period } from "@/lib/schema";

mockNavigation("/");

const { IncomeStreams } = await import("@/components/overview/IncomeStreams");

/* ---------------------------------------------------------------------------
   THE INCOME SECTION'S LINKS TELL THE TRUTH ABOUT WHAT THEY OPEN (khipu-private#420). A
   monthly average links to the whole span it is averaged over, so the rows that
   open total the span and not the figure: the link says so. Each month of the
   chart is a link to that month's credits, and a stream list that adds up to
   more than the income says so instead of drawing a negative row.
--------------------------------------------------------------------------- */

const month = (id: string, netIncome: number, streams: Period["streams"]): Period => ({
  id, label: id, coverage: "full", derived: false, netIncome, streams,
  lines: [{ category: "Rent", bucket: "fixed", amount: 100, categoryId: "c-rent" }],
});
const SAL = { categoryId: "s-sal", category: "Salary", bucket: "income" } as const;
const periods = [
  month("2026-01", 1000, [{ ...SAL, amount: 1000 }]),
  month("2026-02", 1000, [{ ...SAL, amount: 1000 }]),
];
const flows = incomeFlows(periods, ["2026-02", "2026-01"], "2026-03-10");

test("THE MONTHLY AVERAGE'S LINKS SAY THEY OPEN THE WHOLE SPAN", () => {
  const avg = render(<IncomeStreams flows={flows} initial="avg" currency="EUR" />);
  assert.match(avg, /title="Opens all 2 closed months this monthly average is taken over/);
  const ytd = render(<IncomeStreams flows={flows} initial="ytd" currency="EUR" />);
  assert.doesNotMatch(ytd, /monthly average is taken over/);
});

test("EACH MONTH OF THE CHART IS A LINK TO THAT MONTH'S CREDITS", () => {
  const html = render(<IncomeStreams flows={flows} initial="ytd" currency="EUR" />);
  assert.match(html, /href="\/transactions\?direction=in&amp;from=2026-01-01&amp;to=2026-01-31"/);
  assert.match(html, /href="\/transactions\?direction=in&amp;from=2026-02-01&amp;to=2026-02-28"/);
  void text;
});

test("STREAMS THAT ADD UP TO MORE THAN THE INCOME ARE SAID, NOT DRAWN NEGATIVE", () => {
  const over = incomeFlows(
    [month("2026-01", 1000, [{ ...SAL, amount: 900 }, { categoryId: "c-g", category: "Groceries", bucket: "variable", amount: 300 }])],
    ["2026-01"], "2026-03-10");
  const html = render(<IncomeStreams flows={over} initial="last" currency="EUR" />);
  assert.match(html, /data-slot="over-itemised"/);
  assert.doesNotMatch(html, /Not itemised/);
});

test("A STREAM'S SHARE IS A FRACTION AND IS PRINTED AS A PERCENTAGE", () => {
  // `share` is amount ÷ income (0–1). `pct` expects a percentage, so the row must
  // multiply first: a fraction passed straight through printed "1%" for a
  // stream that was the whole of the income. Found on the Overview.
  const html = render(<IncomeStreams flows={flows} initial="ytd" currency="EUR" />);
  assert.match(html, /tnum text-muted-foreground">100%</);
  assert.doesNotMatch(html, /tnum text-muted-foreground">1%</);
});
