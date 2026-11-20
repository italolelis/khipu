import assert from "node:assert/strict";
import { test } from "node:test";
import { isCapped, isSubLimit, type Limited } from "@/lib/budget-limits";

/* ---------------------------------------------------------------------------
   The predicate that decides whether a Budget is money committed or money
   already inside somebody else's commitment.

   IT DECIDES A FIGURE FROM TWO SIDES. The server partitions the headline with
   it; the view indents rows and calls them sub-limits with it. Two copies were
   written in two worktrees and agreed — which is the state a divergence starts
   from, not evidence against one.
--------------------------------------------------------------------------- */

const cat = (id: string, parentId: string | null, budget: number | null): Limited =>
  ({ id, parentId, budget });

const FOOD = cat("food", null, 600);
const COFFEE = cat("coffee", "food", 100);
const RENT = cat("rent", null, 1200);
const SNACKS = cat("snacks", "food", null);
const ROWS = [FOOD, COFFEE, RENT, SNACKS];

test("A CAP INSIDE A CAP IS A SUB-LIMIT, and is not committed twice", () => {
  /* €600 on the parent and €100 inside it is €600 committed, not €700. The
     figure that stands is the parent's; the child's is a cap within it. */
  assert.equal(isSubLimit(ROWS, COFFEE), true);
  assert.equal(isSubLimit(ROWS, FOOD), false, "nothing above it");
  assert.equal(isSubLimit(ROWS, RENT), false, "top level and childless");
});

test("a child whose parent has no budget is not a sub-limit — it is the only cap there is", () => {
  const uncapped = [cat("food", null, null), COFFEE];
  assert.equal(isSubLimit(uncapped, COFFEE), false);
});

test("a parent missing from the list caps nothing", () => {
  /* The same reading the tree takes of a child whose parent was filtered out.
     Falling back to the row itself would report every budgeted top-level
     category as capped from above and empty the total. */
  assert.equal(isSubLimit([COFFEE], COFFEE), false);
});

test("ZERO IS NOT A CAP, and neither is null", () => {
  /* A budget of nothing is the absence of one. Treating it as a cap would make
     a parent budgeted at 0 swallow its children out of the headline. */
  assert.equal(isCapped(cat("x", null, 0)), false);
  assert.equal(isCapped(cat("x", null, null)), false);
  assert.equal(isCapped(cat("x", null, 1)), true);

  assert.equal(isSubLimit([cat("food", null, 0), COFFEE], COFFEE), false,
    "a parent capped at zero caps nothing");
});
