import assert from "node:assert/strict";
import { test } from "node:test";
import { nextQuery } from "../next-query";
import { parseFilter } from "../query";

/* ---------------------------------------------------------------------------
   A LINK FROM THE OVERVIEW (khipu-private#420) CARRIES A BUCKET, A WINDOW AND A DIRECTION, and
   the table's controls (pager, tabs, search) rebuild the URL from the one in the
   address bar. A control that dropped any of those would turn page 2 into a
   different set from the figure that was clicked, with the count in the header
   changing under the reader. So the rule is asserted on the function that builds
   every one of those URLs.
--------------------------------------------------------------------------- */

const FROM_OVERVIEW = "bucket=fixed&direction=out&from=2026-01-01&to=2026-04-30";

const kept = (q: URLSearchParams) => {
  const f = parseFilter(Object.fromEntries(q));
  return [f.bucket, f.direction, f.from, f.to];
};

test("turning the page keeps the bucket, the direction and the window", () => {
  const q = nextQuery(new URLSearchParams(FROM_OVERVIEW), { page: "2" });
  assert.deepEqual(kept(q), ["fixed", "out", "2026-01-01", "2026-04-30"]);
  assert.equal(q.get("page"), "2");
});

test("changing the page size, the tab or the search keeps them too", () => {
  for (const patch of [{ size: "100", page: undefined }, { view: "uncategorised" }, { q: "rent" }]) {
    assert.deepEqual(kept(nextQuery(new URLSearchParams(FROM_OVERVIEW), patch)), ["fixed", "out", "2026-01-01", "2026-04-30"]);
  }
});

test("a change to the filter goes back to the first page", () => {
  const q = nextQuery(new URLSearchParams(`${FROM_OVERVIEW}&page=4`), { q: "rent" });
  assert.equal(q.get("page"), null);
});

test("an undefined patch value removes the parameter", () => {
  assert.equal(nextQuery(new URLSearchParams("q=a&page=1"), { q: undefined }).get("q"), null);
});
