import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import {
  budgetSummary, inferTakeHomePay, categoryImpact, createCategory, deleteCategory, listCategories,
  mergeCategories, proposeBudgets, reorderCategories, setBudget, updateCategory,
} from "@/lib/categories";
import { validateBudgetPlan } from "@/lib/ai/validate";
import { saveProfile } from "@/lib/profile";
import { mergedPeriods } from "@/db/rollup";
import { bucketTotals } from "@/lib/selectors";

/* ---------------------------------------------------------------------------
   Categories.

   A category is the join between thousands of transactions, a ruleset the user
   approved one decision at a time, and a budget. Everything here is about what
   survives an edit — the old delete cascaded into `rules` and took the lot
   with no prompt, while the transactions came back uncategorised and the only
   visible symptom was a bigger "Uncategorised" bar.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE AND EVERY READ-BACK GOES THROUGH `Scope`, WHICH IS WHAT LETS
   THIS FILE RUN ON BOTH ADAPTERS. It used the SQLite query builder off `@/db`
   for its users, accounts, transactions, rules and budgets, so
   `npm run test:pg` could not get past the first line — and
   `scripts/pg-pending.txt` listed it for that reason. ADR-0004: "The suite's
   value is that flipping one environment variable re-runs every existing
   assertion against a different database." Not one assertion below is changed;
   only where the rows come from.
--------------------------------------------------------------------------- */

const USER = "99999999-9999-4999-8999-999999999999";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "cats@example.invalid" });

const accountId = (await scope.store.accounts.create({
  sourceKey: "cat-acct", name: "Current", institution: "bank", kind: "checking",
})).id;

let seq = 0;
const spend = async (categoryId: string | null, amount: number, date = "2024-01-05") =>
  (await scope.store.transactions.create({
    accountId, date, amount: -amount, currency: "EUR",
    description: `spend ${seq}`, externalId: `cat-${seq++}`, categoryId,
  })).id;

const rule = async (categoryId: string, pattern: string) =>
  (await scope.store.rules.create({
    categoryId, pattern, matchField: "description", priority: 50,
  })).id;

const groceries = (await createCategory(scope, "Groceries", "variable"));
const food = (await createCategory(scope, "Food", "variable"));
const rent = (await createCategory(scope, "Rent", "fixed"));

test("a category is created with a slug and lands at the end of the order", async () => {
  const rows = (await listCategories(scope));
  assert.equal(rows.find((c) => c.id === groceries.id)?.slug, "groceries");
  assert.ok(rows.at(-1)!.sortOrder >= rows[0]!.sortOrder);
});

test("renaming keeps the budget attached", async () => {
  // Budgets used to store the NAME. Renaming detached them silently: the
  // budget stayed, matched nothing, and read as €0 spent against target.
  (await setBudget(scope, rent.id, 1200));
  (await updateCategory(scope, rent.id, { name: "Rent & service charge" }));

  const row = (await listCategories(scope)).find((c) => c.id === rent.id)!;
  assert.equal(row.name, "Rent & service charge");
  assert.equal(row.budget, 1200, "the budget came loose when the name changed");
  assert.equal(row.slug, "rent-service-charge", "the slug should follow the name");
});

test("the impact preview counts what will move, before anything moves", async () => {
  await spend(groceries.id, 10);
  await spend(groceries.id, 20);
  await rule(groceries.id, "/rewe/i");

  const impact = (await categoryImpact(scope, [groceries.id], food.id));
  assert.equal(impact.transactions, 2);
  assert.equal(impact.rules, 1);
  assert.equal(impact.into?.name, "Food");

  // Nothing has happened yet.
  assert.equal((await listCategories(scope)).find((c) => c.id === groceries.id)?.transactions, 2);
});

test("a merge moves the RULES too, not only the transactions", async () => {
  /* Moving transactions alone leaves rules pointing at a category that no
     longer exists, so the next import quietly stops categorising the very
     merchants the user already taught it about. */
  const from = (await createCategory(scope, "Takeaway", "variable"));
  const into = (await createCategory(scope, "Dining", "variable"));
  await spend(from.id, 30);
  const rid = await rule(from.id, "/lieferando/i");

  (await mergeCategories(scope, [from.id], into.id));

  const movedRule = (await scope.store.rules.find(rid))!;
  assert.equal(movedRule.categoryId, into.id, "the rule was orphaned or deleted");
  assert.equal((await listCategories(scope)).find((c) => c.id === into.id)?.transactions, 1);
  assert.equal((await listCategories(scope)).find((c) => c.id === from.id), undefined);
});

test("deleting without a destination uncategorises rather than deleting rows", async () => {
  const doomed = (await createCategory(scope, "Misc", "variable"));
  const txId = await spend(doomed.id, 40);
  const rid = await rule(doomed.id, "/misc/i");

  (await deleteCategory(scope, doomed.id, null));

  const tx = (await scope.store.transactions.find(txId))!;
  assert.ok(tx, "the transaction was deleted along with its category");
  assert.equal(tx.categoryId, null);

  const r = await scope.store.rules.find(rid);
  assert.ok(r, "the rule was DELETED — this is the cascade that used to lose approved patterns");
  assert.equal(r!.categoryId, null);
});

test("a budget moves with a merge when the destination has none", async () => {
  const from = (await createCategory(scope, "Bus", "variable"));
  const into = (await createCategory(scope, "Transport", "variable"));
  (await setBudget(scope, from.id, 80));

  (await mergeCategories(scope, [from.id], into.id));
  assert.equal((await listCategories(scope)).find((c) => c.id === into.id)?.budget, 80);
});

test("a budget the destination already has is kept, and the loss is declared", async () => {
  const from = (await createCategory(scope, "Taxi", "variable"));
  const into = (await createCategory(scope, "Travel", "variable"));
  (await setBudget(scope, from.id, 60));
  (await setBudget(scope, into.id, 200));

  const impact = (await categoryImpact(scope, [from.id], into.id));
  assert.equal(impact.budgetConflict, true, "the user was not told a budget would be lost");

  (await mergeCategories(scope, [from.id], into.id));
  assert.equal((await listCategories(scope)).find((c) => c.id === into.id)?.budget, 200);
});

test("merging into itself is refused", async () => {
  const c = (await createCategory(scope, "Loop", "variable"));
  await assert.rejects(async () => (await mergeCategories(scope, [c.id], c.id)), /itself/);
  assert.ok((await listCategories(scope)).find((x) => x.id === c.id), "the category was removed anyway");
});

test("a bucket change across buckets is flagged, because it rewrites history", async () => {
  const from = (await createCategory(scope, "Gym", "variable"));
  const into = (await createCategory(scope, "Insurance", "fixed"));
  const impact = (await categoryImpact(scope, [from.id], into.id));
  assert.ok(
    impact.warnings.some((w) => /bucket/i.test(w)),
    "moving variable spending into a fixed bucket changed past months with no warning",
  );
});

test("reordering persists", async () => {
  const rows = (await listCategories(scope));
  const reversed = [...rows].reverse().map((r) => r.id);
  (await reorderCategories(scope, reversed));
  assert.deepEqual((await listCategories(scope)).map((r) => r.id), reversed);
});

test("budget proposals use the same closed-month average and refuse to guess from two months", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2024-07-15T00:00:00Z") });
  const c = (await createCategory(scope, "Utilities", "fixed"));
  await spend(c.id, 100, "2024-03-01");
  await spend(c.id, 110, "2024-04-01");
  await spend(c.id, 610, "2024-06-01"); // includes a periodic bill, which still needs budgeting
  await spend(c.id, 900, "2024-07-01");

  const proposal = (await proposeBudgets(scope)).find((p) => p.categoryId === c.id)!;
  assert.deepEqual([proposal.months, proposal.monthly], [4, 205]);

  const thin = (await createCategory(scope, "Rare", "variable"));
  await spend(thin.id, 50, "2024-05-02");
  await spend(thin.id, 50, "2024-06-02");
  assert.equal(
    (await proposeBudgets(scope)).find((p) => p.categoryId === thin.id), undefined,
    "two months is not enough to propose a budget from",
  );
});

test("everything stays inside one user", async () => {
  const other = "aaaaaaaa-9999-4999-8999-999999999999";
  const otherScope = scopeFor(other);
  await otherScope.store.users.ensure({ email: "other-cats@example.invalid" });
  (await createCategory(otherScope, "Groceries", "variable"));

  const mine = (await listCategories(scope)).filter((c) => c.name === "Groceries");
  const theirs = (await listCategories(otherScope));
  assert.equal(theirs.length, 1, "another user's categories leaked in");
  assert.ok(!mine.some((c) => theirs.some((t) => t.id === c.id)));

  // And a merge cannot reach across.
  const impact = (await categoryImpact(scope, [theirs[0]!.id], null));
  assert.equal(impact.from.length, 0, "a category belonging to someone else was targetable");
});

test("a deleted category takes its budget and nothing else", async () => {
  const c = (await createCategory(scope, "Ephemeral", "variable"));
  (await setBudget(scope, c.id, 25));
  /* READ THROUGH `budgetLines()`, WHICH IS THE PORT'S ANSWER TO "WHICH BUDGETS
     EXIST". It is an INNER join on the category — `budget-lines.sql` argues why
     — so a budget whose category is gone is absent from it, which is exactly
     the property this test is about: the cascade took it, and a row pointing at
     nothing would still be here. */
  const before = (await scope.store.reports.budgetLines()).length;

  (await deleteCategory(scope, c.id, null));

  const after = (await scope.store.reports.budgetLines());
  assert.equal(after.length, before - 1);
  assert.ok(
    !after.some((b) => b.categoryId === c.id),
    "the budget outlived its category and now points at nothing",
  );
});

/* --------------------------- the budget summary --------------------------- */

test("the summary counts UNBUDGETED spending against income", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2024-05-15T00:00:00Z") });
  /* A total of budgets looks affordable right up until you notice half the
     spending was never budgeted. The surplus has to include it or it is a
     flattering lie. */
  const u = "bbbbbbbb-9999-4999-8999-999999999999";
  const sc = scopeFor(u);
  await sc.store.users.ensure({ email: "sum@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "sum-a", name: "Current", institution: "b", kind: "checking",
  })).id;

  const budgeted = (await createCategory(sc, "Rent", "fixed"));
  const loose = (await createCategory(sc, "Everything else", "variable"));

  let n = 0;
  const row = async (categoryId: string, amount: number, date: string) =>
    sc.store.transactions.create({
      accountId: acct, date, amount, currency: "EUR",
      description: `r${n}`, externalId: `sum-${n++}`, categoryId,
    });

  for (const m of ["01", "02", "03", "04"]) {
    (await row(null as unknown as string, 3000, `2024-${m}-25`));   // income
    (await row(budgeted.id, -1000, `2024-${m}-01`));
    (await row(loose.id, -500, `2024-${m}-10`));
  }
  (await setBudget(sc, budgeted.id, 1000));

  const sum = (await budgetSummary(sc));
  assert.equal(sum.expectedIncome, 3000);
  assert.equal(sum.totalBudgeted, 1000);
  assert.equal(sum.unbudgetedTypical, 500, "the unbudgeted category was not counted");
  assert.equal(sum.projectedSurplus, 1500, "surplus ignored the unbudgeted spending");
  assert.ok(sum.unbudgeted.some((x) => x.name === "Everything else"));

  /* The headline figure is SUBTRACTION AND NOTHING ELSE, which is the whole
     reason it exists separately from projectedSurplus: a reader has to be able
     to get from the two numbers printed beneath it to the number itself. If
     this ever equals projectedSurplus the estimate has leaked back into the
     headline and the screen is deciding something on the reader's behalf. */
  assert.equal(sum.unallocated, 2000, "left to allocate must be income − budgeted");
  assert.notEqual(sum.unallocated, sum.projectedSurplus,
    "the fact and the estimate have collapsed into one number");

  // Only categories carrying a budget are counted, or the caption under the
  // hero says the total is spread across categories contributing zero to it.
  assert.equal(sum.budgetedCount, 1, "a category with no budget was counted as budgeted");
});

test("income uses a trimmed mean, so one windfall does not set the expectation", async () => {
  const u = "cccccccc-9999-4999-8999-999999999999";
  const sc = scopeFor(u);
  await sc.store.users.ensure({ email: "wind@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "wind-a", name: "Current", institution: "b", kind: "checking",
  })).id;

  let n = 0;
  for (const [m, amt] of [["01", 3000], ["02", 3000], ["03", 3100], ["04", 56000]] as const) {
    await sc.store.transactions.create({
      accountId: acct, date: `2024-${m}-25`, amount: amt, currency: "EUR",
      description: "in", externalId: `w-${n++}`,
    });
  }
  const sum = (await budgetSummary(sc));
  assert.ok(
    sum.expectedIncome < 4000,
    `expected income ${sum.expectedIncome} — a €56,000 one-off was averaged into every month`,
  );
});

/* ------------------------ the model's plan is checked --------------------- */

test("a proposal for a category that does not exist is dropped, not shown", () => {
  const stats = [{ categoryId: "real", name: "Rent", typical: 1000, low: 950, high: 1050, months: 6 }];
  const { checked, planFlags } = validateBudgetPlan(
    [
      { categoryId: "real", monthly: 1000, intent: "hold", reasoning: "contractual" },
      { categoryId: "invented", monthly: 200, intent: "trim", reasoning: "made up" },
    ],
    stats, { income: 3000, targetSavingsRate: 20 },
  );
  assert.equal(checked.length, 1);
  assert.ok(planFlags.some((f) => /do not exist/.test(f)));
});

test("a figure below anything ever spent is flagged rather than accepted quietly", () => {
  const stats = [{ categoryId: "g", name: "Groceries", typical: 800, low: 600, high: 1000, months: 8 }];
  const { checked } = validateBudgetPlan(
    [{ categoryId: "g", monthly: 200, intent: "trim", reasoning: "cut hard" }],
    stats, { income: 3000, targetSavingsRate: 20 },
  );
  assert.equal(checked[0]!.proposed, 200, "the figure must be shown, not silently corrected");
  assert.equal(checked[0]!.baseline, 800, "the deterministic baseline must travel with it");
  assert.ok(
    checked[0]!.flags.some((f) => /cheapest month/.test(f)),
    "an unlivable budget was offered with no warning",
  );
});

test("whether the plan fits the income is computed here, not by the model", () => {
  const stats = [{ categoryId: "a", name: "A", typical: 2000, low: 1900, high: 2100, months: 6 }];
  const { planFlags } = validateBudgetPlan(
    [{ categoryId: "a", monthly: 2900, intent: "hold", reasoning: "as is" }],
    stats, { income: 3000, targetSavingsRate: 20 },
  );
  assert.ok(
    planFlags.some((f) => /short of the 20% target/.test(f)),
    "a plan leaving 3% was presented as if it met a 20% target",
  );
});

test("categories the model ignored are reported, not silently left out", () => {
  const stats = [
    { categoryId: "a", name: "A", typical: 100, low: 90, high: 110, months: 6 },
    { categoryId: "b", name: "B", typical: 200, low: 190, high: 210, months: 6 },
  ];
  const { planFlags } = validateBudgetPlan(
    [{ categoryId: "a", monthly: 100, intent: "hold", reasoning: "fine" }],
    stats, { income: 5000, targetSavingsRate: 10 },
  );
  assert.ok(planFlags.some((f) => /No proposal for 1 category/.test(f)));
});

test("a tiny dividend is not an income month", async () => {
  /* This shipped wrong. Without an income floor, every €2 broker credit
     counted as a month with income: a portfolio with years of history
     produced dozens of income months averaging a few hundred euros against a
     salary many times that. Only the label "trimmed mean of 60 months" gave it away. */
  const u = "dddddddd-9999-4999-8999-999999999999";
  const sc = scopeFor(u);
  await sc.store.users.ensure({ email: "floor@example.invalid" });
  const bank = (await sc.store.accounts.create({
    sourceKey: "fl-bank", name: "Current", institution: "b", kind: "checking",
  })).id;
  const broker = (await sc.store.accounts.create({
    sourceKey: "fl-brk", name: "Broker", institution: "t", kind: "brokerage",
  })).id;

  let n = 0;
  const row = async (accountId: string, amount: number, date: string) =>
    sc.store.transactions.create({
      accountId, date, amount, currency: "EUR",
      description: "x", externalId: `fl-${n++}`,
    });

  // Four salary months, and years of trivial dividends before them.
  for (const m of ["01", "02", "03", "04"]) (await row(bank, 4000, `2024-${m}-25`));
  for (const y of ["2020", "2021", "2022"]) {
    for (const m of ["01", "04", "07", "10"]) (await row(broker, 3.5, `${y}-${m}-11`));
  }

  const sum = (await budgetSummary(sc));
  assert.ok(sum.incomeMonths <= 4, `counted ${sum.incomeMonths} income months — dividends slipped in`);
  assert.equal(sum.observedIncome, 4000, `observed ${sum.observedIncome}, not the salary`);
});

test("a stated take-home figure wins over the inferred one", async () => {
  const u = "eeeeeeee-9999-4999-8999-999999999999";
  const sc = scopeFor(u);
  await sc.store.users.ensure({ email: "stated@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "st-a", name: "Current", institution: "b", kind: "checking",
  })).id;

  let n = 0;
  for (const m of ["01", "02", "03", "04"]) {
    await sc.store.transactions.create({
      accountId: acct, date: `2024-${m}-25`, amount: 4000, currency: "EUR",
      description: "pay", externalId: `st-${n++}`,
    });
  }
  assert.equal((await budgetSummary(sc)).incomeSource, "observed");

  (await saveProfile(sc, { preferences: { netMonthlyIncome: 5200 } }));
  const sum = (await budgetSummary(sc));
  assert.equal(sum.expectedIncome, 5200, "the payslip figure was ignored");
  assert.equal(sum.incomeSource, "profile");
  // Both are kept, so the two can be compared rather than one hiding the other.
  assert.equal(sum.observedIncome, 4000);
});

test("an income category never becomes a spending line", async () => {
  /* `bucketTotals` does t[line.bucket] += amount over a fixed three-key
     object. An income line makes that `undefined + amount` — NaN, which then
     propagates through every derived figure on the page without throwing
     anywhere. The rollup must route income categories away from `lines`
     entirely, and this is the test that says so. */
  const u = "ffffffff-9999-4999-8999-999999999999";
  const sc = scopeFor(u);
  await sc.store.users.ensure({ email: "inc@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "inc-a", name: "Current", institution: "b", kind: "checking",
  })).id;

  const salary = (await createCategory(sc, "Salary", "income"));
  const rent = (await createCategory(sc, "Rent", "fixed"));

  let n = 0;
  const row = async (categoryId: string, amount: number) =>
    sc.store.transactions.create({
      accountId: acct, date: "2024-05-25", amount, currency: "EUR",
      description: "x", externalId: `inc-${n++}`, categoryId,
    });

  (await row(salary.id, 4000));
  (await row(rent.id, -1200));
  /* The case that actually reaches the spending query: a NEGATIVE amount
     carrying an income category — a clawed-back payment, a corrected salary,
     a reversed refund. A positive one is filtered out by the amount test
     anyway, so testing only that would prove nothing about the guard. */
  (await row(salary.id, -250));

  const may = (await mergedPeriods(sc)).find((p) => p.id === "2024-05")!;
  assert.ok(
    !may.lines.some((l) => l.category === "Salary"),
    "a salary appeared as a spending line",
  );
  for (const l of may.lines) {
    assert.ok(Number.isFinite(l.amount), `${l.category} produced a non-finite amount`);
    assert.notEqual(l.bucket as string, "income");
  }

  const totals = bucketTotals(may);
  assert.ok(Number.isFinite(totals.spend), "spend went NaN — an income line reached bucketTotals");
  assert.equal(totals.spend, 1200, "the clawed-back salary was counted as spending");

  // The salary shows up where it belongs: as income, labelled by its category.
  assert.equal(may.netIncome, 4000);
  assert.ok(
    may.income?.some((i) => i.source === "Salary"),
    "the income breakdown did not use the category name",
  );
});

test("an income category is not offered a budget", async () => {
  const u = "aaaabbbb-9999-4999-8999-999999999999";
  const sc = scopeFor(u);
  await sc.store.users.ensure({ email: "incb@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "incb-a", name: "Current", institution: "b", kind: "checking",
  })).id;
  const salary = (await createCategory(sc, "Salary", "income"));

  let n = 0;
  for (const m of ["01", "02", "03", "04"]) {
    await sc.store.transactions.create({
      accountId: acct, date: `2024-${m}-25`, amount: 4000, currency: "EUR",
      description: "pay", externalId: `incb-${n++}`, categoryId: salary.id,
    });
  }

  assert.equal(
    (await proposeBudgets(sc)).find((p) => p.categoryId === salary.id), undefined,
    "a salary was offered as something to budget",
  );
  assert.ok(
    !(await budgetSummary(sc)).unbudgeted.some((x) => x.name === "Salary"),
    "a salary was counted as unbudgeted spending against income",
  );
});

test("a small credit filed as income counts, floor or no floor", async () => {
  /* The €500 floor is a GUESS about whether a credit is income or a refund.
     An income-bucket category is the user saying so outright, and a stated
     answer must outrank a heuristic — otherwise a €50 dividend deliberately
     filed under "Dividends" vanishes from every income figure while sitting
     in a category named Dividends, which is the most confusing possible
     outcome. */
  const u = "abababab-9999-4999-8999-999999999999";
  const sc = scopeFor(u);
  await sc.store.users.ensure({ email: "small@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "sm-a", name: "Current", institution: "b", kind: "checking",
  })).id;

  const dividends = (await createCategory(sc, "Dividends", "income"));
  let n = 0;
  const row = async (categoryId: string | null, amount: number) =>
    sc.store.transactions.create({
      accountId: acct, date: "2024-08-11", amount, currency: "EUR",
      description: "x", externalId: `sm-${n++}`, categoryId,
    });

  (await row(dividends.id, 50));          // well under the floor, but explicitly income
  (await row(null, 40));                  // under the floor and unlabelled: still a refund
  (await row(null, 3000));                // salary, over the floor

  const aug = (await mergedPeriods(sc)).find((p) => p.id === "2024-08")!;
  assert.equal(aug.netIncome, 3050, `netIncome ${aug.netIncome} — the €50 dividend was dropped`);
  assert.ok(
    aug.income?.some((i) => i.source === "Dividends" && i.amount === 50),
    "the dividend is missing from the income breakdown it was categorised into",
  );
  assert.ok(
    !aug.income?.some((i) => i.amount === 40),
    "an unlabelled €40 credit was promoted to income",
  );
});

/* khipu-private#438 BEGIN: the take-home inference, one function for Budget and the settings panel. */
test("the inferred take-home figure is the one Budget uses, and says how many months it read", async () => {
  const sc = scopeFor("f1f1f1f1-9999-4999-8999-999999999999");
  await sc.store.users.ensure({ email: "infer@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "inf-a", name: "Current", institution: "b", kind: "checking",
  })).id;
  const none = await inferTakeHomePay(sc);
  assert.ok("withheld" in none && none.withheld.length > 0, "no income months must be a reason");
  for (const m of ["01", "02", "03", "04"]) {
    await sc.store.transactions.create({
      accountId: acct, date: `2024-${m}-25`, amount: 4000, currency: "EUR",
      description: "pay", externalId: `inf-${m}`,
    });
  }
  const got = await inferTakeHomePay(sc);
  assert.ok(!("withheld" in got));
  if ("withheld" in got) return;
  assert.equal(got.monthly, 4000);
  assert.equal(got.months, 4);
  const sum = await budgetSummary(sc);
  assert.equal(sum.observedIncome, got.monthly, "Budget and the panel disagree");
  assert.equal(sum.incomeMonths, got.months);
});
/* khipu-private#438 END */
