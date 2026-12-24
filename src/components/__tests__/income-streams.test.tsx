import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render, text } from "@/views/__tests__/render";
import { incomeFor } from "@/lib/income-flow";
import type { Period } from "@/lib/schema";

mockNavigation("/");

const { IncomeStreams } = await import("@/components/overview/IncomeStreams");

/* ---------------------------------------------------------------------------
   THE INCOME SECTION'S LINKS TELL THE TRUTH ABOUT WHAT THEY OPEN (khipu-private#420). A
   typical month links to the whole span it is taken over, so the rows that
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
const CLOSED = ["2026-02", "2026-01"];
const viewOf = (ps: Period[], ids: string[]) => incomeFor(ps, CLOSED, ids);
const both = viewOf(periods, CLOSED);

test("A TYPICAL MONTH'S LINKS SAY THEY OPEN THE WHOLE SPAN, and one month's say nothing", () => {
  const two = render(<IncomeStreams view={both} currency="EUR" />);
  assert.match(two, /title="Opens all 2 closed months this typical month is taken over/);
  const one = render(<IncomeStreams view={viewOf(periods, ["2026-02"])} currency="EUR" />);
  assert.doesNotMatch(one, /typical month is taken over/);
});

test("THE CARD HAS NO SWITCH AND NO EQUATION OF ITS OWN: it reads the page's timeframe", () => {
  const html = render(<IncomeStreams view={both} currency="EUR" />);
  assert.doesNotMatch(html, /Year to date|Monthly average|Income window/);
  assert.doesNotMatch(html, /cash-flow-chain|chain-term|chain-toggle/);
  assert.doesNotMatch(html, /type="checkbox"|role="radiogroup"|role="tablist"/);
});

test("EACH MONTH OF THE CHART IS A LINK TO THAT MONTH'S CREDITS", () => {
  const html = render(<IncomeStreams view={both} currency="EUR" />);
  assert.match(html, /href="\/transactions\?direction=in&amp;from=2026-01-01&amp;to=2026-01-31"/);
  assert.match(html, /href="\/transactions\?direction=in&amp;from=2026-02-01&amp;to=2026-02-28"/);
  void text;
});

/* A STREAM'S SHARE IS PRINTED AS A PERCENTAGE OF THE INCOME, NOT OF ONE PER CENT.
   `income-flow.ts` keeps `share` as a fraction — its own test asserts the shares
   sum to 1 — and `pct` takes a percentage, so passing it through unscaled printed
   a salary that was 82% of the income as "1%" and every smaller stream as "0%".
   Nothing on the screen betrayed it: a column of small percentages beside large
   amounts looks like a share column. The expected figures are worked by hand. */
test("EACH STREAM'S SHARE IS ITS PERCENTAGE OF THE INCOME", () => {
  const split = incomeFor(
    [month("2026-01", 1000, [{ ...SAL, amount: 800 }, { categoryId: "s-rent", category: "Rental income", bucket: "income", amount: 200 }])],
    ["2026-01"], ["2026-01"]);
  const rows = text(render(<IncomeStreams view={split} currency="EUR" />));
  assert.match(rows, /Salary\s*80%/);
  assert.match(rows, /Rental income\s*20%/);
});

test("STREAMS THAT ADD UP TO MORE THAN THE INCOME ARE SAID, NOT DRAWN NEGATIVE", () => {
  const over = incomeFor(
    [month("2026-01", 1000, [{ ...SAL, amount: 900 }, { categoryId: "c-g", category: "Groceries", bucket: "variable", amount: 300 }])],
    ["2026-01"], ["2026-01"]);
  const html = render(<IncomeStreams view={over} currency="EUR" />);
  assert.match(html, /data-slot="over-itemised"/);
  assert.doesNotMatch(html, /Not itemised/);
});
