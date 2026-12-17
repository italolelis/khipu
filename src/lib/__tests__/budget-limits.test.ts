import assert from "node:assert/strict";
import { test } from "node:test";
import { isCapped, isSubLimit, isUnbudgeted, plannedTotal, unbudgetedTypical, unplannedMonthly, type Limited } from "@/lib/budget-limits";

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

/* ---------------------------------------------------------------------------
   WHAT IS UNPLANNED EACH MONTH (ADR-0039): income, less every Budget, less what
   the Categories with no Budget typically cost.

   THE BUDGET HERO USED TO STOP AFTER THE SECOND TERM, and the warning under it
   took the third. "Left to allocate" read €1,500 over a Callout saying the plan
   was €300 short, both true and neither the figure a reader could act on. This
   is one function so the hero, the warning and the savings rate cannot be worked
   out three ways.
--------------------------------------------------------------------------- */

test("WITH EVERY CATEGORY BUDGETED, IT IS THE OLD LEFT TO ALLOCATE", () => {
  assert.equal(
    unplannedMonthly({ expectedIncome: 6_000, totalBudgeted: 4_500, unbudgetedTypical: 0 }),
    1_500,
  );
});

test("UNBUDGETED SPEND LOWERS IT BY EXACTLY THAT TYPICAL SPEND", () => {
  const base = { expectedIncome: 6_000, totalBudgeted: 4_500 };
  const full = unplannedMonthly({ ...base, unbudgetedTypical: 0 });
  assert.equal(unplannedMonthly({ ...base, unbudgetedTypical: 320 }), full - 320);
  assert.equal(unplannedMonthly({ ...base, unbudgetedTypical: 1_500 }), 0, "spoken for to the cent");
});

test("A PLAN THAT OUTSPENDS THE INCOME IS NEGATIVE, NOT CLAMPED", () => {
  assert.equal(
    unplannedMonthly({ expectedIncome: 2_000, totalBudgeted: 1_800, unbudgetedTypical: 450 }),
    -250,
  );
});

test("IT IS ROUNDED TO THE CENT, SO FLOAT DUST NEVER REACHES A COMPARISON", () => {
  /* 0.1 + 0.2 style residue: 3000 − 1000.1 − 999.9 is 999.9999999999998 in
     binary, and a hero that said "€1,000" over a warning testing `< 1000` would
     be the disagreement this function exists to stop. */
  const n = unplannedMonthly({ expectedIncome: 3_000, totalBudgeted: 1_000.1, unbudgetedTypical: 999.9 });
  assert.equal(n, 1_000);
  assert.equal(Object.is(n, -0), false);
});

test("NOTHING TO SUBTRACT IS NOT -0", () => {
  assert.equal(Object.is(unplannedMonthly({ expectedIncome: 100, totalBudgeted: 100, unbudgetedTypical: 0 }), 0), true);
});

/* ---------------------------------------------------------------------------
   THE UNCAPPED TERM, which the server's headline and the screen's "if saved"
   preview both read, so the preview cannot be a second definition of the hero.
--------------------------------------------------------------------------- */

const tree: Limited[] = [
  { id: "food", parentId: null, budget: 600 },
  { id: "coffee", parentId: "food", budget: null },
  { id: "travel", parentId: null, budget: null },
  { id: "rent", parentId: null, budget: null },
];
const own = [
  { categoryId: "food", months: 12, ownTypical: 500 },
  { categoryId: "coffee", months: 12, ownTypical: 40 },
  { categoryId: "travel", months: 12, ownTypical: 150.25 },
  { categoryId: "rent", months: 12, ownTypical: 0 },
];

test("A CHILD UNDER A BUDGETED PARENT IS NOT UNBUDGETED, because the parent's cap holds it", () => {
  assert.equal(isUnbudgeted(tree, tree[1]), false);
  assert.equal(isUnbudgeted(tree, tree[2]), true);
  assert.equal(isUnbudgeted(tree, tree[0]), false);
});

test("the uncapped term counts each uncapped category's own month once, and nothing that spends nothing", () => {
  assert.equal(unbudgetedTypical(tree, own), 150.25);
});

test("A CATEGORY WITH UNDER THREE MONTHS HAS NO TYPICAL MONTH, so it adds nothing to the term", () => {
  const short = own.map((x) => (x.categoryId === "travel" ? { ...x, months: 2 } : x));
  assert.equal(unbudgetedTypical(tree, short), 0);
});

test("STAGING A BUDGET MOVES ITS SPEND FROM THE THIRD TERM TO THE SECOND, which is what the preview shows", () => {
  const staged = tree.map((c) => (c.id === "travel" ? { ...c, budget: 200 } : c));
  assert.equal(unbudgetedTypical(staged, own), 0);
  assert.equal(plannedTotal(staged), 800);
  assert.equal(
    unplannedMonthly({ expectedIncome: 3_000, totalBudgeted: plannedTotal(staged), unbudgetedTypical: unbudgetedTypical(staged, own) }),
    2_200,
  );
});
