import assert from "node:assert/strict";
import { test } from "node:test";
import { all, attr, element, heroOf, mockNavigation, pageContract, privacyContract, reading, render, text, tiles } from "./render";

mockNavigation("/budget");

const { Budget } = await import("@/views/Budget");
import { sortRows } from "@/lib/budget-rows";
import type { BudgetPrefillRow, BudgetSummary, CategoryRow, CategoryStats } from "@/lib/categories";
import type { BudgetPressure } from "@/lib/planning";

/* ---------------------------------------------------------------------------
   The plan, and the arithmetic the reader is owed.

   THE HERO IS WHAT IS UNPLANNED EACH MONTH (ADR-0039, #108): income, less the
   Budgets, less what the Categories with no Budget typically cost. All THREE
   terms are the stat row under it, so it is a subtraction the reader can check
   from the screen. It used to stop after the second term, and the warning under it
   took the third back: "€1,500 left to allocate" over a callout saying the plan
   was €500 short. The hero is now the figure that warning is about, and both
   read `unplannedMonthly` of the same three fields.

   WHICH IS WHY THE INCOME SOURCE IS ASSERTED FOUR WAYS HERE. Stated, observed,
   observed-and-disagreeing, and absent are four different things to say about
   the same number, and three of them are unreachable in a browser test: they
   depend on a profile field and twelve months of transactions being in exactly
   one arrangement. Every one of them is one line of fixture.
--------------------------------------------------------------------------- */

const summary = (over: Partial<BudgetSummary> = {}): BudgetSummary => ({
  expectedIncome: 6_000, incomeSource: "profile", incomeMonths: 12, observedIncome: 5_900,
  totalBudgeted: 4_500, budgetedCount: 7, subLimits: 0, contradictions: [],
  unbudgeted: [], unbudgetedTypical: 0,
  unallocated: 1_500, projectedSurplus: 1_500,
  projectedSavingsRate: 25, targetSavingsRate: 20, currency: "EUR",
  ...over,
});

const category = (over: Partial<CategoryRow> = {}): CategoryRow => ({
  id: "c1", slug: "groceries", name: "Groceries", bucket: "variable",
  parentId: null, sortOrder: 1, transactions: 240, rules: 2, budget: 600,
  ...over,
});

const stats = (over: Partial<CategoryStats> = {}): CategoryStats => ({
  categoryId: "c1", name: "Groceries", bucket: "variable", parentId: null, months: 9,
  typical: 640, low: 480, high: 810, latest: 700, volatility: 0.2, ownTypical: 640,
  budget: 600,
  ...over,
});

const draw = (
  s: BudgetSummary = summary(),
  categories: CategoryRow[] = [category()],
  st: CategoryStats[] = [stats()],
  pressure: BudgetPressure[] = [],
  prefill: BudgetPrefillRow[] = [],
) => render(
  <Budget summary={s} categories={categories} stats={st} aiConnected={false} pressure={pressure} prefill={prefill} />,
);

test("THE PAGE CONTRACT: with categories and with none", () => {
  pageContract(draw(), "/budget");
  pageContract(draw(summary({ budgetedCount: 0, totalBudgeted: 0, unallocated: 6_000 }), [], []), "/budget, no categories");
});

test("THE HEADLINE IS WHAT IS UNPLANNED, AND ITS THREE TERMS ARE THE STAT ROW", () => {
  const html = draw();
  const hero = heroOf(html);
  assert.ok(hero);

  /* EVERY CATEGORY BUDGETED: the third term is nothing and the figure is the old
     "left to allocate". */
  assert.equal(hero.value, "€1,500");
  assert.match(reading(html), /Unplanned each month/i);

  const row = tiles(html);
  assert.deepEqual(row.map((t) => t.label), ["Expected income", "Budgeted", "No budget, typical"]);
  assert.deepEqual(row.map((t) => t.value), ["€6,000", "€4,500", "€0"]);
  assert.match(reading(html), /across 7 categories/);
});

test("UNBUDGETED SPEND LOWERS THE HEADLINE BY EXACTLY THAT TYPICAL SPEND", () => {
  const html = draw(summary({
    unbudgeted: [
      { categoryId: "c9", name: "Eating out", typical: 400 },
      { categoryId: "c8", name: "Travel", typical: 300 },
    ],
    unbudgetedTypical: 700, projectedSurplus: 800, projectedSavingsRate: 13.3,
  }));

  assert.equal(heroOf(html)?.value, "€800", "1,500 less the 700 the unbudgeted categories cost");
  assert.equal(tiles(html).at(-1)?.value, "€700");
  assert.match(reading(html), /2 categories/, "the third tile says how many it is the sum of");
});

test("THE UNPLANNED FIGURE IS NEVER CALLED LEFT OVER (GLOSSARY.md), in the callout or anywhere on the page (#113 review)", () => {
  /* Left over is money in less what was spent and invested over Closed months, measured from
     transactions. This is expected income less planned budgets and the typical cost of the
     unbudgeted: a plan, not a measurement. Two figures, two names. */
  const html = draw(summary({
    unbudgeted: [{ categoryId: "c9", name: "Eating out", typical: 400 }],
    unbudgetedTypical: 400, projectedSurplus: 1_100,
  }));
  assert.match(reading(html), /€1,100 a month is still unplanned/);
  assert.doesNotMatch(reading(html), /left over/i);
});

test("THE HERO AND THE OVER-PLAN WARNING AGREE IN EVERY FIXTURE", () => {
  /* The disagreement this ticket exists to remove: the hero read €1,500 while the
     warning said the plan was short. Whatever the fixture, the figure in the
     warning IS the hero's, in size and in direction. Both read `projectedSurplus`
     (the server's `unplannedMonthly`); each fixture states it as that function
     would, so what is under test is that the view prints ONE value twice. */
  const fixtures: Array<[string, Partial<BudgetSummary>, number]> = [
    ["a surplus", { unbudgetedTypical: 700 }, 800],
    ["spoken for to the euro", { unbudgetedTypical: 1_500 }, 0],
    ["short", { unbudgetedTypical: 2_000 }, -500],
    ["short on the budgets alone", { totalBudgeted: 7_000, unbudgetedTypical: 100 }, -1_100],
  ];
  for (const [name, over, expected] of fixtures) {
    const html = draw(summary({
      ...over, projectedSurplus: expected,
      unbudgeted: [{ categoryId: "c9", name: "Eating out", typical: over.unbudgetedTypical ?? 0 }],
    }));
    const hero = heroOf(html);
    assert.ok(hero, name);
    const shown = (n: number) => `${n < 0 ? "-" : ""}€${Math.abs(n).toLocaleString("en-US")}`;
    assert.equal(hero.value, shown(expected), `${name}: the hero`);

    const read = reading(html);
    if (expected < 0) {
      assert.match(read, new RegExp(`the plan is\\s*€${Math.abs(expected).toLocaleString("en-US")}\\s*short`),
        `${name}: the warning names a different shortfall than the hero`);
      assert.doesNotMatch(read, /still unplanned/, `${name}: a surplus under a negative hero`);
    } else {
      assert.doesNotMatch(read, /the plan is .* short/, `${name}: a shortfall under a hero that is not negative`);
      assert.match(read, new RegExp(`€${expected.toLocaleString("en-US")}\\s*a month is still unplanned`),
        `${name}: the warning names a different surplus than the hero`);
    }
  }
});

test("AN INCOME THE APP DOES NOT HAVE IS WITHHELD, NOT SUBTRACTED FROM ZERO", () => {
  /* `unallocated` is `expectedIncome − totalBudgeted`, and with nothing on file
     `expectedIncome` is 0 — so the headline was "€0 left to allocate" with no
     budgets, and "−€1,500" with them. Both are figures derived from an income
     the app has never been told, which is the confident zero the Goals cards and
     the Equity hero already refuse. The callout under it was right and was not
     enough: a reader reads the 46px figure. */
  const html = draw(summary({
    expectedIncome: 0, observedIncome: 0, incomeSource: "none",
    unallocated: -1_500, projectedSurplus: -1_500, projectedSavingsRate: 0,
  }));
  const hero = heroOf(html);
  assert.ok(hero);

  assert.ok(hero.withheld, "nothing to subtract from is not a figure");
  assert.match(hero.reason, /take-home pay/);
  assert.doesNotMatch(hero.value, /0|1,500/);
  /* And the callout still says what to do about it — the reason on the hero
     replaced a caption, not the instruction. */
  assert.match(reading(html), /No take-home pay on file.*Your situation/s);
});

test("an inferred income says so in the line that is not behind a click", () => {
  /* A `Callout` WITH A TITLE COLLAPSES ITS BODY, and the body is not in the
     server markup at all — so what a reader is guaranteed to see is the title,
     and the title has to carry the claim rather than tease it. That is checkable
     here and the body is not; the disclosure itself is a browser question. */
  const read = reading(draw(summary({
    incomeSource: "observed", expectedIncome: 5_900, observedIncome: 5_900, incomeMonths: 11,
  })));

  assert.match(read, /Income is inferred from what landed in your accounts, not from a figure you set/);
  assert.match(read, /Expected income\s*€5,900/, "and the inferred figure is the one subtracted from");
});

test("A STATED INCOME THAT DISAGREES WITH THE BANK BY MORE THAN A SIXTH SAYS BOTH", () => {
  /* Neither figure is presented as the right one: "worth checking which is
     right" is the whole claim, and it can only be made where both exist. */
  const read = reading(draw(summary({
    incomeSource: "profile", expectedIncome: 6_000, observedIncome: 4_200, incomeMonths: 12,
  })));

  /* THE FIGURES AND THE CLAIM, NOT THE PHRASING. This pinned "stated take-home
     is €6,000" and "€4,200 a month actually landed" and "which is right before
     budgeting" — three fragments of one sentence, which made rewording it a
     failure. The sentence was reworded, to one line: the caveats sat three
     paragraphs deep above the table on a route named Budget.

     WHAT MUST HOLD is that both figures are on screen and neither is presented as
     the right one. That is the whole claim and it is what is asserted. */
  assert.match(read, /€6,000/, "the stated take-home is not on screen");
  assert.match(read, /€4,200/, "what actually landed is not on screen");
  assert.match(read, /which is right/, "the page picked a side instead of asking");
});

test("and a 10% disagreement says nothing, because every month differs a little", () => {
  const read = reading(draw(summary({ observedIncome: 5_500 })));

  assert.doesNotMatch(read, /Worth checking which is right/);
});

test("UNBUDGETED CATEGORIES QUALIFY THE HEADLINE RATHER THAN CHANGING IT", () => {
  /* The plan looks affordable exactly to the extent that spending was never
     budgeted at all, so the estimate is stated — under the figure, not as it. */
  const read = reading(draw(summary({
    unbudgeted: [
      { categoryId: "c9", name: "Eating out", typical: 400 },
      { categoryId: "c8", name: "Travel", typical: 300 },
    ],
    unbudgetedTypical: 700, projectedSurplus: 800, projectedSavingsRate: 13.3,
  })));

  assert.match(read, /2 categories have no budget and typically cost\s*€700\s*a month/);
  assert.match(read, /€800 a month is still unplanned/);
  assert.match(read, /against a 20% target/);
});

test("a plan that cannot be met once they are counted says short, not surplus", () => {
  const read = reading(draw(summary({
    unbudgeted: [{ categoryId: "c9", name: "Eating out", typical: 2_000 }],
    unbudgetedTypical: 2_000, projectedSurplus: -500, projectedSavingsRate: -8.3,
  })));

  assert.match(read, /the plan is €500 short\s*each month/);
  assert.doesNotMatch(read, /still unplanned/);
});

test("A BUDGET ITS OWN COMMITMENTS ALREADY FILL SAYS NO MONTH CAN COME IN UNDER IT", () => {
  /* The one thing a spending report can never say: not "last month went over"
     but "no month can come in under", which is knowable before the money goes. */
  const read = reading(draw(summary(), [category()], [stats()], [{
    categoryId: "c1", name: "Subscriptions", budget: 40, committed: 62, over: 22, share: 1.55,
    items: [
      { label: "Netflix", monthly: 20, sourceId: "s1", ref: "sub:1" },
      { label: "Spotify", monthly: 18, sourceId: "s2", ref: "sub:2" },
      { label: "iCloud", monthly: 24, sourceId: "s3", ref: "sub:3" },
    ],
  }]));

  assert.match(read, /Budgets your commitments already fill/);
  assert.match(read, /€62 a month of recurring charges filed here, against a €40 budget/);
  assert.match(read, /€22 over/);
  assert.match(read, /No month can come in under this budget without cancelling one of them/);
  assert.match(read, /Netflix €20 · Spotify €18 · iCloud €24/);
});

test("a budget almost filled says that instead, with the share used", () => {
  const read = reading(draw(summary(), [category()], [stats()], [{
    categoryId: "c1", name: "Insurance", budget: 100, committed: 92, over: 0, share: 0.92,
    items: [{ label: "Haftpflicht", monthly: 92, sourceId: "s4", ref: "sub:4" }],
  }]));

  assert.match(read, /92% used/);
  assert.match(read, /Almost nothing is left in it for anything that is not one of these recurring charges/);
});

test("UNDER THREE MONTHS OF HISTORY PRINTS NO TYPICAL MONTH, because a mean of two says nothing", () => {
  /* This is how a budget gets set from one unusual month. The reason is printed,
     not left in a `title` that touch and keyboard never reach. */
  const html = draw(summary(), [category({ budget: 600 })], [stats({ months: 2, typical: 1_900 })]);

  assert.doesNotMatch(reading(html), /€1,900/);
  assert.match(reading(html), /2 months so far/);
});

test("and the difference column stays empty too, rather than comparing against a mean of two", () => {
  const read = reading(draw(
    summary(), [category({ budget: 600 })], [stats({ months: 2, typical: 1_900 })],
  ));

  assert.doesNotMatch(read, /€1,300|of plan/);
  assert.match(read, /needs 3 months/, "the withheld comparison does not say what it needs");
});

test("A WITHHELD COMPARISON CARRIES NO VERDICT COLOUR, and a row with no budget no mark at all", () => {
  /* The dash used to take its colour from the gap it refused to print: red on a
     row whose comparison the page had just declined to make. */
  const html = draw(
    summary(),
    [category({ budget: 600 }), category({ id: "c2", slug: "travel", name: "Travel", budget: null })],
    [stats({ months: 2, typical: 1_900 }), stats({ categoryId: "c2", name: "Travel", months: 9, typical: 300, budget: null })],
  );
  assert.doesNotMatch(html, /tnum text-\[var\(--(neg-text|pos)\)\]/, "a row with no figure to compare still carries a verdict tone");
  assert.doesNotMatch(reading(html), /€[\d,]+ (over|under)\b/);
});

test("a category with three months compares the plan against it, both ways round", () => {
  /* THE DIFFERENCE IS STILL A NUMBER AND THE PROPORTION IS NOW DRAWN. This asserted
     "107% of plan" as text, and that string is gone: 25 rows each stated the same
     fact twice, once as money and once as a percentage in 10.5px grey, and a reader
     scanning for which category is in trouble was comparing small percentages down
     a column. The bar does that in a glance.

     SO THE FIGURE IS WHAT IS ASSERTED, because the figure is what survived and what
     a reader acts on — the bar is capped at 100% and cannot state 107% at all. Its
     WIDTH is asserted below rather than here, since a percentage in a style
     attribute is markup and not a reading. */
  const over = reading(draw(summary(), [category({ budget: 600 })], [stats({ months: 4, typical: 640 })]));
  const under = reading(draw(summary(), [category({ budget: 600 })], [stats({ months: 4, typical: 520 })]));

  assert.match(over, /€40 over/);
  assert.match(under, /€80 under/);
  assert.doesNotMatch(over, /\+€40/, "the bare sign is back; it read as money left");
  assert.doesNotMatch(over, /% of plan/,
    "the percentage is back beside the figure it restates");
});

test("THE BAR IS CAPPED AT THE PLAN, so over-budget cannot draw past the track", () => {
  /* A bar that grew past its track would either overflow the cell or be silently
     clipped, and the second is worse: 263% and 107% would draw identically and the
     figure beside them would be the only thing telling them apart. Capped, plus the
     exact difference, is the honest pair — and `overflow-hidden` on the track means
     a future uncapped width fails as a wrong picture rather than a broken layout. */
  const over = draw(summary(), [category({ budget: 600 })], [stats({ months: 4, typical: 1_800 })]);
  const under = draw(summary(), [category({ budget: 600 })], [stats({ months: 4, typical: 300 })]);

  assert.match(over, /width:\s*100%/, "a 300%-of-plan row drew a bar wider than its track");
  assert.match(under, /width:\s*50%/, "the bar does not state the proportion it exists to state");
});

test("…and a row with no budget draws no bar at all", () => {
  /* Not a zero-width bar. There is nothing to be a proportion OF, and an empty
     track reads as "0% spent" — which is the confident zero this codebase refuses
     everywhere a figure is absent. The cell says "—". */
  const html = draw(summary(), [category({ budget: null })], [stats({ months: 4, typical: 640 })]);

  assert.doesNotMatch(html, /width:\s*\d/, "a row with no plan drew a proportion of one");
});

test("no categories yet says how they arrive, rather than showing an empty table", () => {
  const read = reading(draw(summary(), [], []));

  assert.match(read, /No categories yet. They appear as transactions are categorised/);
});

test("income categories are not rows to budget against, because their sign inverts every comparison", () => {
  const read = reading(draw(summary(), [
    category(),
    category({ id: "c2", name: "Salary", bucket: "income", budget: null }),
  ], [stats()]));

  assert.doesNotMatch(read, /Salary/);
});

/* ---------------------------------------------------------------------------
   A Budget on a Parent category, and the one case with no right answer.

   THE INDENT IS THE CLAIM. A Subcategory drawn beneath its parent is a
   sub-limit spent INSIDE the parent's cap, which is why the headline counts the
   parent once and not both — and why the count in the headline note has to say
   how many sub-limits it is holding, or the reader adds the Budget column up,
   gets a larger number, and has nothing to reconcile it against.

   AND THE CONTRADICTION IS ON THE PAGE, NOT BEHIND A CLICK. Children's limits
   summing above their parent's has no arithmetic answer, so the figures are
   reported and neither is moved. A titled `Callout` would collapse the body out
   of the server markup entirely and leave a headline that names no numbers,
   which is exactly the failure the criterion is written against.
--------------------------------------------------------------------------- */

const parent = (over: Partial<CategoryRow> = {}): CategoryRow =>
  category({ id: "p1", slug: "food-drinks", name: "Food & drinks", budget: null, ...over });

const child = (over: Partial<CategoryRow> = {}): CategoryRow =>
  category({ id: "k1", slug: "coffee", name: "Coffee", parentId: "p1", budget: null, ...over });

test("A PARENT IS DRAWN WITH ITS CHILDREN INDENTED BENEATH IT, in that order", () => {
  /* Ranked flat by cost, `Coffee` at €60 would sort below every other category
     on the page and its indent would be pointing at whatever happened to be
     above it. The groups are what gets reordered. */
  const html = draw(summary(), [
    parent({ budget: 600 }),
    child({ budget: 100 }),
    category({ id: "c2", slug: "rent", name: "Rent", bucket: "fixed", budget: 1_200 }),
  ], [
    stats({ categoryId: "p1", name: "Food & drinks", typical: 400, ownTypical: 40 }),
    stats({ categoryId: "k1", name: "Coffee", parentId: "p1", typical: 60, ownTypical: 60 }),
    stats({ categoryId: "c2", name: "Rent", typical: 1_200, ownTypical: 1_200 }),
  ]);

  const order = [...html.matchAll(/Monthly budget for ([^"]+)"/g)]
    .map((m) => m[1]!.replace(/&amp;/g, "&"));
  assert.deepEqual(order, ["Rent", "Food & drinks", "Coffee, within Food & drinks"]);

  /* The indent itself, and the word for what an indented budget is. */
  assert.match(html, /padding-left:1\.25rem[^]*?Coffee/);
  assert.match(reading(html), /Coffee\s*sub-limit/);
});

test("a parent's typical month is its whole area, and says whose spending it counted", () => {
  const html = draw(summary(), [parent({ budget: 600 }), child()], [
    stats({ categoryId: "p1", name: "Food & drinks", typical: 400, ownTypical: 40 }),
    stats({ categoryId: "k1", name: "Coffee", parentId: "p1", typical: 60, ownTypical: 60 }),
  ]);

  assert.match(reading(html), /€400/);
  assert.match(html, /title="Everything filed under Food &amp; drinks, and on Food &amp; drinks itself"/);
});

test("THE BUDGETED TILE SAYS HOW MANY SUB-LIMITS ITS COUNT DOES NOT INCLUDE", () => {
  /* Otherwise the note reads "budgeted across 1 category" above a table showing
     two budgets, and the discrepancy is the reader's to explain. It moved from the
     hero's note to the Budgeted tile when the hero became the unplanned figure. */
  const read = reading(draw(
    summary({ totalBudgeted: 600, budgetedCount: 1, subLimits: 1, unallocated: 5_400 }),
    [parent({ budget: 600 }), child({ budget: 100 })],
    [stats({ categoryId: "p1", typical: 400 }), stats({ categoryId: "k1", parentId: "p1", typical: 60 })],
  ));

  assert.match(read, /Budgeted\s*€600\s*across 1 category, holding 1 sub-limit/);
});

test("and says nothing extra when there are none, which is nearly every database", () => {
  const read = reading(draw());

  assert.match(read, /Budgeted\s*€4,500\s*across 7 categories/);
  assert.doesNotMatch(read, /sub-limit/);
});

test("CHILDREN'S BUDGETS ABOVE THEIR PARENT'S ARE REPORTED, AND THE REPORT NAMES THE FIGURES", () => {
  const read = reading(draw(
    summary({
      totalBudgeted: 600, budgetedCount: 1, subLimits: 2, unallocated: 5_400,
      contradictions: [{
        parentId: "p1", parentName: "Food & drinks", parentBudget: 600,
        childrenTotal: 900, over: 300,
        children: [{ id: "k1", name: "Coffee", monthly: 400 }, { id: "k2", name: "Groceries", monthly: 500 }],
        flag: "Food & drinks is budgeted 600 a month and its subcategories are budgeted 900 "
          + "between them (Coffee 400, Groceries 500) — 300 more than the area allows. "
          + "Neither figure has been changed; one of them is wrong.",
      }],
    }),
    [parent({ budget: 600 }), child({ budget: 400 })],
    [stats({ categoryId: "p1", typical: 400 }), stats({ categoryId: "k1", parentId: "p1", typical: 60 })],
  ));

  /* Every figure the reader needs to decide which of their own numbers is the
     wrong one, in the markup rather than behind a disclosure. */
  assert.match(read, /Food & drinks is budgeted 600 a month/);
  assert.match(read, /subcategories are budgeted 900 between them/);
  assert.match(read, /Coffee 400, Groceries 500/);
  assert.match(read, /300 more than the area allows/);

  /* AND NOTHING IS PRESENTED AS SETTLED. The parent's input still holds 600 and
     the child's still holds 400 — the page reports, it does not repair. */
  assert.match(read, /Neither figure has been changed/);
});

test("no contradiction, no notice — the ordinary case stays quiet", () => {
  const read = reading(draw(summary(), [parent({ budget: 600 }), child({ budget: 100 })], [
    stats({ categoryId: "p1", typical: 400 }),
    stats({ categoryId: "k1", parentId: "p1", typical: 60 }),
  ]));

  assert.doesNotMatch(read, /more than the area allows/);
});

test("BUDGETING A CATEGORY WITH NO CHILDREN IS EXACTLY WHAT IT WAS", () => {
  /* The regression that matters most, since most categories will never have a
     child: no indent, no sub-limit wording, the bucket label back in its place
     and the page contract intact. */
  const html = draw();

  pageContract(html, "/budget, no subcategories");
  assert.doesNotMatch(html, /padding-left/);
  assert.doesNotMatch(reading(html), /sub-limit|subcategor/i);
  assert.match(reading(html), /Groceries\s*Variable/);
  assert.match(html, /aria-label="Monthly budget for Groceries"/);
});

test("the page contract still holds with a tree and a contradiction on it", () => {
  pageContract(draw(
    summary({
      totalBudgeted: 600, budgetedCount: 1, subLimits: 2, unallocated: 5_400,
      contradictions: [{
        parentId: "p1", parentName: "Food & drinks", parentBudget: 600,
        childrenTotal: 900, over: 300,
        children: [{ id: "k1", name: "Coffee", monthly: 400 }],
        flag: "Food & drinks is budgeted 600 a month and its subcategories are budgeted 900 "
          + "between them (Coffee 400, Groceries 500) — 300 more than the area allows.",
      }],
    }),
    [parent({ budget: 600 }), child({ budget: 400 })],
    [stats({ categoryId: "p1", typical: 400 }), stats({ categoryId: "k1", parentId: "p1", typical: 60 })],
  ), "/budget, a parent and a sub-limit that does not fit");
});

/* ---------------------------------------------------------------------------
   THE TABLE IS PAGED, and the sort is what makes the first page the useful one.

   Measured at 1440×900 against the real database this route was 3.78 screens —
   one 47-row table of 2,287px — against a 3.5-screen ceiling, and it crossed the
   line on four new categories. A surface whose length is a fact about somebody's
   data has no bound at all.

   PAGED IN TOP-LEVEL CATEGORIES, through `pageByTopLevel`, which the Settings
   table shares: a child paged away from the parent whose budget rolls it up
   would leave the indent pointing at nothing.

   AND THE ORDER WAS ALREADY RIGHT. Rows sort "budgeted first, then by what they
   actually cost", so paging costs almost nothing here — page one is what a
   reader came for. Asserting that is the point: a future change to the sort
   would quietly make page one the tail.
--------------------------------------------------------------------------- */

/** `n` unbudgeted parents, cheap, plus one budgeted parent with a child. */
const crowd = (n: number) => {
  const cats: CategoryRow[] = [
    category({ id: "big", slug: "big", name: "Big", budget: 900, sortOrder: 1 }),
    category({ id: "kid", slug: "kid", name: "Kid", parentId: "big", budget: null, sortOrder: 2 }),
    ...Array.from({ length: n }, (_, i) =>
      category({ id: `t${i}`, slug: `t${i}`, name: `Tail ${i}`, budget: null, sortOrder: 10 + i })),
  ];
  const st: CategoryStats[] = [
    stats({ categoryId: "big", name: "Big", typical: 880, ownTypical: 240, budget: 900 }),
    stats({ categoryId: "kid", name: "Kid", parentId: "big", typical: 640, ownTypical: 640, budget: null }),
    ...Array.from({ length: n }, (_, i) =>
      stats({ categoryId: `t${i}`, name: `Tail ${i}`, typical: 1, ownTypical: 1, budget: null })),
  ];
  return draw(summary(), cats, st);
};

test("A TABLE THAT FITS IS DRAWN WHOLE, and shows no pager", () => {
  const html = crowd(4);

  /* MATCHED ON THE MARKUP, NOT THROUGH `has`. `has` reads ATTRIBUTES off the first
     tag of a fragment, so `!has(html, "Next page")` was true of every page ever
     rendered — an assertion that could not fail, which is worse than none. */
  assert.doesNotMatch(html, /aria-label="Next page"/,
    "a pager was drawn under a table that fits");
  assert.match(text(html), /Tail 3/, "a row was paged away from a table of six");
});

test("THE FIRST PAGE IS TEN TOP-LEVEL CATEGORIES, BUDGETED ONES FIRST", () => {
  const html = crowd(14);
  const read = text(html);

  /* The budgeted parent and its child are on page one because the sort puts them
     there, not because they were added first. */
  assert.match(read, /Big/);
  assert.match(read, /Kid/, "a child was paged away from the parent that rolls it up");
  /* Ten top-level categories: `Big` plus nine of the tail. The fifteenth cannot
     be on the first page whatever the sort does. */
  assert.doesNotMatch(read, /Tail 13\b/, "the fifteenth top-level category is on page one");
  assert.match(html, /aria-label="Next page"/,
    "fifteen top-level categories drew no pager");
  assert.match(read, /1–10 of 15 top-level categories/,
    "the pager counted rows rather than the unit it pages in");
});

test("A ROW SAVED DURING THE VISIT STAYS WHERE IT WAS, rather than jumping to the budgeted end", () => {
  /* After a save the page refreshes, and the natural sort puts budgeted rows first:
     clearing `Groceries` would drop it below `Rent` and take its Undo with it. */
  const cats = [category(), category({ id: "c2", slug: "rent", name: "Rent", budget: null })];
  const st = [stats(), stats({ categoryId: "c2", name: "Rent", typical: 1_200, budget: null })];
  const seen = new Map(sortRows(cats, st).map((r, i) => [r.id, i]));
  assert.deepEqual([...seen.keys()], ["c1", "c2"], "the natural order is budgeted first");

  const cleared = [category({ budget: null }), cats[1]];
  assert.deepEqual(sortRows(cleared, st).map((r) => r.id), ["c2", "c1"],
    "without the visit's order, a cleared row falls below the costlier one");
  assert.deepEqual(sortRows(cleared, st, seen).map((r) => r.id), ["c1", "c2"],
    "the visit's order did not hold the cleared row in place");

  const added = [...cleared, category({ id: "c3", slug: "new", name: "New", budget: 50 })];
  assert.deepEqual(sortRows(added, [...st, stats({ categoryId: "c3", name: "New" })], seen).map((r) => r.id),
    ["c1", "c2", "c3"], "a category the visit had not seen goes after the ones it had");
});

/* ---------------------------------------------------------------------------
   PLANNED AGAINST TYPICAL INCOME (khipu-private#422). A bar of what is budgeted against what
   comes in, so a plan that outspends the income is seen at once, and withheld
   with its reason when there is no income to compare it to.
--------------------------------------------------------------------------- */

test("THE PLANNED BAR NAMES BOTH FIGURES IT COMPARES", () => {
  const read = reading(draw());
  assert.match(read, /Planned.*€4,500.*of.*€6,000.*take-home pay/s);
});

test("…and an income inferred from the accounts says so, rather than borrowing the table's word typical", () => {
  const read = reading(draw(summary({ incomeSource: "observed" })));
  assert.match(read, /of.*€6,000.*inferred from your accounts/s);
  assert.doesNotMatch(read, /of.{0,12}€6,000 take-home pay/s);
});

test("A PLAN ABOVE INCOME SAYS BY HOW MUCH", () => {
  const read = reading(draw(summary({ totalBudgeted: 6_500, unallocated: -500 })));
  assert.match(read, /€500.*(more|over)/s);
});

test("WITH NO INCOME THE BAR IS WITHHELD AND GIVES THE REASON", () => {
  const html = draw(summary({
    expectedIncome: 0, observedIncome: 0, incomeSource: "none", unallocated: 0, projectedSurplus: 0,
  }));
  assert.match(reading(html), /Planned.*withheld.*no take-home pay/is);
  assert.doesNotMatch(html, /data-planned-bar/, "a bar was drawn against an income of nothing");
});

test("THE PREFILL IS OFFERED, NEVER APPLIED: the button is there and no input holds a figure from it", () => {
  const html = draw(
    summary(), [category({ budget: null })], [stats({ budget: null })], [],
    [{ categoryId: "c1", monthly: 640, months: 12 }],
  );
  assert.match(html, /12-month average/);
  assert.doesNotMatch(html, /value="640"/, "a prefilled figure was already in the box");
});

test("THE PREFILL BUTTON SITS BESIDE THE FIGURE, not in a toolbar above the table", () => {
  const html = draw(
    summary(), [category({ budget: null })], [stats({ budget: null })], [],
    [{ categoryId: "c1", monthly: 640, months: 12 }],
  );
  const hero = element(html, 'data-slot="page-hero"');
  assert.ok(hero);
  assert.match(hero, /Start from 12-month averages/);
  assert.doesNotMatch(html.replace(hero, ""), /Start from 12-month averages/, "offered twice");
});

/* ---------------------------------------------------------------------------
   THE EDITABLE CELL LOOKS LIKE WHAT IT IS (#108). It was transparent at rest —
   twenty-five ghosts, so the table read as a report and nothing said a figure
   could be typed over. It is an input at rest now (`inputClass`'s border), and
   the symbol is read from the data's currency, so a household in dollars is not
   shown a euro sign on a field that saves dollars.
--------------------------------------------------------------------------- */

const cells = (html: string) => all(html, "number-input");

test("A BUDGET CELL HAS AN INPUT'S BORDER AT REST, not a ghost's", () => {
  const [cell] = cells(draw());
  assert.ok(cell);
  const cls = attr(cell, "class") ?? "";
  assert.match(cls, /\bborder-border\b/);
  assert.doesNotMatch(cls, /border-transparent/);
});

test("THE CELL'S CURRENCY PREFIX COMES FROM THE DATA, NEVER A HARD-CODED EURO", () => {
  const prefixOf = (currency: string) => {
    const html = draw(summary({ currency }), [category()], [stats()]);
    return all(html, "input-prefix").map((el) => text(el));
  };
  assert.deepEqual(prefixOf("EUR"), ["€"]);
  assert.deepEqual(prefixOf("USD"), ["$"]);
  assert.deepEqual(prefixOf("GBP"), ["£"]);
});

/* ON A PHONE THE TABLE IS TWO COLUMNS, AND THE ONE IT KEEPS IS THE ONE THAT TYPES.
   Four columns at 390px were a 498px table in a 302px scroller, and what was cut
   off was the Budget input. The read-only columns hide below `sm` and their figures
   come back on a line under the name, so nothing is lost but a column.
   Breaking it: move `hidden` onto the Budget cell, or drop the line under the name. */
test("ON A PHONE THE BUDGET CELL STAYS AND THE READ-ONLY FIGURES MOVE UNDER THE NAME", () => {
  const html = draw(summary(), [category({ budget: 600 })], [stats({ months: 4, typical: 640 })]);
  const cellsOf = [...html.matchAll(/<td class="([^"]*)"[^>]*>([\s\S]*?)<\/td>/g)];
  assert.equal(cellsOf.length, 4);
  const [name, typicalCell, budgetCell, planCell] = cellsOf;
  assert.doesNotMatch(budgetCell![1]!, /(^|\s)hidden(\s|$)/, "the Budget input sits in a column a phone hides");
  assert.match(budgetCell![2]!, /data-slot="number-input"/);
  for (const c of [typicalCell!, planCell!]) assert.match(c[1]!, /(^|\s)hidden(\s|$).*sm:table-cell|sm:table-cell.*(^|\s)hidden(\s|$)/);
  const phoneLine = name![2]!.match(/<span class="[^"]*sm:hidden[^"]*">([\s\S]*)<\/span>/);
  assert.ok(phoneLine, "no line under the name for a phone");
  assert.match(text(phoneLine[1]!), /€640 typical · €40 over/);
});

test("WITHOUT ANYTHING TO PREFILL THERE IS NO BUTTON TO OFFER", () => {
  assert.doesNotMatch(draw(), /12-month average/);
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/budget", () => draw()));
