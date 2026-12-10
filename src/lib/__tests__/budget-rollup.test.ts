import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import {
  budgetContradictions, budgetSummary, categoryStats, createCategory,
  listCategories, proposeBudgets, setBudget,
} from "@/lib/categories";
import { budgetVariance } from "@/lib/selectors";
import { validateBudgetPlan } from "@/lib/ai/validate";
import type { CategoryRow } from "@/lib/categories";

/* ---------------------------------------------------------------------------
   A Budget on a Parent category covers everything filed underneath it.

   THE ROLLUP IS THE EASY HALF. Budget `Food & drinks` and the cap is on the
   area: its own directly-filed Transactions and every Subcategory's. Budget
   `Coffee` and the cap is on one habit. That is `descendantIds` in one place and
   nothing else, and every assertion about it below is really an assertion that a
   childless Category — which is nearly all of them — did not move.

   THE HARD HALF IS BUDGETING BOTH, and it is the reason this file exists. The
   children's limits can sum ABOVE the parent's, and there is no arithmetic that
   makes that consistent: raising the parent invents a limit the reader never
   set, and clamping the children discards ones they did. So the total takes the
   parent — a Subcategory's Budget is a sub-limit WITHIN its parent's, which is
   what the Budget screen draws — and the contradiction is REPORTED with both
   figures named, in the shape `lib/ai/validate.ts` uses for everything it cannot
   trust. The one outcome ruled out is the quiet one.

   AND THE FLAT SUM WAS ALREADY WRONG. `totalBudgeted` added every row with a
   budget, so budgeting a parent and one child counted the child's euros twice —
   straight into `unallocated`, the page's headline, and into `projectedSurplus`
   underneath it. Nothing on screen could have shown a reader that.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. It built its rows with the SQLite query builder off `@/db`, so
   `npm run test:pg` could not get past the first line, and
   `scripts/pg-pending.txt` listed it for that reason. ADR-0004: "The suite's
   value is that flipping one environment variable re-runs every existing
   assertion against a different database." Not one assertion below is changed;
   only where the rows come from.
--------------------------------------------------------------------------- */

const USER = "99999999-9999-4999-8999-999999999977";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "budget-rollup@example.invalid" });

const accountId = (await scope.store.accounts.create({
  sourceKey: "bro-acct", name: "Current", institution: "bank", kind: "checking",
})).id;

let seq = 0;
/** One outgoing transaction, in a month of its own so the series is countable. */
const spend = async (categoryId: string, month: string, amount: number) => {
  await scope.store.transactions.create({
    accountId, date: `${month}-05`, amount: -amount, currency: "EUR",
    description: `spend ${seq}`, externalId: `bro-${seq++}`, categoryId,
  });
};

/** Four closed months of the same figure. */
const fourMonths = async (categoryId: string, amount: number) => {
  for (const m of ["2024-01", "2024-02", "2024-03", "2024-04"]) {
    await spend(categoryId, m, amount);
  }
};

const statFor = async (id: string) =>
  (await categoryStats(scope)).find((c) => c.categoryId === id);
const rowFor = async (id: string) => (await listCategories(scope)).find((c) => c.id === id)!;

test("typical spend includes quiet closed months and excludes both running and unsynced months", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2024-08-15T00:00:00Z") });
  const sc = scopeFor("99999999-9999-4999-8999-999999999978");
  await sc.store.users.ensure({ email: "budget-closed@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "budget-closed", name: "Current", institution: "bunq", kind: "checking",
  })).id;
  await sc.store.connections.save("bunq", {
    status: "error", lastSyncedAt: Date.parse("2024-07-12T00:00:00Z") / 1000,
  });
  const area = await createCategory(sc, "Equipment", "variable");
  const part = await createCategory(sc, "Repairs", "variable", area.id);
  const annual = await createCategory(sc, "Annual fee", "fixed");
  const current = await createCategory(sc, "New charge", "fixed");
  for (const [c, month, amount] of [
    [area, "2024-01", 120], [annual, "2024-01", 600],
    [part, "2024-06", 600], [part, "2024-07", 9000],
    [part, "2024-08", 9000], [current, "2024-08", 9000],
  ] as const) {
    await sc.store.transactions.create({
      accountId: acct, date: `${month}-05`, amount: -amount, currency: "EUR",
      description: "spend", externalId: `${c.id}-${month}`, categoryId: c.id,
    });
  }

  const stats = new Map((await categoryStats(sc)).map((r) => [r.categoryId, r]));
  const parent = stats.get(area.id)!;
  const child = stats.get(part.id)!;
  const fee = stats.get(annual.id)!;
  assert.deepEqual([fee.months, fee.typical, fee.low, fee.high, fee.latest], [6, 100, 0, 600, 0]);
  assert.deepEqual([child.months, child.typical, child.latest], [6, 100, 600]);
  assert.deepEqual([parent.months, parent.typical, parent.ownTypical], [6, 120, 20]);
  assert.ok(!stats.has(current.id), "open rows are not evidence of closed-month spending");
});

test("the unbudgeted headline uses the table's three-closed-month floor", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2024-07-15T00:00:00Z") });
  const sc = scopeFor("99999999-9999-4999-8999-999999999979");
  await sc.store.users.ensure({ email: "budget-floor@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "budget-floor", name: "Current", institution: "bank", kind: "checking",
  })).id;
  const established = await createCategory(sc, "Maintenance", "variable");
  const recent = await createCategory(sc, "New service", "fixed");
  for (const [c, month, amount] of [
    [established, "2024-04", 120], [established, "2024-06", 180],
    [recent, "2024-05", 200], [recent, "2024-06", 200],
  ] as const) {
    await sc.store.transactions.create({
      accountId: acct, date: `${month}-05`, amount: -amount, currency: "EUR",
      description: "spend", externalId: `${c.id}-${month}`, categoryId: c.id,
    });
  }

  const summary = await budgetSummary(sc);
  assert.deepEqual(summary.unbudgeted.map((r) => [r.categoryId, r.typical]), [[established.id, 100]]);
  assert.equal(summary.unbudgetedTypical, 100);
  assert.equal(summary.projectedSurplus, summary.unallocated - 100);
});

/* The tree every test below reads against: one parent with two children and
   spending of its own, and one ordinary childless category beside it. */
const food = (await createCategory(scope, "Food & drinks", "variable"));
const coffee = (await createCategory(scope, "Coffee", "variable", food.id));
const groceries = (await createCategory(scope, "Groceries", "variable", food.id));
const rent = (await createCategory(scope, "Rent", "fixed"));

await scope.store.connections.save("bunq", {
  status: "connected", lastSyncedAt: Date.parse("2024-05-01T00:00:00Z") / 1000,
});
await fourMonths(coffee.id, 60);
await fourMonths(groceries.id, 300);
await fourMonths(food.id, 40);  // filed directly on the parent
await fourMonths(rent.id, 1_200);

/* ------------------------------- the rollup ------------------------------ */

test("A PARENT'S SPEND IS ITS CHILDREN'S PLUS ITS OWN DIRECTLY-FILED TRANSACTIONS", async () => {
  /* The acceptance criterion, and the reason `descendantIds` includes the id
     itself: money filed on `Food & drinks` rather than on either child belongs
     to nobody otherwise, and would leave the parent's row silently. */
  const parent = (await statFor(food.id))!;

  assert.equal(parent.typical, 400, "60 + 300 + 40");
  assert.equal(parent.ownTypical, 40, "and its own share is still separately knowable");
});

test("a child's budget counts only its own spend", async () => {
  const child = (await statFor(coffee.id))!;

  assert.equal(child.typical, 60);
  assert.equal(child.ownTypical, 60, "a leaf rolls up to itself");
});

test("A CHILDLESS CATEGORY IS EXACTLY WHAT IT WAS, which is nearly every category", async () => {
  const only = (await statFor(rent.id))!;

  assert.equal(only.typical, 1_200);
  assert.equal(only.ownTypical, only.typical);
  assert.equal(only.low, 1_200);
  assert.equal(only.high, 1_200);
  assert.equal(only.latest, 1_200);
  assert.equal(only.parentId, null);
});

test("the rollup is month by month, not a sum of monthly means", async () => {
  /* A child that spent in a month the parent did not still contributes to that
     month, and the parent's low is the cheapest COMBINED month rather than the
     cheapest of anybody's. Summing per-category means instead would report a
     range no month ever had. */
  const holidays = (await createCategory(scope, "Holidays", "variable"));
  const flights = (await createCategory(scope, "Flights", "variable", holidays.id));
  const hotels = (await createCategory(scope, "Hotels", "variable", holidays.id));
  await fourMonths(flights.id, 100);
  await spend(hotels.id, "2024-02", 500);

  const parent = (await statFor(holidays.id))!;
  assert.equal(parent.months, 4);
  assert.equal(parent.low, 100, "January had only the child's flight");
  assert.equal(parent.high, 600, "February had both");
});

test("a parent with no spending of its own still reports its children's", async () => {
  /* Grouping over the SQL rows alone would drop it — there is no row keyed on
     its id — and the reader would be shown a budget with no spend beside it. */
  const parent = (await statFor(
    (await listCategories(scope)).find((c) => c.name === "Holidays")!.id,
  ))!;

  assert.ok(parent.typical > 0);
  assert.equal(parent.ownTypical, 0);
});

/* ----------------------------- the flat sum ------------------------------ */

test("BUDGETING A PARENT AND A CHILD USED TO COUNT THE CHILD'S EUROS TWICE", async () => {
  /* `totalBudgeted` summed every row carrying a budget. A €600 cap on the area
     and a €100 sub-limit on Coffee inside it reported €700 committed, so
     `unallocated` under-reported what was left by €100 and `projectedSurplus`
     inherited it. A sub-limit is spent INSIDE the parent's cap, not beside it. */
  (await setBudget(scope, food.id, 600));
  (await setBudget(scope, coffee.id, 100));

  const sum = (await budgetSummary(scope));

  assert.equal(sum.totalBudgeted, 600, "the sub-limit is inside the parent's, not added to it");
  assert.equal(sum.budgetedCount, 1, "and the count describes the same set the total does");
  assert.equal(sum.subLimits, 1, "the sub-limit is named rather than dropped from the page");
});

test("a budgeted child under an unbudgeted parent is a limit of its own and counts", async () => {
  (await setBudget(scope, food.id, null));

  const sum = (await budgetSummary(scope));
  assert.equal(sum.totalBudgeted, 100, "nothing above Coffee caps it, so Coffee's cap is the plan");
  assert.equal(sum.budgetedCount, 1);
  assert.equal(sum.subLimits, 0);

  (await setBudget(scope, food.id, 600));
});

test("an unbudgeted category is counted once, by its OWN spend and not its parent's roll-up", async () => {
  /* The other half of the same double count. Groceries has no budget, and
     listing both it and its parent's rolled-up figure would have added its €300
     to `unbudgetedTypical` twice over. */
  (await setBudget(scope, food.id, null));
  (await setBudget(scope, coffee.id, null));

  const sum = (await budgetSummary(scope));
  const named = new Map(sum.unbudgeted.map((u) => [u.name, u.typical]));

  assert.equal(named.get("Food & drinks"), 40, "the parent contributes its direct spend only");
  assert.equal(named.get("Food & drinks › Coffee"), 60, "and a child says whose child it is");
  assert.equal(named.get("Food & drinks › Groceries"), 300);
  assert.equal(
    sum.unbudgeted.filter((u) => u.name.startsWith("Food & drinks")).reduce((n, u) => n + u.typical, 0),
    400, "which adds back to exactly the parent's rolled-up month",
  );
});

test("a category a budget already covers from above is not also reported as unbudgeted", async () => {
  /* Budget the area and Coffee is budgeted, by the parent. Listing it under "no
     budget and typically costs" would tell the reader to plan for €60 that the
     €600 they just set already contains. */
  (await setBudget(scope, food.id, 600));

  const sum = (await budgetSummary(scope));
  assert.ok(!sum.unbudgeted.some((u) => u.name.includes("Coffee")));
  assert.ok(!sum.unbudgeted.some((u) => u.name === "Food & drinks"));
});

/* --------------------------- the contradiction --------------------------- */

test("CHILDREN'S BUDGETS SUMMING ABOVE THEIR PARENT'S IS REPORTED, WITH THE FIGURES", async () => {
  (await setBudget(scope, food.id, 600));
  (await setBudget(scope, coffee.id, 400));
  (await setBudget(scope, groceries.id, 500));

  const [report] = (await budgetSummary(scope)).contradictions;
  assert.ok(report, "budgeting both is allowed and the disagreement is stated");

  assert.equal(report.parentName, "Food & drinks");
  assert.equal(report.parentBudget, 600);
  assert.equal(report.childrenTotal, 900);
  assert.equal(report.over, 300);
  assert.deepEqual(report.children.map((c) => [c.name, c.monthly]), [["Coffee", 400], ["Groceries", 500]]);

  /* NAMING THE FIGURES IS THE CRITERION. "These budgets disagree" is a sentence
     the reader cannot act on; the three numbers are what tells them which one
     they are going to change. */
  assert.match(report.flag, /Food & drinks/);
  assert.match(report.flag, /600/);
  assert.match(report.flag, /900/);
  assert.match(report.flag, /Coffee 400/);
  assert.match(report.flag, /Groceries 500/);
});

test("NOTHING RESOLVES IT — neither figure moves, and both are still readable", async () => {
  /* The point of reporting rather than repairing. Raising the parent to 900
     invents a limit nobody set; clamping the children to fit discards two the
     reader did set. Either produces a plan they never chose, and the screen
     would look settled. */
  assert.equal((await rowFor(food.id)).budget, 600);
  assert.equal((await rowFor(coffee.id)).budget, 400);
  assert.equal((await rowFor(groceries.id)).budget, 500);
});

test("and the headline total still describes the same set as the rows it sits above", async () => {
  /* Which is the parent's cap, once, plus every other top-level cap. Adding the
     children in would put 1,500 in a headline whose table shows a 600 limit. */
  const sum = (await budgetSummary(scope));

  assert.equal(sum.totalBudgeted, 600);
  assert.equal(sum.budgetedCount, 1);
  assert.equal(sum.subLimits, 2);
  assert.equal(sum.unallocated, Math.round((sum.expectedIncome - 600) * 100) / 100);
});

test("children that fit inside their parent are not a contradiction", async () => {
  (await setBudget(scope, coffee.id, 100));
  (await setBudget(scope, groceries.id, 350));

  assert.deepEqual((await budgetSummary(scope)).contradictions, []);
});

test("children summing to EXACTLY the parent's budget is a tight plan, not a contradiction", async () => {
  /* Strictly above is the criterion, and strictly above is what this reports. A
     reader who has just finished dividing a €600 area into a €100 and a €500
     sub-limit has divided it correctly, and being told so is nagging. The
     parent's own row still shows its typical month against the €600. */
  (await setBudget(scope, coffee.id, 100));
  (await setBudget(scope, groceries.id, 500));

  assert.deepEqual((await budgetSummary(scope)).contradictions, []);
});

test("a childless category can never contradict anything", async () => {
  (await setBudget(scope, coffee.id, null));
  (await setBudget(scope, groceries.id, null));
  (await setBudget(scope, rent.id, 1_200));

  const sum = (await budgetSummary(scope));
  assert.deepEqual(sum.contradictions, []);
  assert.equal(sum.subLimits, 0);
  assert.equal(sum.totalBudgeted, 1_800, "600 on the area plus 1,200 on Rent");
  assert.equal(sum.budgetedCount, 2);
});

test("budgetContradictions is pure, so the report can be asserted without a database", () => {
  const rows = (over: Array<Partial<CategoryRow>>): CategoryRow[] =>
    over.map((o, i) => ({
      id: `c${i}`, slug: `c${i}`, name: `C${i}`, bucket: "variable", parentId: null,
      sortOrder: i, transactions: 0, rules: 0, budget: null, ...o,
    }));

  assert.deepEqual(budgetContradictions(rows([{}, {}])), [], "no budgets, nothing to say");
  assert.deepEqual(
    budgetContradictions(rows([
      { id: "p", name: "Parent", budget: 100 },
      { id: "k", name: "Kid", parentId: "p", budget: 40 },
    ])),
    [], "a sub-limit that fits is the ordinary case",
  );
  assert.equal(
    budgetContradictions(rows([
      { id: "p", name: "Parent", budget: 100 },
      { id: "k", name: "Kid", parentId: "p", budget: 140 },
    ])).length,
    1,
  );
  assert.deepEqual(
    budgetContradictions(rows([
      { id: "p", name: "Parent", budget: null },
      { id: "k", name: "Kid", parentId: "p", budget: 140 },
    ])),
    [], "with no cap on the area there is nothing for the sub-limit to exceed",
  );
});

/* ------------------------------- proposals ------------------------------- */

test("A PROPOSAL FOR A PARENT AND ALL ITS CHILDREN DOES NOT CONTRADICT ON ARRIVAL", async () => {
  /* The failure this guards: propose from each category's OWN spend and the
     parent gets €40 while its children get €60 and €300 — a plan that is a
     reported contradiction the moment the reader accepts it, produced by the
     app itself. */
  const proposed = new Map((await proposeBudgets(scope)).map((p) => [p.categoryId, p.monthly]));

  const parent = proposed.get(food.id)!;
  const kids = (proposed.get(coffee.id) ?? 0) + (proposed.get(groceries.id) ?? 0);

  assert.ok(parent > 0 && kids > 0, "both are still proposed for");
  assert.ok(parent >= kids, `${parent} on the area against ${kids} of sub-limits`);

  const applied = (await listCategories(scope)).map((c) => ({
    ...c, budget: proposed.get(c.id) ?? null,
  }));
  assert.deepEqual(budgetContradictions(applied), []);
});

test("and a childless category is proposed exactly what it was", async () => {
  const proposed = (await proposeBudgets(scope)).find((p) => p.categoryId === rent.id)!;

  assert.equal(proposed.monthly, 1_200);
  assert.equal(proposed.months, 4);
});

/* ------------------------- budget vs actual ------------------------------ */

test("BUDGET VS ACTUAL ON CASHFLOW ROLLS A PARENT UP TOO", async () => {
  /* The same criterion, on the other screen that compares a budget to spending.
     Matching a parent's budget against only the lines filed on the parent would
     report €40 against a €600 cap and call it wildly under. */
  const cats = (await listCategories(scope));
  const period = {
    id: "2024-01", label: "January", coverage: "full" as const, netIncome: 0,
    derived: false, lines: [
      { category: "Food & drinks", categoryId: food.id, amount: 40, bucket: "variable" as const },
      { category: "Coffee", categoryId: coffee.id, amount: 60, bucket: "variable" as const },
      { category: "Groceries", categoryId: groceries.id, amount: 300, bucket: "variable" as const },
    ],
  };
  const budgets = [{ categoryId: food.id, category: "Food & drinks", monthly: 600 }];

  const [rolled] = budgetVariance(period, budgets, cats);
  assert.equal(rolled!.actual, 400);

  /* AND WITHOUT THE TREE IT IS WHAT IT ALWAYS WAS. Two callers, one of which
     has no categories to hand; the argument is optional and its absence must
     not change a childless answer. */
  const [own] = budgetVariance(period, budgets);
  assert.equal(own!.actual, 40);

  const [child] = budgetVariance(
    period, [{ categoryId: coffee.id, category: "Coffee", monthly: 100 }], cats,
  );
  assert.equal(child!.actual, 60, "a child's budget counts only its own spend");
});

test("a reconstructed line with no id still matches its budget by name", async () => {
  /* khipu-private#79's case, and the rollup must not have taken it away: a month typed off a
     paper statement has no category id at all. */
  const period = {
    id: "2023-01", label: "January", coverage: "full" as const, netIncome: 0,
    derived: false, lines: [
      { category: "Rent", amount: 1_200, bucket: "fixed" as const },
    ],
  };

  const [only] = budgetVariance(
    period, [{ categoryId: rent.id, category: "Rent", monthly: 1_200 }], (await listCategories(scope)),
  );
  assert.equal(only!.actual, 1_200);
});

/* ---------------------------- the model's plan --------------------------- */

test("A MODEL'S PLAN THAT CAPS A PARENT BELOW ITS OWN CHILDREN IS FLAGGED, NOT FIXED", () => {
  /* The same disagreement one step earlier, and the same refusal: which of the
     three figures the model meant is not knowable from here, so moving one
     would hand the reader a number nobody chose. The proposals are still
     offered — this is a reading, not a rejection. */
  const stats = [
    { categoryId: "p", name: "Food & drinks", typical: 400, low: 380, high: 430, months: 6, parentId: null },
    { categoryId: "k1", name: "Coffee", typical: 60, low: 50, high: 70, months: 6, parentId: "p" },
    { categoryId: "k2", name: "Groceries", typical: 300, low: 280, high: 330, months: 6, parentId: "p" },
  ];
  const { checked, planFlags } = validateBudgetPlan([
    { categoryId: "p", monthly: 400, intent: "hold", reasoning: "the area" },
    { categoryId: "k1", monthly: 200, intent: "trim", reasoning: "less coffee" },
    { categoryId: "k2", monthly: 350, intent: "hold", reasoning: "food is food" },
  ], stats, { income: 3_000, targetSavingsRate: 10 });

  const disagreement = planFlags.find((f) => /disagrees with itself/.test(f));
  assert.ok(disagreement, "a plan that cannot hold was offered with nothing said");
  assert.match(disagreement, /Food & drinks is proposed at 400/);
  assert.match(disagreement, /proposed at 550 between them/);
  assert.match(disagreement, /Coffee 200, Groceries 350/);

  assert.deepEqual(
    checked.map((c) => c.proposed), [400, 200, 350], "and every figure is shown as it came",
  );
});

test("a sub-limit is not added to the plan's total, and sits under the figure it is inside", () => {
  /* `Food & drinks` at 500 holding a 100 sub-limit is 500 of plan, not 600 —
     the same partition `budgetSummary` uses, so the two screens cannot report
     different totals for the same set of budgets. */
  const stats = [
    { categoryId: "k1", name: "Coffee", typical: 60, low: 50, high: 70, months: 6, parentId: "p" },
    { categoryId: "p", name: "Food & drinks", typical: 400, low: 380, high: 430, months: 6, parentId: null },
  ];
  const { checked, planFlags } = validateBudgetPlan([
    { categoryId: "k1", monthly: 100, intent: "hold", reasoning: "a habit" },
    { categoryId: "p", monthly: 500, intent: "hold", reasoning: "the area" },
  ], stats, { income: 550, targetSavingsRate: 20 });

  assert.deepEqual(checked.map((c) => c.name), ["Food & drinks", "Coffee"]);
  assert.deepEqual(checked.map((c) => c.withinId), [null, "p"]);
  assert.match(
    planFlags.find((f) => /totals/.test(f))!, /totals 500 against 550/,
    "the sub-limit was counted twice against the income",
  );
});

test("and with no parents in the plan nothing about it changes", () => {
  /* Which is every plan on a database with no Subcategories. */
  const stats = [
    { categoryId: "a", name: "Rent", typical: 1_200, low: 1_200, high: 1_200, months: 6 },
    { categoryId: "b", name: "Groceries", typical: 400, low: 380, high: 430, months: 6 },
  ];
  const { checked, planFlags } = validateBudgetPlan([
    { categoryId: "a", monthly: 1_200, intent: "hold", reasoning: "contractual" },
    { categoryId: "b", monthly: 400, intent: "hold", reasoning: "as is" },
  ], stats, { income: 3_000, targetSavingsRate: 20 });

  assert.deepEqual(checked.map((c) => c.name), ["Rent", "Groceries"]);
  assert.deepEqual(checked.map((c) => c.withinId), [null, null]);
  assert.deepEqual(planFlags, [], "1,600 against 3,000 leaves 47%, and nothing else is wrong");
});
