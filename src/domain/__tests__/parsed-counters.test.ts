import assert from "node:assert/strict";
import { test } from "node:test";
import { parsedCounters } from "@/domain/precomputed";

/* ---------------------------------------------------------------------------
   A CORRUPT STORED ROW IS A MISS, NEVER A THROW. Review of #129.

   The port promised it and both adapters threw: a stored result whose counters
   column could not be parsed failed the page reading it, over a cache row the
   page could have worked out fresh.
--------------------------------------------------------------------------- */

test("STORED COUNTERS READ BACK AS SAVED", () => {
  assert.deepEqual(parsedCounters('{"transactions":3,"market":12}'), { transactions: 3, market: 12 });
});

test("A COUNTERS COLUMN THAT IS NOT JSON IS A MISS", () => {
  assert.equal(parsedCounters('{"transactions":3'), null);
});

test("JSON THAT IS NOT AN OBJECT OF NUMBERS IS A MISS", () => {
  for (const stored of ["null", "[1,2]", "7", '"x"', '{"transactions":"3"}']) {
    assert.equal(parsedCounters(stored), null, stored);
  }
});
