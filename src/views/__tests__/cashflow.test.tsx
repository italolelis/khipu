import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { all, element, heroOf, mockNavigation, pageContract, privacyContract, reading, render, slotText, text, tiles } from "./render";

mockNavigation("/cashflow");

const { Cashflow } = await import("@/views/Cashflow");
const { financeSchema } = await import("@/lib/schema");
import type { FinanceData, Period } from "@/lib/schema";
import type { Nestable } from "@/lib/category-tree";
import type { MonthRef } from "@/db/rollup";
import type { ExpectedMonth } from "@/lib/planning/outlook";
import type { ExcludedCharge } from "@/lib/planning/types";

/* ---------------------------------------------------------------------------
   One month, and the two tiles that are a share of an income that may not exist.

   THE MONTH WITH NO INCOME IS THE STATE WORTH TESTING and the one a browser
   cannot ask for. Both tiles here are a percentage OF income: with none
   recorded, a savings rate is not 0% — it is a division with no denominator, and
   the honest screen withholds the figure and says what still went to assets.
   That state depends on which month the picker happens to land on, so on CI it
   never rendered and locally it rendered only if the reader had such a month.

   THE THREE READINGS ARE ONE CARD AND ONLY THE FIRST IS SERVER-RENDERED.
   `view` is component state, so Flow is what a fixture can see; Ranked and
   Figures are a click, and a click is a Playwright question. What this file can
   assert about them is that switching is offered and that the default reading is
   the flow — which is the claim about where the reader lands.
--------------------------------------------------------------------------- */

const period = (over: Partial<Period> = {}): Period => financeSchema.parse({
  meta: {},
  periods: [{
    id: "2026-07", label: "July 2026", shortLabel: "Jul", netIncome: 6_000,
    income: [{ source: "Salary", amount: 6_000 }],
    lines: [
      { category: "Rent", categoryId: "c1", amount: 1_800, bucket: "fixed" },
      { category: "Groceries", categoryId: "c2", amount: 600, bucket: "variable" },
      { category: "ETF", categoryId: "c3", amount: 1_200, bucket: "invest" },
    ],
    ...over,
  }],
}).periods[0]!;

const data = (over: Record<string, unknown> = {}): FinanceData => financeSchema.parse({
  meta: { currency: "EUR", preferences: { targetSavingsRate: 20 } },
  periods: [period()],
  ...over,
});

/**
 * The Category tree behind the fixture's lines, and it is FLAT.
 *
 * Which is what nearly every database looks like — most Categories will never
 * have a child. So every other assertion in this file is also the promise khipu-private#75
 * owes: with no subcategories anywhere, the chart draws exactly what it drew
 * before. The nested tree is built inside the one test that is about nesting.
 */
const categories = (): Nestable[] => [
  { id: "c1", name: "Rent", bucket: "fixed", parentId: null, sortOrder: 1 },
  { id: "c2", name: "Groceries", bucket: "variable", parentId: null, sortOrder: 2 },
  { id: "c3", name: "ETF", bucket: "invest", parentId: null, sortOrder: 3 },
];

const months = (): MonthRef[] => [
  { id: "2026-07", label: "July 2026", shortLabel: "Jul", coverage: "full", derived: false },
  { id: "2026-06", label: "June 2026", shortLabel: "Jun", coverage: "full", derived: false },
];

/**
 * Four months, and the first one is part-spent.
 *
 * `typicalMonth` SKIPS IT DELIBERATELY — whatever was due on the 3rd has already
 * left and is a transaction now, so counting it drags the figure down for a
 * reason that has nothing to do with what a month costs. So the median is over
 * the other three, and their shape is the one that broke the old mean: two
 * ordinary months and one off-plan handover.
 */
const committed = (): ExpectedMonth[] => [
  { month: "2026-08", total: 300, byCategory: new Map([["c1", 300]]), charges: [] },
  { month: "2026-09", total: 620, byCategory: new Map([["c1", 620]]), charges: [] },
  { month: "2026-10", total: 620, byCategory: new Map([["c1", 620]]), charges: [] },
  { month: "2026-11", total: 12_000, byCategory: new Map([["c1", 12_000]]), charges: [] },
];

const draw = (opts: {
  data?: FinanceData;
  period?: Period | undefined;
  categories?: Nestable[];
  committed?: ExpectedMonth[];
  excluded?: ExcludedCharge[];
  ownNameSpending?: { categoryId: string; category: string; count: number }[];
} = {}) => render(
  <Cashflow
    data={opts.data ?? data()}
    months={months()}
    period={"period" in opts ? opts.period : period()}
    categories={opts.categories ?? categories()}
    committed={opts.committed ?? committed()}
    committedExcluded={opts.excluded ?? []}
    committedSources={["Subscriptions"]}
    ownNameSpending={opts.ownNameSpending ?? []}
  />,
);

/**
 * The tiers the Sankey has — source, bucket, family, leaf — one per column.
 *
 * ASKED OF THE NODE LIST, not of the drawing: Recharts lays the chart out in
 * the browser, so the server's markup has no geometry to count, and the list is
 * what names each node and what it is. Three is the whole shape for a month
 * with no subcategories; a fourth means a family has a node of its own.
 * Payers are a column too, but not one this file's months have.
 */
const columns = (html: string): Set<string> => {
  const flow = element(html, 'data-slot="sankey-nodes"');
  assert.ok(flow, "the flow reading rendered no Sankey");
  return new Set([...flow.matchAll(/data-kind="([^"]+)"/g)].map((m) => m[1]!));
};

test("THE PAGE CONTRACT: with a month and with none", () => {
  pageContract(draw(), "/cashflow");
  pageContract(draw({ period: undefined, committed: [] }), "/cashflow, nothing imported");
});

test("A VARIABLE CATEGORY HOLDING THE OWNER'S OWN NAME IS NAMED, and a month without one has no such notice", () => {
  /* ADR-0029 lets a Rule outrank the own-name guess, so the payments are spending; the
     page says which Category and how many. Asserted on the data the notice carries, not on
     its wording. */
  const withNote = draw({ ownNameSpending: [{ categoryId: "c9", category: "Self transfers", count: 7 }] });
  assert.match(reading(withNote), /Self transfers[^.]*\b7\b/);
  assert.doesNotMatch(reading(draw()), /Self transfers/);
  pageContract(withNote, "/cashflow, with an own-name Category");
});

test("THE DISCRETIONARY TILE DOES NOT CLAIM 'ALL CHOICE' WHEN OWN-NAME PAYMENTS SIT IN A VARIABLE CATEGORY", () => {
  /* Those payments are inside the Discretionary figure, and they are the owner moving their own
     money, so "all choice" would be a claim the month does not support. The tile names how many. */
  const discretionaryNote = (html: string) => {
    const tile = all(html, "stat").find((el) => slotText(el, "stat-label") === "Discretionary");
    assert.ok(tile, "the Discretionary tile rendered");
    return text(tile);
  };

  const withOwn = discretionaryNote(draw({ ownNameSpending: [{ categoryId: "c9", category: "Self transfers", count: 7 }] }));
  assert.doesNotMatch(withOwn, /all choice/);
  assert.match(withOwn, /7 own-name payments/);

  assert.match(discretionaryNote(draw()), /all choice/);
});

test("THE HERO IS THE MONTH'S INCOME AND ITS SURPLUS IS THE DELTA", () => {
  /* The surplus IS the change in position that month; everything else on the
     screen decomposes the gap between the two. */
  const html = draw();
  const hero = heroOf(html);
  assert.ok(hero);
  const read = reading(html);

  assert.equal(hero.value, "€6,000");
  assert.match(read, /Net income · July 2026/);
  assert.match(read, /left over/);
  assert.match(read, /€1,800 contractual · €1,200 to assets · €600 discretionary/);
});

test("a month that spent more than it earned draws from reserves rather than showing a negative left over", () => {
  const read = reading(draw({
    data: data(), period: period({
      netIncome: 2_000,
      lines: [{ category: "Rent", categoryId: "c1", amount: 3_000, bucket: "fixed" }],
    }),
  }));

  assert.match(read, /drawn from reserves/);
  assert.doesNotMatch(read, /left over/);
});

test("A MONTH WITH NO INCOME WITHHOLDS BOTH SHARES OF IT, and says what still went to assets", () => {
  /* A savings rate of 0% is a claim about a month that has not been paid. These
     two tiles hand-rolled a dash before `Stat` had a withheld state — the note
     carried a real reason, and nothing marked the tile, so a sweep could not
     tell it from a figure that had simply gone missing. */
  const html = draw({
    period: period({
      netIncome: 0, income: [],
      lines: [
        { category: "Rent", categoryId: "c1", amount: 1_800, bucket: "fixed" },
        { category: "ETF", categoryId: "c3", amount: 400, bucket: "invest" },
      ],
    }),
  });
  const byLabel = new Map(tiles(html).map((t) => [t.label, t]));

  const savings = byLabel.get("Savings rate");
  assert.ok(savings);
  assert.ok(savings.withheld, "0% of nothing is not a savings rate");
  assert.match(savings.reason, /no income recorded this month, so there is no share of it to take/);
  assert.match(savings.reason, /€400 still went to assets/);

  const discretionary = byLabel.get("Discretionary");
  assert.ok(discretionary);
  assert.ok(discretionary.withheld);
  assert.match(discretionary.reason, /no income recorded this month to measure it against/);

  /* AND NO BAND LABEL EITHER. "Below target" is a judgement that cannot be made
     from a month that has not been paid. */
  assert.doesNotMatch(reading(html), /Below target|On target/);
});

test("a month with income states both shares, with the band and what they came from", () => {
  const byLabel = new Map(tiles(draw()).map((t) => [t.label, t]));

  assert.equal(byLabel.get("Savings rate")?.withheld, false);
  assert.match(byLabel.get("Savings rate")?.value ?? "", /^\d+\.\d%$/);
  assert.match(byLabel.get("Savings rate")?.reason ?? "", /^$/, "a stated figure needs no reason");
  assert.match(reading(draw()), /€1,200 to assets/);
});

test("PARTIAL COVERAGE IS A WARNING BESIDE THE FIGURE IT QUALIFIES", () => {
  const read = reading(draw({
    period: period({
      coverage: "partial",
      coverageNote: "one account's statements start mid-month, so this month is short",
    }),
  }));

  assert.match(read, /one account's statements start mid-month/);
});

test("THE FORECAST SAYS NOTHING IN IT HAS HAPPENED, and names where it came from", () => {
  /* A forecast above the actuals made the page open on a number that has not
     happened yet; it keeps its prominence as the first card under the figures. */
  const read = reading(draw());

  assert.match(read, /a month, already committed/);
  assert.match(read, /over the next 4 months, from subscriptions you have recorded/);
  assert.match(read, /None of it has happened yet/);
});

test("and the typical month is a median, so one heavy month does not become every month", () => {
  /* An off-plan handover in one month made the mean true of NO month in the
     series: 620, 620 and 12,000 have a mean of €4,413 and a median of €620, and
     the mean was rendered at figure size under the words "a month, already
     committed". Nothing is hidden by the median — the window's total is beside it
     and the heaviest month is named. */
  const read = reading(draw());

  assert.match(read, /€620\s*a month, already committed/);
  assert.doesNotMatch(read, /€4,413/);
  assert.match(read, /€13,540 over the next 4 months/);
  assert.match(read, /Heaviest is Nov(ember)? 2026 at €12,000/);
});

test("A COMMITMENT THE FORECAST COULD NOT CONVERT IS NAMED BESIDE THE TOTAL", () => {
  /* Same rule Net worth follows for an account with no rate: a total that left
     something out says so where the total is, or the reader cannot know it is
     short. */
  const read = reading(draw({
    excluded: [{
      date: "2026-09-01", amount: 40, currency: "CHF", label: "Swiss policy",
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available",
    }],
  }));

  assert.match(read, /One commitment is not\s*in this figure/);
  assert.match(read, /no rate for CHF is available/);
  assert.match(read, /Swiss policy \(CHF\s*40\)/);
});

test("and twelve charges from one commitment are one line, not twelve problems", () => {
  /* "Swiss thing, Swiss thing, Swiss thing, and 8 more" — deduped on
     (sourceId, ref), the same key the total uses. */
  const read = reading(draw({
    excluded: Array.from({ length: 12 }, (_, i) => ({
      date: `2026-${String(i + 1).padStart(2, "0")}-01`, amount: 40, currency: "CHF",
      label: "Swiss policy", sourceId: "subscriptions", ref: "sub:9",
      reason: "no rate for CHF is available",
    })),
  }));

  assert.match(read, /One commitment is not/);
  assert.doesNotMatch(read, /12 commitments|and 8 more/);
});

test("AN ALL-EXCLUDED FORECAST STILL SAYS WHAT IT LEFT OUT", () => {
  /* The card returned null when no month had a total, and took the named
     exclusions down with it — the one case where saying something matters most
     rendered nothing at all. */
  const read = reading(draw({
    committed: [{ month: "2026-09", total: 0, byCategory: new Map(), charges: [] }],
    excluded: [{
      date: "2026-09-01", amount: 40, currency: "CHF", label: "Swiss policy",
      sourceId: "subscriptions", ref: "sub:9", reason: "no rate for CHF is available",
    }],
  }));

  assert.match(read, /Swiss policy/);
});

test("the reader lands on the flow, and the other two readings are offered rather than stacked", () => {
  /* Three cards of the same numbers drawn three ways, and the exact figures were
     in the one that was collapsed. One card, one control. */
  const read = reading(draw());

  assert.match(read, /Income flow/);
  assert.match(read, /Where every euro came from, and where it ended up/);
  assert.match(read, /Ranked/);
  assert.match(read, /Figures/);
});

test("A FAMILY IS A COLUMN OF ITS OWN, AND EVERY ROW STILL REACHES THE EDGE", () => {
  /* Four readings to get here. khipu-private#75 drew a parent's children as peers of every
     other Category, which put a €90 Coffee in the same column as a €1,800 Rent
     and read, in the owner's words, as "not really what I had in mind". A
     Sankey node is proportional to flow, so a small family inside a large
     bucket is a few pixels however it is drawn — the answer was not a bigger
     ribbon but a column where the relationship is the geometry: the family
     gets a node, its parts flow out of that node, and the parts end at the
     same right edge as everything else. */
  const html = draw({
    period: period({
      lines: [
        { category: "Rent", categoryId: "c1", amount: 1_800, bucket: "fixed" },
        { category: "Food & drinks", categoryId: "c4", amount: 120, bucket: "variable" },
        { category: "Coffee", categoryId: "c5", amount: 90, bucket: "variable" },
        { category: "Dining out", categoryId: "c6", amount: 210, bucket: "variable" },
      ],
    }),
    categories: [
      ...categories(),
      { id: "c4", name: "Food & drinks", bucket: "variable", parentId: null, sortOrder: 4 },
      { id: "c5", name: "Coffee", bucket: "variable", parentId: "c4", sortOrder: 5 },
      { id: "c6", name: "Dining out", bucket: "variable", parentId: "c4", sortOrder: 6 },
    ],
  });
  const read = reading(html);

  assert.match(read, /Food & drinks/, "the family, as a node of its own");
  assert.match(read, /Coffee/, "and the child the owner went looking for");
  assert.match(html, /data-family="c4"/, "the parts know which node they leave");
  assert.equal(columns(html).size, 4, "the Sankey grew a column");
});

test("a part is named for the column it is drawn in, not for its whole path", () => {
  /* `Food & drinks › Coffee` beneath a node that already says `Food & drinks`
     says it twice, and the second one costs the width the name needs. */
  const html = draw({
    period: period({
      lines: [
        { category: "Food & drinks", categoryId: "c4", amount: 120, bucket: "variable" },
        { category: "Coffee", categoryId: "c5", amount: 90, bucket: "variable" },
      ],
    }),
    categories: [
      ...categories(),
      { id: "c4", name: "Food & drinks", bucket: "variable", parentId: null, sortOrder: 4 },
      { id: "c5", name: "Coffee", bucket: "variable", parentId: "c4", sortOrder: 5 },
    ],
  });
  const read = reading(html);

  assert.match(read, /Coffee/);
  assert.ok(!/Food & drinks › Coffee/.test(read), "the prefix is the node it comes out of");
});

test("and a month whose categories are all top level draws the same three columns and the same names", () => {
  /* The hard requirement, at the surface rather than in the selector: a
     database with no subcategories has to render as it did before the feature,
     not merely survive it. */
  const html = draw();
  const read = reading(html);

  assert.equal(columns(html).size, 3);
  assert.match(read, /Rent/);
  assert.match(read, /Groceries/);
  assert.match(read, /ETF/);
  assert.doesNotMatch(read, /›|\(direct\)/);
});

test("ONE-OFF ITEMS ARE OUT OF THE MONTHLY FIGURES AND SAY SO", () => {
  const read = reading(draw({
    data: data({ oneOffs: [{ label: "New boiler", amount: 4_200, periodId: "2026-07" }] }),
  }));

  assert.match(read, /One-off items/);
  assert.match(read, /Excluded from the monthly figures above — they distort a run-rate/);
  assert.match(read, /New boiler/);
});

test("a budget with a stated monthly figure is compared against the month, over-budget first", () => {
  const read = reading(draw({
    data: data({
      budgets: [
        { categoryId: "c2", category: "Groceries", monthly: 500 },
        { categoryId: "c1", category: "Rent", monthly: 1_800 },
      ],
    }),
  }));

  assert.match(read, /Budget vs actual/);
  assert.match(read, /Over-budget lines are listed first/);
  assert.match(read, /Groceries/);
});

test("WITH NOTHING IMPORTED IT SAYS WHAT MAKES A MONTH, not what to add to a fixture", () => {
  /* The copy used to say "add a `periods` array" — the right sentence for
     whoever seeded the database and the wrong one for a reader who has just
     installed this. */
  const read = reading(draw({ period: undefined, committed: [] }));

  assert.match(read, /0\s*months recorded yet/);
  assert.match(read, /built by grouping transactions into months/);
  assert.match(read, /the first import produces the first month/);
  assert.doesNotMatch(read, /`periods`/);
});

test("THE MONTH SWITCH IS WRAPPED IN A TRANSITION, or nothing tells the reader it is waiting", () => {
  /* READ OUT OF THE SOURCE, BECAUSE NO RENDER CAN SEE IT. A transition is never
     in flight during a server render, so `renderToStaticMarkup` always observes
     the resting state — the busy markup itself is tested in
     `src/components/__tests__/period-filter-pending.test.tsx`, which is handed
     `pending` as a prop. What cannot be tested that way is the WIRING: unwrap
     the push here and the picker simply never goes busy, with every assertion
     in both files still passing.

     The regression this guards is the bug it fixed. Switching month is a server
     round trip on a `force-dynamic` route, and it used to show as nothing at
     all: the control did not move, the figures did not change, and the month
     eventually switched — so a reader clicks again and lands two months from
     where they meant to. */
  const source = readFileSync("src/views/Cashflow.tsx", "utf8")
    // Comments blanked: this file argues about `router.push` in prose.
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

  const push = source.match(/router\.push\([^)]*month=[^)]*\)/);
  assert.ok(push, "Cashflow no longer pushes a ?month= navigation; this guard is asserting nothing");

  const wrapped = /start(?:Navigation|Transition)\(\s*\(\)\s*=>\s*router\.push\([^)]*month=/;
  assert.match(
    source, wrapped,
    "the ?month= push is not inside a transition, so `pending` never becomes true and the "
    + "picker cannot show that it is waiting. See PeriodFilter's `pending` prop.",
  );
  assert.match(source, /pending=\{pending\}/,
    "the transition's pending state is not passed to PeriodFilter");
});

/* PRIVACY MODE (khipu-private#369): the populated fixture, read with privacy on. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/cashflow", () => draw()));

test("PRIVACY: a period note containing an amount is blurred", (t) => {
  /* B3: rollup.ts builds the note as plain text via money(), so amounts
     inside it arrive as formatted strings. WithAmounts marks them so
     privacy mode blurs them alongside every other figure on the page. */
  privacyContract(t, "/cashflow (with note)", () =>
    draw({ period: period({ note: "€1,234 is still uncategorised. Open Transactions to fix it." }) }),
  );
});
