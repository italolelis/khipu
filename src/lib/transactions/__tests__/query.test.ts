import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFilter, PAGE_SIZE } from "../query";

/* ---------------------------------------------------------------------------
   The filter is user input on its way to SQL.

   Everything a caller can put in the query string reaches a WHERE clause, so
   what is NOT accepted matters more than what is. Values go through bound
   parameters, never interpolation — these tests cover the layer above that: the
   whitelist, so a hand-edited URL cannot reach the database with a column name,
   an ordering, or a page number that means something odd.
--------------------------------------------------------------------------- */

test("a bucket is accepted only from the closed set, so the Overview can link to one (khipu-private#420)", () => {
  assert.equal(parseFilter({ bucket: "fixed" }).bucket, "fixed");
  assert.equal(parseFilter({ bucket: "income" }).bucket, "income");
  assert.equal(parseFilter({ bucket: "savings" }).bucket, undefined);
  assert.equal(parseFilter({}).bucket, undefined);
});

test("only known views are accepted; anything else is 'all'", () => {
  assert.equal(parseFilter({ view: "uncategorised" }).view, "uncategorised");
  assert.equal(parseFilter({ view: "internal" }).view, "internal");
  assert.equal(parseFilter({ view: "all" }).view, "all");
  // Not a view. Falling back beats erroring: a stale link should show something.
  assert.equal(parseFilter({ view: "'; DROP TABLE transactions; --" }).view, "all");
  assert.equal(parseFilter({}).view, "all");
});

test("a date filter must be a date", () => {
  assert.equal(parseFilter({ from: "2026-01-31" }).from, "2026-01-31");
  // Anything else is dropped rather than passed on and hoped about.
  for (const junk of ["yesterday", "2026-1-1", "2026-01-31 OR 1=1", ""]) {
    assert.equal(parseFilter({ from: junk }).from, undefined, junk);
  }
});

test("the direction is one of two words or nothing", () => {
  assert.equal(parseFilter({ direction: "in" }).direction, "in");
  assert.equal(parseFilter({ direction: "out" }).direction, "out");
  assert.equal(parseFilter({ direction: "sideways" }).direction, undefined);
});

test("THE PAGE IS A NON-NEGATIVE INTEGER, whatever the URL says", () => {
  /* `?page=` is the one number a reader can type, and a negative or fractional
     OFFSET is either an error or a silently wrong window. Out-of-range values
     are clamped against the real page count in `queryTransactions`, which is
     what stops `?page=999999` rendering a convincing empty list. */
  assert.equal(parseFilter({ page: "3" }).page, 3);
  assert.equal(parseFilter({}).page, 0);
  for (const junk of ["-1", "1.5", "abc", "1e9999", ""]) {
    assert.equal(parseFilter({ page: junk }).page, 0, junk);
  }
});

test("a repeated parameter takes the first value, not an array", () => {
  // `?view=all&view=internal` must not reach SQL as an array.
  assert.equal(parseFilter({ view: ["internal", "all"] }).view, "internal");
  assert.equal(typeof parseFilter({ q: ["a", "b"] }).q, "string");
});

test("blank strings are absent, not empty filters", () => {
  // `?q=` should mean "no search", not "match rows whose description is ''".
  const f = parseFilter({ q: "   ", category: "", account: "" });
  assert.equal(f.q, undefined);
  assert.equal(f.categoryId, undefined);
  assert.equal(f.accountId, undefined);
});

test("the page size is small enough that a page is a page", () => {
  /* The previous design shipped 2,000 rows — 80% of a long history still
     missing, and every one of those rows serialised into the document. This
     asserts the intent rather than the number: a page must be something a
     browser can hold without thinking about it. */
  assert.ok(PAGE_SIZE > 0 && PAGE_SIZE <= 100, `PAGE_SIZE is ${PAGE_SIZE}`);
});

test("the dividend slice is a whitelisted name, not a free-form clause", () => {
  /* It arrives from a link in the Payers table, so it is as much user input as
     anything else in the query string — and the one filter that maps to a
     hand-written SQL fragment rather than a bound value. */
  assert.equal(parseFilter({ kind: "dividend" }).kind, "dividend");
  for (const junk of ["income", "1=1", "dividend'; --", ""]) {
    assert.equal(parseFilter({ kind: junk }).kind, undefined, junk);
  }
  assert.equal(parseFilter({}).kind, undefined);
});
