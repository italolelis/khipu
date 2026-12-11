import assert from "node:assert/strict";
import { test } from "node:test";
import { shortfallSeverity } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   HOW SHORT A FUND IS DECIDES HOW URGENT IT IS, AND A NEARLY-FULL FUND IS NOT
   "HIGH PRIORITY".

   The fund was graded only by whether it was under half its target, so a fund
   at 90% of target ranked with an empty one. Invented figures.
--------------------------------------------------------------------------- */

test("UNDER HALF THE TARGET IS CRITICAL", () => {
  assert.equal(shortfallSeverity(2, 6), "critical");
});

test("HALF TO EIGHTY PER CENT OF TARGET IS HIGH", () => {
  assert.equal(shortfallSeverity(3, 6), "high", "exactly half is not critical: below half is");
  assert.equal(shortfallSeverity(4.7, 6), "high");
});

test("EIGHTY PER CENT OR MORE OF TARGET IS NOT HIGH PRIORITY", () => {
  assert.equal(shortfallSeverity(9, 10), "medium", "a 10% gap is a gap to close, not an emergency");
  assert.equal(shortfallSeverity(4.9, 6), "medium");
});
