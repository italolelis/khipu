import assert from "node:assert/strict";
import { test } from "node:test";
import { countable, frameOf } from "@/lib/wrapped/count-up";

/* ---------------------------------------------------------------------------
   A FIGURE COUNTS UP FROM ITS OWN TEXT (proposal § 10, Motion).

   The card hands the count-up the figure already formatted, because that text is
   what the server sends and what a reader with no script, or with reduced
   motion, reads. The count-up only finds the number inside it and redraws the
   same text at smaller values on the way, keeping its sign, decimals, grouping
   and symbols. A text with no number in it (a masked amount) is not counted.
--------------------------------------------------------------------------- */

test("the number inside a figure's text is found with what surrounds it", () => {
  assert.deepEqual(countable("+6.4%"), { before: "+", value: 6.4, decimals: 1, after: "%" });
  assert.deepEqual(countable("−3.4%"), { before: "−", value: 3.4, decimals: 1, after: "%" });
  assert.deepEqual(countable("€52,400"), { before: "€", value: 52_400, decimals: 0, after: "" });
  assert.deepEqual(countable("18%"), { before: "", value: 18, decimals: 0, after: "%" });
  assert.deepEqual(countable("1,284"), { before: "", value: 1284, decimals: 0, after: "" });
});

test("a text with no number in it is not countable", () => {
  assert.equal(countable("•••"), null);
  assert.equal(countable(""), null);
});

test("each frame is the same text at a smaller value, and the last frame is the text itself", () => {
  const twr = countable("+6.4%")!;
  assert.equal(frameOf(twr, 0), "+0.0%");
  assert.equal(frameOf(twr, 3.21), "+3.2%");
  assert.equal(frameOf(twr, twr.value), "+6.4%");
  const big = countable("€52,400")!;
  assert.equal(frameOf(big, 1234.5), "€1,235");
  assert.equal(frameOf(big, big.value), "€52,400");
});
