import assert from "node:assert/strict";
import { test } from "node:test";
import { bucketTotals, foldedLeaves, leafName } from "@/lib/selectors";
import { SPEND_BUCKETS, periodSchema } from "@/lib/schema";
import type { Nestable } from "@/lib/category-tree";
import type { Period, SpendBucket } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   What the Sankey's right-hand column is made of, once a Category can have
   children.

   khipu-private#75: a Category with children is drawn AS its children, one without is drawn
   as itself. Same three columns, same fold, finer detail only where somebody
   asked for it by creating a Subcategory.

   THE ASSERTION THIS FILE EXISTS FOR IS THAT THE FOLD STILL SUMS. `Sankey`
   derives ONE px-per-euro scale from `group.total` and then draws each leaf at
   `leaf.amount * scale`; nothing anywhere checks that the leaves add up to the
   total they are drawn inside. A substitution that dropped a parent's own spend
   — which is exactly what the first, speculative `leavesFor` did — would not
   throw and would not blank the chart. It would draw a bucket whose ribbons no
   longer fill their node, which reads as a rendering quirk rather than as
   missing money. So every case below re-checks the sum, and `bucketTotals` is
   the independent second opinion: it never looks at the tree at all.

   AND A DATABASE WITH NO SUBCATEGORIES IS ASSERTED TO BE UNTOUCHED, because
   that is almost every database. Most Categories will never have a child, and
   the substitution has to be invisible to them rather than merely harmless.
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

const period = (lines: Line[]): Period =>
  periodSchema.parse({ id: "2026-07", label: "July 2026", netIncome: 6_000, lines });

/**
 * A month with spend on a parent AND on both its children.
 *
 * The parent's €120 is the interesting row: those are Transactions filed on
 * `Food & drinks` itself rather than on `Coffee` or `Dining out`, and they have
 * no child to be drawn as.
 */
const july = () => period([
  { category: "Rent", categoryId: "rent", amount: 1_800, bucket: "fixed" },
  { category: "Food & drinks", categoryId: "food", amount: 120, bucket: "variable" },
  { category: "Coffee", categoryId: "coffee", amount: 90, bucket: "variable" },
  { category: "Dining out", categoryId: "dining", amount: 210, bucket: "variable" },
  { category: "ETF", categoryId: "etf", amount: 1_200, bucket: "invest" },
]);

const names = (leaves: Record<string, { name: string; amount: number }[]>, b: string) =>
  (leaves[b] ?? []).map((l) => l.name);

/** Every bucket's leaves against the total the chart will scale them by. */
const assertFolds = (p: Period, cats: Nestable[], where: string) => {
  const leaves = foldedLeaves(p, cats);
  const totals = bucketTotals(p);
  for (const b of SPEND_BUCKETS) {
    const sum = (leaves[b] ?? []).reduce((s, l) => s + l.amount, 0);
    assert.equal(
      Math.round(sum * 100) / 100, Math.round(totals[b] * 100) / 100,
      `${where}: the ${b} leaves add up to ${sum}, and the bucket they are drawn inside is ${totals[b]}`,
    );
  }
};

test("A CATEGORY WITH NO CHILDREN RENDERS EXACTLY AS IT DOES TODAY", () => {
  /* The hard requirement of the whole feature. Two ways to have no
     subcategories — the tree is empty because nothing has been imported yet,
     and the tree is populated but nobody has nested anything — and both have to
     produce the byte-identical leaves the chart drew before khipu-private#71 landed. */
  const p = july();
  const plain = { fixed: ["Rent"], invest: ["ETF"], variable: ["Dining out", "Food & drinks", "Coffee"] };

  const cases: Array<[string, Nestable[]]> = [["no categories at all", []], ["a flat list", flat]];
  for (const [where, cats] of cases) {
    const leaves = foldedLeaves(p, cats);
    for (const b of SPEND_BUCKETS) {
      assert.deepEqual(names(leaves, b), plain[b], `${where}: ${b} changed`);
    }
    assertFolds(p, cats, where);
  }
});

test("A CATEGORY WITH CHILDREN CONTRIBUTES ITS CHILDREN, NOT ITSELF", () => {
  /* khipu-private#75's criterion, and it took four readings to land: the parent is
     represented BY its children rather than beside them as a peer. What
     changed on the way is WHERE they are drawn — a column of their own,
     rather than more rows in the one `foldedLeaves` exists to shorten. */
  const out = foldedLeaves(july(), tree);

  assert.ok(names(out, "variable").includes("Food & drinks › Coffee"));
  assert.ok(names(out, "variable").includes("Food & drinks › Dining out"));
  assert.ok(!names(out, "variable").includes("Food & drinks"),
    "the bare parent is not a peer of its own children");
});

test("A PARENT'S OWN TRANSACTIONS ARE STILL DRAWN, AND SAY THAT IS WHAT THEY ARE", () => {
  /* The €120 filed on `Food & drinks` itself. It is a leaf of its own, and it
     says `(direct)` so it cannot be read as the area's total — which is what
     the same two words would mean without the children beside them. */
  const out = foldedLeaves(july(), tree);
  const direct = out.variable?.find((l) => l.name === "Food & drinks (direct)");

  assert.ok(direct, names(out, "variable").join(", "));
  assert.equal(direct.amount, 120);
  assertFolds(july(), tree, "a parent with direct spend of its own");
});

test("THE FOLD STILL SUMS, whatever the substitution did to the names", () => {
  /* The chart derives one px-per-euro scale from the bucket total and draws
     each leaf against it. A mismatch misdraws rather than throws. */
  assertFolds(july(), tree, "a month with one nested parent");
});

test("and it still sums when the tail is long enough to fold", () => {
  const many = period([
    { category: "Food & drinks", categoryId: "food", amount: 120, bucket: "variable" },
    { category: "Coffee", categoryId: "coffee", amount: 90, bucket: "variable" },
    { category: "Dining out", categoryId: "dining", amount: 210, bucket: "variable" },
    ...Array.from({ length: 6 }, (_, i) => ({
      category: `Sundry ${i + 1}`, amount: 60 - i * 5, bucket: "variable" as const,
    })),
  ]);

  assertFolds(many, tree, "a folded month");
  const leaves = foldedLeaves(many, tree).variable ?? [];

  /* `keep` COUNTS FAMILIES, so the column can be longer than it — six families
     drawn, one of them three parts. That is the price of never separating a
     child from its parent, and it is bounded by how many Subcategories a drawn
     family has. */
  assert.ok(leaves.find((l) => l.name.startsWith("Other")), leaves.map((l) => l.name).join(", "));
  assert.equal(leaves.length, 9, "six families, one of them three parts, plus Other");
});

test("THE `Other (n)` COUNT IS RIBBONS UNSEEN, not families", () => {
  /* A family that folds hides all of its parts, and the count says so. Telling
     a reader "1" when three ribbons went would understate what is behind the
     word by exactly the thing the tree added. */
  const many = period([
    ...Array.from({ length: 6 }, (_, i) => ({
      category: `Sundry ${i + 1}`, amount: 900 - i * 10, bucket: "variable" as const,
    })),
    { category: "Food & drinks", categoryId: "food", amount: 5, bucket: "variable" },
    { category: "Coffee", categoryId: "coffee", amount: 4, bucket: "variable" },
    { category: "Dining out", categoryId: "dining", amount: 3, bucket: "variable" },
  ]);

  const leaves = foldedLeaves(many, tree).variable ?? [];

  assert.equal(leaves.at(-1)?.name, "Other variable (3)");
  assert.equal(leaves.at(-1)?.amount, 12);
  assertFolds(many, tree, "a whole family folded");
});

test("a leaf names itself unambiguously when two parents have a child of the same name", () => {
  /* `pathLabel`, and the reason it exists. Two `Coffee`s drawn as `Coffee` are
     two ribbons a reader has no way to tell apart, and the one they are looking
     for is whichever they assume. */
  const twins: Nestable[] = [
    { id: "food", name: "Food & drinks", bucket: "variable", parentId: null, sortOrder: 1 },
    { id: "food-coffee", name: "Coffee", bucket: "variable", parentId: "food", sortOrder: 2 },
    { id: "travel", name: "Travel", bucket: "variable", parentId: null, sortOrder: 3 },
    { id: "travel-coffee", name: "Coffee", bucket: "variable", parentId: "travel", sortOrder: 4 },
  ];
  const p = period([
    { category: "Coffee", categoryId: "food-coffee", amount: 90, bucket: "variable" },
    { category: "Coffee at the airport", categoryId: "travel-coffee", amount: 40, bucket: "variable" },
  ]);

  assert.deepEqual(
    names(foldedLeaves(p, twins), "variable"),
    ["Food & drinks › Coffee", "Travel › Coffee"],
  );
  assertFolds(p, twins, "two children of the same name");
});

test("A RECONSTRUCTED LINE HAS NO ID TO RESOLVE AND KEEPS THE NAME IT WAS TYPED WITH", () => {
  /* `period_lines` stores a Category as free text off a paper statement and has
     no id column at all, so half a month can arrive with nothing the tree can
     answer about. Matching those names to nodes is khipu-private#79's; what this one owes
     them is to leave them exactly as they are rather than drop them, because a
     dropped line is money missing from the bucket it was drawn inside. */
  const p = period([
    { category: "Rent", amount: 1_800, bucket: "fixed" },
    { category: "Coffee", amount: 90, bucket: "variable" },
    { category: "Uncategorised", amount: 30, bucket: "variable" },
  ]);

  assert.deepEqual(names(foldedLeaves(p, tree), "fixed"), ["Rent"]);
  assert.deepEqual(names(foldedLeaves(p, tree), "variable"), ["Coffee", "Uncategorised"]);
  assertFolds(p, tree, "a hand-reconstructed month");
});

test("and a categoryId the tree has never heard of is left alone rather than blanked", () => {
  /* A category deleted between the rollup being computed and this render, or a
     list narrowed by a caller. `leavesFor` returns nothing for an id it cannot
     find, and taking that literally would erase the line. */
  const p = period([{ category: "Gone", categoryId: "deleted", amount: 75, bucket: "variable" }]);

  assert.deepEqual(names(foldedLeaves(p, tree), "variable"), ["Gone"]);
  assertFolds(p, tree, "an id the tree does not have");
});

test("A RECONSTRUCTED PARENT LINE IS NOT CALLED DIRECT, because it is the whole area", () => {
  /* A month typed off a paper statement carries one figure for `Food & drinks`
     — the area's total, children included, because whoever typed it had one
     number to type. Since khipu-private#79 that name resolves to the parent's id, and
     `leavesFor` then labels the parent's own slot "(direct)".
     
     Which says the opposite of what the line is. "(direct)" means spend filed
     on the parent RATHER than on its children; this is spend that covers them.
     The total is right either way, so nothing would have caught it but a
     reader believing the label. A reconstructed line keeps the name it was
     typed as. */
  const line = { category: "Food & drinks", categoryId: "food", reconstructed: true };

  assert.equal(leafName(tree, line), "Food & drinks");
  assert.equal(
    leafName(tree, { category: "Food & drinks", categoryId: "food" }),
    "Food & drinks (direct)",
    "a derived line on the same parent still is direct spend, and still says so",
  );
});

/* --------------------- a family, collapsed and opened --------------------- */

test("A FAMILY'S PARTS ARE NAMED FOR THE COLUMN THEY WILL BE DRAWN IN", () => {
  /* REPORTED FROM THE APP, THREE TIMES, AND THIS IS THE THIRD ANSWER.

     First the fold hid a €120 Coffee inside `Other variable (6)`, because it
     ranked LEAVES: the child lost to a €170 Transport and landed among
     Insurance and Banking, while its own parent was drawn two rows above.
     Ranking families fixed that and drew every child beside its parent — "I
     now see it, but it's not cool right", which was also true, because one
     thick ribbon permanently split into thin ones on the column the fold
     exists to keep short.

     Making it a click was closer and still wrong: the parts appeared in the
     same column the family had occupied, so the family read as REPLACED by its
     children rather than divided into them.

     A COLUMN IS WHERE THE RELATIONSHIP LIVES. The parent is a node, its parts
     flow out of it, and the shape says what the tree means. Each part therefore
     carries `family` and `familyLabel` — the chart needs both to place them. */
  const p = period([
    { category: "Food & drinks", categoryId: "food", amount: 472, bucket: "variable" },
    { category: "Coffee", categoryId: "coffee", amount: 126, bucket: "variable" },
    { category: "Travel", amount: 522, bucket: "variable" },
  ]);

  const out = foldedLeaves(p, tree).variable;

  assert.deepEqual(out.map((l) => [l.name, l.familyLabel]), [
    ["Food & drinks (direct)", "Food & drinks"],
    ["Food & drinks › Coffee", "Food & drinks"],
    ["Travel", undefined],
  ], "the family keeps its place in the ranking, and its parts stay together");
  assert.equal(out[0]!.family, "food");
});

test("a Category with no children is marked as belonging to no family", () => {
  /* The chart draws those straight across from column three to column four.
     Marking them would put a node in the parent column with nothing to divide,
     which is the stub that made the first attempt at this look broken. */
  const p = period([
    { category: "Travel", amount: 522, bucket: "variable" },
    { category: "Rent", amount: 900, bucket: "fixed" },
  ]);

  for (const l of [...foldedLeaves(p, tree).variable, ...foldedLeaves(p, tree).fixed]) {
    assert.equal(l.family, undefined, l.name);
    assert.equal(l.familyLabel, undefined, l.name);
  }
});

test("a parent with no children of its own this month is not openable", () => {
  /* It has Subcategories, but nothing was filed under them in this period —
     so there is one leaf and nothing behind the click. */
  const p = period([
    { category: "Food & drinks", categoryId: "food", amount: 472, bucket: "variable" },
    { category: "Travel", amount: 522, bucket: "variable" },
  ]);

  const out = foldedLeaves(p, tree).variable;
  assert.equal(out.find((l) => l.name === "Food & drinks")?.family, undefined,
    "no family, so no node in the parent column and nothing to divide");
  assert.deepEqual(out.map((l) => l.name), ["Travel", "Food & drinks"]);
});

test("THE FOLD STILL SUMS, WITH A FAMILY IN IT", () => {
  /* Nothing downstream checks that the leaves add up to their bucket, and the
     chart derives one px-per-euro scale from the group total — so a fold that
     loses value misdraws in silence rather than throwing. */
  const p = period([
    { category: "Food & drinks", categoryId: "food", amount: 472, bucket: "variable" },
    { category: "Coffee", categoryId: "coffee", amount: 126, bucket: "variable" },
    { category: "Dining out", categoryId: "dining", amount: 90, bucket: "variable" },
    ...Array.from({ length: 8 }, (_, i) => ({
      category: `Sundry ${i + 1}`, amount: 200 - i * 10, bucket: "variable" as const,
    })),
  ]);

  assertFolds(p, tree, "a family and a long tail");
});

test("a collapsed family that is too small still folds whole, counted as its parts", () => {
  const p = period([
    ...Array.from({ length: 6 }, (_, i) => ({
      category: `Sundry ${i + 1}`, amount: 900 - i * 10, bucket: "variable" as const,
    })),
    { category: "Food & drinks", categoryId: "food", amount: 5, bucket: "variable" },
    { category: "Coffee", categoryId: "coffee", amount: 4, bucket: "variable" },
  ]);

  const out = foldedLeaves(p, tree).variable;
  assert.equal(out.at(-1)?.name, "Other variable (2)", "two ribbons unseen, not one family");
  assert.equal(out.at(-1)?.amount, 9);
});

test("A DATABASE WITH NO SUBCATEGORIES FOLDS EXACTLY AS IT ALWAYS DID", () => {
  const p = period([
    { category: "Shopping", amount: 1125, bucket: "variable" },
    { category: "Groceries", amount: 956, bucket: "variable" },
    { category: "Travel", amount: 522, bucket: "variable" },
    { category: "Household", amount: 289, bucket: "variable" },
    { category: "Transport", amount: 171, bucket: "variable" },
    { category: "Insurance", amount: 151, bucket: "variable" },
    { category: "Health", amount: 125, bucket: "variable" },
    { category: "Banking", amount: 75, bucket: "variable" },
  ]);

  assert.deepEqual(foldedLeaves(p, flat).variable.map((l) => [l.name, l.amount]), [
    ["Shopping", 1125], ["Groceries", 956], ["Travel", 522], ["Household", 289],
    ["Transport", 171], ["Insurance", 151], ["Other variable (2)", 200],
  ]);
});
