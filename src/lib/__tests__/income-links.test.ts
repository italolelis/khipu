import assert from "node:assert/strict";
import { test } from "node:test";
import { incomeLinks, monthIncomeLink, spanOfMonths, windowIncomeLink, windowInvestedLink } from "@/lib/income-links";
import { parseFilter } from "@/lib/transactions/query";

/* ---------------------------------------------------------------------------
   EVERY FIGURE ON THE OVERVIEW'S INCOME SECTION OPENS THE TRANSACTIONS BEHIND IT
   (khipu-private#420). The assertion is that each link lands on the All tab (`/transactions`,
   no `view`) and that `parseFilter`, the one reader of that query string, gives
   back the window's dates and the filter the figure stands for.
--------------------------------------------------------------------------- */

const span = { from: "2026-01-01", to: "2026-04-30" };
const read = (href: string) => {
  const url = new URL(href, "http://x");
  assert.equal(url.pathname, "/transactions", "a link that does not land on All");
  const f = parseFilter(Object.fromEntries(url.searchParams));
  assert.equal(f.view, "all");
  assert.equal(f.from, span.from);
  assert.equal(f.to, span.to);
  return f;
};

test("a stream is its Category's credits in the window", () => {
  const f = read(incomeLinks(span).stream("s-sal"));
  assert.equal(f.categoryId, "s-sal");
  assert.equal(f.direction, "in");
});

test("unsorted income is the credits with no Category", () => {
  const f = read(incomeLinks(span).unsorted);
  assert.equal(f.categoryId, "none");
  assert.equal(f.direction, "in");
});

test("total income is the window's credits", () => {
  const f = read(incomeLinks(span).income);
  assert.equal(f.direction, "in");
  assert.equal(f.categoryId, undefined);
});

test("each chain term is its Bucket's spending in the window; uncategorised is the unfiled", () => {
  const l = incomeLinks(span);
  assert.deepEqual([read(l.committed).bucket, read(l.committed).direction], ["fixed", "out"]);
  assert.deepEqual([read(l.discretionary).bucket, read(l.discretionary).direction], ["variable", "out"]);
  assert.deepEqual([read(l.invested).bucket, read(l.invested).direction], ["invest", "out"]);
  const u = read(l.uncategorised);
  assert.deepEqual([u.categoryId, u.direction], ["none", "out"]);
});

test("a window is the span of its months, and Money in and Invested lead to the All tab over it", () => {
  const w = spanOfMonths(["2026-03", "2026-01", "2026-02"]);
  assert.deepEqual(w, { from: "2026-01-01", to: "2026-03-31" });
  assert.equal(spanOfMonths([]), null);
  const inn = parseFilter(Object.fromEntries(new URL(windowIncomeLink(w!), "http://x").searchParams));
  assert.deepEqual([inn.direction, inn.from, inn.to], ["in", "2026-01-01", "2026-03-31"]);
  const inv = parseFilter(Object.fromEntries(new URL(windowInvestedLink(w!), "http://x").searchParams));
  assert.deepEqual([inv.bucket, inv.direction], ["invest", "out"]);
});

test("a bar of the income chart leads to that month's credits, leap February included", () => {
  const f = parseFilter(Object.fromEntries(new URL(monthIncomeLink("2028-02"), "http://x").searchParams));
  assert.deepEqual([f.direction, f.from, f.to], ["in", "2028-02-01", "2028-02-29"]);
});
