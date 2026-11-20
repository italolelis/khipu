import assert from "node:assert/strict";
import { test } from "node:test";
import { savingsClause } from "@/lib/ai/advice";

/* The prompt's savings clause: a rate when there is one, its reason when it is
   withheld, and never the word "undefined" (which the model would read as a figure). */

test("A WITHHELD RATE REACHES THE MODEL AS ITS REASON, NOT AS 'undefined'", () => {
  const withheld = savingsClause({ savingsWithheld: "invested more than came in" });
  assert.equal(withheld, "savings rate withheld: invested more than came in");
  assert.doesNotMatch(savingsClause({}), /undefined|NaN/);
  // Control: a rate that exists is printed as one.
  assert.equal(savingsClause({ savingsRate: 22.04, savingsLabel: "healthy" }), "saving 22.0% (healthy)");
});
