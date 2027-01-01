import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { all, attr, element, heroOf, mockNavigation, pageContract, privacyContract, reading, render, slotText, text } from "./render";

mockNavigation("/cashflow");

const { Cashflow } = await import("@/views/Cashflow");
const { financeSchema } = await import("@/lib/schema");
const { leftOver } = await import("@/lib/selectors");
const { money } = await import("@/lib/format");
import type { FinanceData, Period } from "@/lib/schema";
import type { Nestable } from "@/lib/category-tree";
import type { MonthRef } from "@/db/rollup";
import type { Pace } from "@/lib/cashflow-month";

/* ---------------------------------------------------------------------------
   One month, and the shares of an income that may not exist.

   THE MONTH WITH NO INCOME IS THE STATE WORTH TESTING and the one a browser
   cannot ask for. The groups state a share OF income: with none
   recorded, a savings rate is not 0% — it is a division with no denominator, and
   the honest screen says why there is none, and still states what went to assets.
   That state depends on which month the picker happens to land on, so on CI it
   never rendered and locally it rendered only if the reader had such a month.

   THE READINGS ARE ONE SECTION AND ONLY THE FIRST IS SERVER-RENDERED.
   `view` is component state, so the bars are what a fixture can see; the cords and the
   table are a click, and a click is a Playwright question. What this file can assert about
   them is that switching is offered and that the default reading is the bars, which is the
   claim about where the reader lands. The Sankey's own shape and its cap are asserted on its pure
   model (`charts/__tests__/sankey-model.test.ts`), because that is where the
   cap lives and what the drawing is handed.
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

const pace: Pace = {
  month: "2026-08", label: "August 2026", day: 10, daysInMonth: 31,
  soFar: 656, typical: 1_166, projected: 2_033.6,
};

const draw = (opts: {
  data?: FinanceData;
  period?: Period | undefined;
  categories?: Nestable[];
  pace?: Pace;
  months?: MonthRef[];
  closedThrough?: string | undefined;
} = {}) => render(
  <Cashflow
    data={opts.data ?? data()}
    months={opts.months ?? months()}
    closedThrough={"closedThrough" in opts ? opts.closedThrough : "2026-07"}
    period={"period" in opts ? opts.period : period()}
    categories={opts.categories ?? categories()}
    pace={opts.pace}
  />,
);

/** The month's groups, by key, each as its markup. */
const groups = (html: string): Map<string, string> => new Map(
  all(html, "money-group").map((c) => [attr(c, "data-group")!, c] as const),
);
const figure = (group: string) => slotText(group, "group-total");
/** A group's rows, name and amount. */
const rowsOf = (group: string) => slotText(group, "ranked-bars") ?? "";

test("THE PAGE CONTRACT: with a month and with none", () => {
  pageContract(draw(), "/cashflow");
  pageContract(draw({ pace }), "/cashflow, with the month running as a line");
  pageContract(draw({ period: undefined }), "/cashflow, nothing imported");
});

test("THE HERO IS WHAT THE MONTH LEFT OVER, and its sentence is the subtraction", () => {
  /* The page opened on net income with the surplus as its delta, while the Overview and the
     Trend tab opened on Left over: three pages about one subtraction and two ends of it in
     64px (ADR-0048). */
  const html = draw();
  const hero = heroOf(html);
  assert.ok(hero);

  assert.equal(hero.value, "€2,400", "6,000 in, less 1,800 and 600 spent, less 1,200 invested");
  assert.match(slotText(html, "page-hero") ?? "", /Left over in July 2026/);
  assert.match(slotText(html, "hero-meta") ?? "", /€6,000 came in\. You spent €2,400 and invested €1,200/);
});

test("THE HERO AND THE LEFT OVER GROUP ARE ONE FIGURE, in every kind of month", () => {
  /* Both read `leftOver` (#113 review): the hero used to read `bucketTotals`' own
     subtraction, a second function for a figure the glossary names once. */
  for (const p of [
    period(),
    period({ netIncome: 2_000, lines: [{ category: "Rent", categoryId: "c1", amount: 3_000, bucket: "fixed" }] }),
    period({ netIncome: 0, income: [], lines: [{ category: "ETF", categoryId: "c3", amount: 500, bucket: "invest" }] }),
  ]) {
    const html = draw({ period: p });
    const left = figure(groups(html).get("surplus")!);
    assert.ok(left, "the Left over group states a figure");
    assert.equal(heroOf(html)?.value, left);
  }
});

test("a month that spent more than it earned says it was paid from reserves", () => {
  const html = draw({
    data: data(), period: period({
      netIncome: 2_000,
      lines: [{ category: "Rent", categoryId: "c1", amount: 3_000, bucket: "fixed" }],
    }),
  });

  assert.equal(heroOf(html)?.value, money(-1_000, "EUR"));
  assert.match(text(groups(html).get("surplus")!), /More went out than came in, so it was paid from what you already had/);
});

test("A MONTH WITH NO INCOME STATES NO SHARE OF IT, and still says what went to assets", () => {
  /* A savings rate of 0% is a claim about a month that has not been paid. */
  const html = draw({
    period: period({
      netIncome: 0, income: [],
      lines: [
        { category: "Rent", categoryId: "c1", amount: 1_800, bucket: "fixed" },
        { category: "Groceries", categoryId: "c2", amount: 200, bucket: "variable" },
        { category: "ETF", categoryId: "c3", amount: 400, bucket: "invest" },
      ],
    }),
  });
  const byKey = groups(html);
  for (const key of ["fixed", "variable", "invest"]) {
    const said = text(byKey.get(key)!);
    assert.match(said, /No income recorded this month, so there is no share of it to take/, key);
    assert.doesNotMatch(said, /%/, `${key}: a share of nothing`);
  }
  assert.equal(figure(byKey.get("invest")!), "€400");

  /* AND NO BAND LABEL EITHER. "Below target" is a judgement that cannot be made
     from a month that has not been paid. */
  assert.doesNotMatch(reading(html), /below target|on target|near target/i);
});

test("a month with income states each group's share, and judges the invested one", () => {
  const byKey = groups(draw());

  assert.match(text(byKey.get("fixed")!), /30% of income/);
  assert.match(text(byKey.get("variable")!), /10% of income/);
  assert.match(text(byKey.get("invest")!), /20% of income\s*, on target/);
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

test("THE HERO FIGURE IS NOT TABULAR, because a lone figure has no column", () => {
  const tag = draw().match(/<[a-z]+[^>]*data-slot="hero-value"[^>]*>/)?.[0] ?? "";
  assert.ok(tag, "the hero figure rendered");
  assert.doesNotMatch(tag, /\btnum\b/);
});

test("THE HERO NOTE IS SET IN THE SANS, because it is a sentence with amounts in it", () => {
  /* Mono is for an identifier a reader copies, never prose and never an amount (ADR-0048).
     This note was a list of three amounts set in DM Mono. */
  const html = draw();
  const tag = html.match(/<[a-z]+[^>]*data-slot="hero-meta"[^>]*>/)?.[0] ?? "";
  assert.ok(tag, "the hero carries a note");
  assert.doesNotMatch(tag, /font-mono/);
});

test("THE MARKER BESIDE THE PICKER IS 'NOT CLOSED YET', and a Closed month never wears it", () => {
  /* It said "partial" on the last Closed month. `coverage` is "partial" for every
     month with no hand-built aggregate behind it, which for a reader who imports is
     every month, so the marker was on the very month the page had just chosen as
     complete. The picker now asks the one definition of closed (`baseline()`'s
     `closedThrough`), as the trend chart's hatching already did. */
  const everyMonthPartial = months().map((m) => ({ ...m, coverage: "partial" as const }));
  const closed = draw({ months: everyMonthPartial, closedThrough: "2026-07" });
  assert.doesNotMatch(text(element(closed, 'data-slot="page-hero"') ?? ""), /partial|not closed yet/i,
    "a Closed month is marked partial because of how it was built, not because it is short");

  const open = draw({ months: everyMonthPartial, closedThrough: "2026-06" });
  assert.match(text(element(open, 'data-slot="page-hero"') ?? ""), /not closed yet/i,
    "the month after the last Closed one says what is wrong with it");
  assert.doesNotMatch(open, /partial/i, "the old word is gone, it named nothing");

  const none = draw({ months: everyMonthPartial, closedThrough: undefined });
  assert.match(text(element(none, 'data-slot="page-hero"') ?? ""), /not closed yet/i,
    "with no Closed month at all, none is closed");
});

test("THE COVERAGE NOTE WARNS ONLY ABOUT A MONTH THAT IS NOT CLOSED", () => {
  /* On the last Closed month it said "amex + bunq + ... (live)" in the warning colour: a
     list of where the figures came from, flagged as a fault because `coverage` is
     "partial" for every imported month. */
  const note = period({ coverage: "partial", coverageNote: "bunq (live)" });
  const warns = (html: string) => all(html, "callout").some((c) => /bunq \(live\)/.test(c) && attr(c, "data-variant") === "warn");
  assert.equal(warns(draw({ period: note, closedThrough: "2026-07" })), false);
  assert.equal(warns(draw({ period: note, closedThrough: "2026-06" })), true);
});

test("the reader lands on the bars, and the cords are offered as the second reading", () => {
  /* Three cards of the same numbers drawn three ways, and the exact figures were
     in the one that was collapsed. One card, one control; and the first reading
     is the one that needs no tracing of ribbons (#117). */
  const read = reading(draw());

  assert.match(read, /Where July went/);
  assert.match(read, /Bars/);
  assert.match(read, /Cords/);
  assert.match(read, /Table/);
  assert.equal(all(draw(), "group-bars").length, 1);
  assert.equal(all(draw(), "sankey-nodes").length, 0, "the Sankey drew before anyone asked for it");
});

test("FOUR GROUPS: fixed, day-to-day, invested and left over, each with its total and its rows", () => {
  const byKey = groups(draw());

  assert.deepEqual([...byKey.keys()], ["fixed", "variable", "invest", "surplus"], "the order the cords and the columns are drawn in");
  assert.equal(figure(byKey.get("fixed")!), "€1,800");
  assert.equal(figure(byKey.get("variable")!), "€600");
  assert.equal(figure(byKey.get("invest")!), "€1,200");
  assert.equal(figure(byKey.get("surplus")!), "€2,400", "6,000 in, less 1,800, 600 and 1,200");
  assert.match(rowsOf(byKey.get("fixed")!), /Rent.*€1,800/);
  assert.match(rowsOf(byKey.get("variable")!), /Groceries.*€600/);
});

test("ONE SCALE ACROSS THE GROUPS, so rent and groceries can be compared", () => {
  /* A scale of its own for each group would draw the largest day-to-day line as long as the
     rent. Left over is the longest line here, so it is the full length. */
  const byKey = groups(draw());
  const width = (key: string) => Number(/data-slot="bar"[^>]*style="width:([\d.]+)%/.exec(byKey.get(key)!)?.[1]);
  assert.equal(width("surplus"), 100);
  assert.equal(width("fixed"), 75);
  assert.equal(width("variable"), 25);
});

test("LEFT OVER ON THE CARD IS THE FIGURE THE OVERVIEW LEADS WITH, for the same month", () => {
  /* One function, `leftOver`, for both surfaces (#105, #117): two that each
     subtracted for themselves would one day print two figures under one name.
     The Overview's window is a set of Closed months; this one is a single month,
     so the Overview's perMonth for that window is this group's figure. */
  const html = draw();
  const expected = leftOver({ months: 1, moneyIn: 6_000, spent: 1_800 + 600, invested: 1_200 });
  assert.equal(expected.kind, "known");
  assert.equal(figure(groups(html).get("surplus")!), money(expected.kind === "known" ? expected.perMonth : NaN, "EUR"));
});

test("NO 'UNALLOCATED SURPLUS' REMAINS, in any reading of the card", () => {
  const html = draw();
  assert.doesNotMatch(reading(html), /Unallocated surplus/i);
  assert.doesNotMatch(readFileSync("src/views/Cashflow.tsx", "utf8"), /Unallocated surplus/i);
});

test("A MONTH THAT SPENT MORE THAN IT EARNED KEEPS ITS NEGATIVE, and draws no left over bar", () => {
  /* Never clamped (docs/concepts/design.md): investing larger than what remained
     was paid from money already held, and a floor would hide it. */
  const html = draw({
    period: period({
      netIncome: 2_000, income: [{ source: "Salary", amount: 2_000 }],
      lines: [{ category: "Rent", categoryId: "c1", amount: 3_000, bucket: "fixed" }],
    }),
  });
  const left = groups(html).get("surplus")!;
  assert.equal(figure(left), money(-1_000, "EUR"));
  assert.equal(all(left, "bar").length, 0, "a negative has no length");
});

test("WHO PAID IS NAMED WHEN THERE ARE SEVERAL, one entry per source", () => {
  const two = slotText(draw({
    period: period({
      netIncome: 6_000, income: [{ source: "Salary", amount: 4_500 }, { source: "Rental income", amount: 1_500 }],
    }),
  }), "income-sources") ?? "";
  assert.match(two, /Came in from Salary €4,500 and Rental income €1,500/);

  assert.equal(slotText(draw(), "income-sources"), null, "one payer is the total again");
});

test("A CATEGORY'S CHILDREN ARE ROWS IN ITS BUCKET'S GROUP, named by path, and they still add up", () => {
  /* A flat list is the one place the path earns its place: nothing beside the
     row names the parent. The Sankey draws the same split as a node (its model
     asserts that); here it is a list, and the list must still sum to the total
     the group states. */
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
  const group = groups(html).get("variable")!;
  const rows = rowsOf(group);

  assert.equal(figure(group), "€420");
  assert.match(rows, /Food & drinks › Coffee.*€90/);
  assert.match(rows, /Food & drinks › Dining out.*€210/);
  assert.match(rows, /Food & drinks \(direct\).*€120/);
});

test("a month whose categories are all top level lists the same plain names", () => {
  /* The hard requirement, at the surface rather than in the selector: a
     database with no subcategories has to render as it did before the feature,
     not merely survive it. */
  const html = draw();
  const read = reading(html);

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
  assert.match(read, /Left out of the figures above, because they would distort a run-rate/);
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

  assert.match(read, /1 of 2 budgets went over/, "Groceries at 600 of 500; Rent at its cap is not over");
  assert.match(read, /those over it first/);
  const section = read.slice(read.indexOf("budgets went over"));
  assert.ok(section.indexOf("Groceries") < section.indexOf("Rent"), "the one over is not first");
});

test("WITH NOTHING IMPORTED IT SAYS WHAT MAKES A MONTH, not what to add to a fixture", () => {
  /* The copy used to say "add a `periods` array" — the right sentence for
     whoever seeded the database and the wrong one for a reader who has just
     installed this. */
  const read = reading(draw({ period: undefined }));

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

/* ---------------------------------------------------------------------------
   THE MONTH IN PROGRESS IS ONE LINE (ADR-0038, #106). The page opens on the last closed month,
   so this line is how the running one stays a click away; it is also what the figure above it is
   NOT, which is why the two shapes are asserted.
--------------------------------------------------------------------------- */

test("THE PACE LINE STATES THE RUNNING MONTH AND LINKS TO IT", () => {
  const html = draw({ pace });
  const read = reading(html);

  assert.match(read, /August 2026 so far: €656\s*of day-to-day spending by day 10/);
  assert.match(read, /on course for €2,034\s*against a typical €1,166/);
  assert.match(html, /<a [^>]*href="\/cashflow\?month=2026-08"[^>]*>Open August 2026<\/a>/,
    "the line does not link to the month in progress");
});

test("EARLY IN THE MONTH THE LINE SAYS WHAT WAS SPENT AND DOES NOT EXTRAPOLATE", () => {
  const { projected: _p, ...early } = pace;
  const read = reading(draw({ pace: { ...early, day: 3 } }));

  assert.match(read, /by day 3, too early to project the month/);
  assert.doesNotMatch(read, /on course for/);
});

test("with no typical month the line projects without comparing", () => {
  const { typical: _t, ...bare } = pace;
  const read = reading(draw({ pace: bare }));

  assert.match(read, /on course for €2,034/);
  assert.doesNotMatch(read, /against a typical/);
});

test("with no month running there is no pace line", () => {
  assert.doesNotMatch(reading(draw()), /so far:|Open August/);
});

test("VIEWING THE RUNNING MONTH SAYS IT IS PART OF ONE, and does not link to itself", () => {
  /* A reader who arrives by URL, or by the pace line, must not take three days of spending for a month. */
  const html = draw({ pace: { ...pace, month: "2026-07", label: "July 2026" } });
  const read = reading(html);

  assert.match(read, /July 2026 is still running, day 10 of 31/);
  assert.match(read, /not a month's yet/);
  assert.doesNotMatch(html, /Open July 2026/);
});

test("THE COMMITTED OUTLOOK IS NOT ON THE MONTH TAB: it is the Committed tab's", () => {
  assert.doesNotMatch(reading(draw()), /already committed/);
});
