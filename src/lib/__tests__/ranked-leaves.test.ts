import assert from "node:assert/strict";
import { test } from "node:test";
import { bucketTotals, monthlyBars, rankedLines } from "@/lib/selectors";
import { SPEND_BUCKETS, periodSchema } from "@/lib/schema";
import type { Nestable } from "@/lib/category-tree";
import type { Period, SpendBucket } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   What the ranked list and the monthly bars are made of, once a Category can
   have children.

   khipu-private#76, and it is khipu-private#75 applied to two more surfaces: a Category with children is
   listed AS its children, one without is listed as itself. The ranked column is
   a flat list a reader adds down, so the rule that matters is that it never
   holds both a parent and that parent's own child — the second would be inside
   the first and the column would total more than the month did.

   THE ASSERTION THIS FILE EXISTS FOR IS THAT EACH ROW'S SHARE STILL SUMS TO THE
   SAME WHOLE. `rankedLines` divides by `bucketTotals(period).spend`, and every
   figure on the Figures table — the per-bucket subtotals, the `% spend` column,
   the `Total spend` row — is that same array regrouped. A substitution that
   dropped a row, or emitted one twice under two names, would leave a table
   whose bucket subtotals no longer add to its own total, and nothing in the
   component checks that. So every case below re-checks the sum, and
   `bucketTotals` is the independent second opinion: it never looks at the tree.

   AND THE MONTHLY BARS ARE HERE TOO, because they are the surface with no rows
   at all. `monthlyBars` adds `l.amount` into `t[l.bucket]` and is entirely
   tree-agnostic, which is CORRECT — the rollup emits one line per Category a
   Transaction was actually filed on, so a parent line carries only what was
   filed directly on it. It stops being correct the moment anything upstream
   emits a rolled-up parent beside its children, and a stacked bar cannot show
   that: it just gets taller. The figures in those tests are therefore written
   out rather than derived from the fixture, so the failure is a red test.

   A DATABASE WITH NO SUBCATEGORIES IS ASSERTED TO BE UNTOUCHED, because that is
   almost every database.
--------------------------------------------------------------------------- */

/** `Food & drinks` with two children, beside three Categories that have none. */
const tree: Nestable[] = [
  { id: "food", name: "Food & drinks", bucket: "variable", parentId: null, sortOrder: 1 },
  { id: "coffee", name: "Coffee", bucket: "variable", parentId: "food", sortOrder: 2 },
  { id: "dining", name: "Dining out", bucket: "variable", parentId: "food", sortOrder: 3 },
  { id: "rent", name: "Rent", bucket: "fixed", parentId: null, sortOrder: 4 },
  { id: "etf", name: "ETF", bucket: "invest", parentId: null, sortOrder: 5 },
];

/** The same list as a database that has never used the feature. */
const flat: Nestable[] = tree
  .filter((c) => c.parentId === null)
  .concat(
    tree
      .filter((c) => c.parentId !== null)
      .map((c) => ({ ...c, parentId: null })),
  );

type Line = { category: string; categoryId?: string; amount: number; bucket: SpendBucket };

const period = (lines: Line[], over: Record<string, unknown> = {}): Period =>
  periodSchema.parse({ id: "2026-07", label: "July 2026", netIncome: 6_000, lines, ...over });

/**
 * A month with spend on a parent AND on both its children.
 *
 * The parent's €120 is the interesting row: those are Transactions filed on
 * `Food & drinks` itself rather than on `Coffee` or `Dining out`, and they have
 * no child to be listed as. Variable is 120 + 90 + 210 = 420, and every monthly
 * bar assertion below is written against that number rather than recomputed.
 */
const july = () => period([
  { category: "Rent", categoryId: "rent", amount: 1_800, bucket: "fixed" },
  { category: "Food & drinks", categoryId: "food", amount: 120, bucket: "variable" },
  { category: "Coffee", categoryId: "coffee", amount: 90, bucket: "variable" },
  { category: "Dining out", categoryId: "dining", amount: 210, bucket: "variable" },
  { category: "ETF", categoryId: "etf", amount: 1_200, bucket: "invest" },
]);

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * The whole the column is a share of, checked three ways.
 *
 * Per bucket because the Figures table prints a subtotal per bucket, over
 * everything because it prints `Total spend`, and over the shares themselves
 * because it prints a `% spend` column that a reader will add down.
 */
const assertShares = (rows: ReturnType<typeof rankedLines>, p: Period, where: string) => {
  const totals = bucketTotals(p);
  for (const b of SPEND_BUCKETS) {
    const sum = rows.filter((r) => r.bucket === b).reduce((s, r) => s + r.amount, 0);
    assert.equal(
      cents(sum), cents(totals[b]),
      `${where}: the ${b} rows add up to ${sum}, and the subtotal above them is ${totals[b]}`,
    );
  }
  assert.equal(
    cents(rows.reduce((s, r) => s + r.amount, 0)), cents(totals.spend),
    `${where}: the rows no longer add up to Total spend`,
  );
  assert.equal(
    cents(rows.reduce((s, r) => s + r.share, 0)), 100,
    `${where}: the % spend column no longer adds to 100`,
  );
};

test("A DATABASE WITH NO SUBCATEGORIES RANKS EXACTLY WHAT IT RANKED BEFORE", () => {
  /* The hard requirement of the whole feature. Two ways to have no
     subcategories — the tree is empty because nothing has been imported yet,
     and the tree is populated but nobody has nested anything — and both have to
     produce the rows the list drew before khipu-private#71 landed, in the same order and
     under the names the lines arrived with. */
  const p = july();
  const plain = ["Rent", "ETF", "Dining out", "Food & drinks", "Coffee"];

  const cases: Array<[string, Nestable[]]> = [["no categories at all", []], ["a flat list", flat]];
  for (const [where, cats] of cases) {
    const rows = rankedLines(p, cats);
    assert.deepEqual(rows.map((r) => r.label), plain, `${where}: the ranking changed`);
    assert.deepEqual(
      rows.map((r) => r.label), rows.map((r) => r.category),
      `${where}: a label diverged from the name the line arrived with`,
    );
    assertShares(rows, p, where);
  }
});

test("a Category with children is ranked as its children, not as itself", () => {
  /* A column holding both `Food & drinks` and its own `Coffee` is one a reader
     adding down would count twice, so the parent is never a row in its own
     right — only the spend filed directly on it is. */
  const labels = rankedLines(july(), tree).map((r) => r.label);

  assert.ok(labels.includes("Food & drinks › Coffee"), labels.join(", "));
  assert.ok(labels.includes("Food & drinks › Dining out"), labels.join(", "));
  assert.ok(!labels.includes("Food & drinks"), "the parent is still ranked as a row of its own");
});

test("NO ROW IS A PARENT SITTING BESIDE ITS OWN CHILD", () => {
  /* The rule stated structurally rather than by example, so it also holds for a
     tree this file never wrote down: no row may carry the bare name of a
     Category that has children. `(direct)` is not that name, deliberately —
     beside its own children the bare name reads as the family total. */
  const parents = new Set(
    tree.filter((c) => tree.some((k) => k.parentId === c.id)).map((c) => c.name),
  );

  for (const r of rankedLines(july(), tree)) {
    assert.ok(!parents.has(r.label), `${r.label} is a parent ranked beside its own children`);
  }
});

test("A PARENT'S OWN TRANSACTIONS KEEP THEIR ROW, AND SAY THAT IS WHAT THEY ARE", () => {
  /* €120 filed on `Food & drinks` rather than on either child. Dropping it is
     the failure this file guards: it is the one row a substitution built from
     `childrenOf` alone would lose, and losing it takes €120 out of the variable
     subtotal, out of `Total spend`, and out of every share on the table. */
  const rows = rankedLines(july(), tree);
  const direct = rows.find((r) => r.label === "Food & drinks (direct)");

  assert.ok(direct, `no direct row in ${rows.map((r) => r.label).join(", ")}`);
  assert.equal(direct.amount, 120);
  assert.notEqual(direct.label, "Food & drinks", "a reader cannot tell it from the family total");
});

test("THE SHARES ARE THE SAME SHARES, WHATEVER THE SUBSTITUTION DID TO THE NAMES", () => {
  /* khipu-private#76 renames rows; it must not move a euro between them. Nesting the tree
     and leaving it flat are compared row for row, which says the amounts, the
     order and the percentages are untouched and only the labels differ — a
     sharper statement than "they both add to 100". */
  const p = july();
  const nested = rankedLines(p, tree);
  const before = rankedLines(p, flat);

  assert.deepEqual(
    nested.map(({ label: _label, ...rest }) => rest),
    before.map(({ label: _label, ...rest }) => rest),
    "the substitution moved money between rows",
  );
  /* AND THE COUNT IS THE SAME COUNT, because three things print it: the card's
     description says "All N lines at full detail", `RankedBars` draws one bar
     per row and the Figures table draws one row per row. A substitution that
     split a parent into rows of its own would leave the sentence disagreeing
     with the list underneath it. */
  assert.equal(nested.length, p.lines.length, "a row appeared or vanished");
  assertShares(nested, p, "a month with one nested parent");
});

test("two Categories of the same name under different parents stay two rows", () => {
  /* `RankedBars` keys its rows by `label`, so identical labels do not merely
     look alike — React collapses them into one bar and the money on the second
     one vanishes off the chart. `pathLabel` is what keeps them apart, and this
     asserts the labels are distinct rather than merely correct. */
  const twins: Nestable[] = [
    { id: "food", name: "Food & drinks", bucket: "variable", parentId: null, sortOrder: 1 },
    { id: "food-coffee", name: "Coffee", bucket: "variable", parentId: "food", sortOrder: 2 },
    { id: "travel", name: "Travel", bucket: "variable", parentId: null, sortOrder: 3 },
    { id: "travel-coffee", name: "Coffee", bucket: "variable", parentId: "travel", sortOrder: 4 },
  ];
  const p = period([
    { category: "Coffee", categoryId: "food-coffee", amount: 90, bucket: "variable" },
    { category: "Coffee", categoryId: "travel-coffee", amount: 40, bucket: "variable" },
  ]);
  const labels = rankedLines(p, twins).map((r) => r.label);

  assert.deepEqual(labels, ["Food & drinks › Coffee", "Travel › Coffee"]);
  assert.equal(new Set(labels).size, labels.length, "two rows share a key and become one bar");
  assertShares(rankedLines(p, twins), p, "two children of the same name");
});

test("A RECONSTRUCTED LINE HAS NO ID TO RESOLVE AND KEEPS THE NAME IT WAS TYPED WITH", () => {
  /* `period_lines` stores a Category as free text off a paper statement and has
     no id column at all, and `Uncategorised` is synthesised by the rollup and is
     not a Category at all. What this owes them is to leave them exactly as they
     are rather than drop them: a dropped row is money missing from a subtotal
     that still claims to be the bucket. */
  const p = period([
    { category: "Rent", amount: 1_800, bucket: "fixed" },
    { category: "Coffee", amount: 90, bucket: "variable" },
    { category: "Uncategorised", amount: 30, bucket: "variable" },
    { category: "Gone", categoryId: "deleted", amount: 75, bucket: "variable" },
  ]);

  assert.deepEqual(
    rankedLines(p, tree).map((r) => r.label),
    ["Rent", "Coffee", "Gone", "Uncategorised"],
  );
  assertShares(rankedLines(p, tree), p, "a hand-reconstructed month");
});

test("a month with no spend at all quotes no share rather than dividing by nothing", () => {
  /* `spend` is the denominator of every percentage on the table. Zero of it is
     not "0% each", it is a division with no denominator — the existing guard
     returns 0, and the substitution must not have introduced a NaN alongside
     it. */
  const p = period([{ category: "Refund", categoryId: "food", amount: 0, bucket: "variable" }]);

  assert.deepEqual(rankedLines(p, tree).map((r) => r.share), [0]);
});

/* ------------------------------ monthly bars ------------------------------ */

test("THE MONTHLY BARS COUNT A NESTED MONTH ONCE, NOT ONCE PER LEVEL", () => {
  /* THE FIGURES BELOW ARE WRITTEN OUT ON PURPOSE. `monthlyBars` sums
     `t[l.bucket] += l.amount` and never asks the tree anything, which is right
     only because the rollup emits one line per Category a Transaction was
     actually filed on — `Food & drinks` carries its own €120 and not its
     children's €300. Emit a rolled-up parent beside its children upstream and
     this bar silently becomes 720 tall instead of 420, which on a stacked chart
     with no rows to add down reads as a heavier month rather than as a bug.
     Deriving the expectation from the same fixture would move with the defect;
     these constants do not. */
  const [bar] = monthlyBars([july()]);

  assert.ok(bar);
  assert.equal(bar.variable, 420, "120 filed on the parent, 90 and 210 on its children");
  assert.equal(bar.fixed, 1_800);
  assert.equal(bar.invest, 1_200);
  assert.equal(bar.income, 6_000);
});

test("and the bars and the ranked list are the same month, added up twice", () => {
  /* The two surfaces khipu-private#76 changes, tied to each other so they cannot drift: the
     bar is the height of a bucket and the ranked rows are what is inside it. A
     substitution that duplicated a row would show up here as a column that no
     longer fits its own bar. */
  const p = july();
  const [bar] = monthlyBars([p]);
  const rows = rankedLines(p, tree);

  assert.ok(bar);
  for (const b of SPEND_BUCKETS) {
    const sum = rows.filter((r) => r.bucket === b).reduce((s, r) => s + r.amount, 0);
    assert.equal(cents(sum), cents(bar[b]), `the ${b} rows do not add up to the ${b} bar`);
    assert.equal(cents(bar[b]), cents(bucketTotals(p)[b]), `the ${b} bar is not the ${b} bucket`);
  }
});

test("a month with no subcategories draws the bar it drew before", () => {
  /* The hard requirement again, on the surface that cannot show the difference:
     the bars are bucket sums, so nesting must be invisible to them rather than
     merely harmless. Same month, same three heights, whichever tree it is read
     against — and `monthlyBars` takes no tree at all, which is the point. */
  const p = period([
    { category: "Rent", categoryId: "rent", amount: 1_800, bucket: "fixed" },
    { category: "Coffee", categoryId: "coffee", amount: 90, bucket: "variable" },
    { category: "ETF", categoryId: "etf", amount: 1_200, bucket: "invest" },
  ]);
  const [bar] = monthlyBars([p]);

  assert.deepEqual(
    bar && { fixed: bar.fixed, invest: bar.invest, variable: bar.variable },
    { fixed: 1_800, invest: 1_200, variable: 90 },
  );
});

test("THE BARS ARE THE REAL MONTHS, OLDEST FIRST, AND THE LAST SIX OF THEM", () => {
  /* Moved out of `signals.ts` unchanged, so the selection rules are asserted
     here rather than only inside a function that needs a database to call. The
     "average" pseudo-period would sit in the middle of a time axis and mean
     nothing there, and an id that is not `YYYY-MM` has no position on one. */
  const one = (id: string, over: Record<string, unknown> = {}) => period(
    [{ category: "Rent", categoryId: "rent", amount: 100, bucket: "fixed" as const }],
    { id, label: id, ...over },
  );
  const bars = monthlyBars([
    one("average", { derived: true }),
    one("2026-05"),
    one("2026-01"),
    one("2026-02"),
    one("2026-03"),
    one("2026-04"),
    one("2026-06", { coverage: "partial" }),
    one("2025-12"),
  ]);

  assert.deepEqual(
    bars.map((b) => b.month),
    ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"],
    "the window is the last six real months, oldest first",
  );
  assert.equal(bars.at(-1)?.partial, true, "a part-spent month is drawn as one");
  assert.equal(bars[0]?.partial, false);
});

test("a month whose income is zero carries no income marker rather than a line on the floor", () => {
  /* `MonthlyBars` draws the marker at `income / peak`, so a zero would put a
     rule along the axis that reads as an income of nothing having been
     measured. Undefined is the honest answer, and the component already tests
     for it. */
  const [bar] = monthlyBars([period(
    [{ category: "Rent", categoryId: "rent", amount: 100, bucket: "fixed" }],
    { netIncome: 0 },
  )]);

  assert.equal(bar?.income, undefined);
});
