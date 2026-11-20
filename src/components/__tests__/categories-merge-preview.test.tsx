import assert from "node:assert/strict";
import { test } from "node:test";
import { all, element, mockNavigation, render, text } from "@/views/__tests__/render";
import type { CategoryImpact, CategoryRow } from "@/lib/categories";

mockNavigation("/settings");

const { ConfirmMerge } = await import("@/components/settings/CategoriesTable");

/* ---------------------------------------------------------------------------
   What the delete-or-merge preview says about a parent's children.

   THE SCREEN'S OWN PROMISE IS THE SPEC: "nothing is lost by accident". Everything
   the operation does to the children is a thing the reader has to be able to read
   BEFORE clicking, so every assertion here is about a sentence rather than about a
   row in the database.

   THE PROMISE USED TO BE QUOTED IN FULL FROM THE SETTINGS PAGE, which described
   the mechanism — "asks where its history should go and shows you exactly what
   will move before it moves" — 30 words above the fold on a reading with no room
   to spare. The words moved down here, where they are this dialog's job and can
   name the actual rows. What is left up there is the guarantee. Quoting copy that
   has since been cut is how a comment starts describing a screen nobody has. Where the sentence
   and the write could disagree, `lib/__tests__/category-merge` asserts the
   write and this asserts the sentence; neither is coverage for the other.

   RENDERED DIRECTLY, WHICH IS WHY THE COMPONENT IS EXPORTED. The dialog appears
   only after a click on delete-or-merge and the impact query that follows, so no
   server render reaches it — the same boundary the split dialog hit, and khipu-private#70
   answered it by asserting the props directly. Here the markup IS the subject,
   so the component is handed a fixture instead.
--------------------------------------------------------------------------- */

const cat = (over: Partial<CategoryRow> = {}): CategoryRow => ({
  id: "c1", slug: "c1", name: "C1", bucket: "variable",
  parentId: null, sortOrder: 1, transactions: 0, rules: 0, budget: null,
  ...over,
});

const ROWS = [
  cat({ id: "food", slug: "food", name: "Food & drinks", sortOrder: 1 }),
  cat({ id: "coffee", slug: "coffee", name: "Coffee", parentId: "food", sortOrder: 2 }),
  cat({ id: "groc", slug: "groceries", name: "Groceries", parentId: "food", sortOrder: 3 }),
  cat({ id: "leisure", slug: "leisure", name: "Leisure", sortOrder: 4 }),
  cat({ id: "rent", slug: "rent", name: "Rent", bucket: "fixed", sortOrder: 5 }),
];

const impactOf = (over: Partial<CategoryImpact> = {}): CategoryImpact => ({
  from: [{ id: "food", name: "Food & drinks" }],
  into: null,
  transactions: 4,
  rules: 2,
  children: [],
  childrenInto: null,
  childTransactions: 0,
  budgetsRemoved: [],
  budgetConflict: false,
  blocked: false,
  warnings: [],
  ...over,
});

const draw = (impact: CategoryImpact, intoId: string | null = null) =>
  render(
    <ConfirmMerge
      state={{ fromIds: impact.from.map((c) => c.id), intoId, impact }}
      rows={ROWS} pending={false}
      onCancel={() => {}} onConfirm={() => {}} onChangeTarget={() => {}}
    />,
  );

const KIDS = [
  { id: "coffee", name: "Coffee", transactions: 9, bucket: "variable", toBucket: "variable" },
  { id: "groc", name: "Groceries", transactions: 28, bucket: "variable", toBucket: "variable" },
];

/* ------------------------------ the no-op -------------------------------- */

test("A CHILDLESS CATEGORY'S PREVIEW IS EXACTLY WHAT IT WAS", () => {
  /* The case nearly every reader is in. Nothing about children may appear, and
     the two sentences that were always there have to be untouched. */
  const html = draw(impactOf({ into: { id: "leisure", name: "Leisure" } }), "leisure");

  assert.equal(element(html, 'data-slot="merge-children"'), null,
    "a category with no children said something about children");
  assert.equal(all(html, "child-rebucket").length, 0);
  assert.match(text(html), /4 transactions move to Leisure/);
  assert.match(text(html), /2 rules follow them/);
});

/* ------------------------------- deleting -------------------------------- */

test("THE DELETE PREVIEW SAYS THE CHILDREN ARE PROMOTED, AND HOW MANY", () => {
  /* The FK has always promoted them and the screen never mentioned it, so a
     reader looking at a parent with two subcategories under it had no way to
     know whether the button took one Category or three. */
  const html = draw(impactOf({ children: KIDS, childTransactions: 37 }));
  const line = text(element(html, 'data-slot="merge-children"')!);

  assert.match(line, /2 subcategories/);
  assert.match(line, /top level/);
  assert.match(line, /Coffee/);
  assert.match(line, /Groceries/);
  assert.match(line, /37/, "the history that stays with them is a figure, not an implication");
});

test("and it says they keep their own bucket, since there is no parent left to follow", () => {
  const line = text(element(draw(impactOf({ children: KIDS, childTransactions: 37 })),
    'data-slot="merge-children"')!);

  assert.match(line, /bucket/i);
  assert.equal(all(draw(impactOf({ children: KIDS })), "child-rebucket").length, 0,
    "promotion is not a bucket move, so nothing may claim one");
});

test("ONE CHILD READS AS ONE CHILD, verb and pronoun included", () => {
  /* The first draft agreed the noun and nothing else: "1 subcategory move to
     top level and keep their own bucket … filed under them stay filed where
     they are." It passed a test that looked for the word "subcategory", which
     is why this one reads the whole sentence. */
  const line = text(element(
    draw(impactOf({ children: [KIDS[0]!], childTransactions: 9 })), 'data-slot="merge-children"')!);

  assert.match(line, /1 subcategory\b/);
  assert.doesNotMatch(line, /subcategories/);
  assert.doesNotMatch(line, /\bthem\b|\btheir\b|\bthey\b/, "one child is an it");
  assert.match(line, /\bmoves\b/);
  assert.match(line, /keeps its own bucket/);
});

test("and one transaction is a transaction", () => {
  const line = text(element(
    draw(impactOf({ children: [KIDS[0]!], childTransactions: 1 })), 'data-slot="merge-children"')!);

  assert.match(line, /1 transaction\)/);
  assert.doesNotMatch(line, /1 transactions/);
});

/* -------------------------------- merging -------------------------------- */

test("THE MERGE PREVIEW SHOWS THE CHILDREN THAT WILL MOVE, and where to", () => {
  const html = draw(impactOf({
    into: { id: "leisure", name: "Leisure" },
    children: KIDS,
    childrenInto: { id: "leisure", name: "Leisure" },
    childTransactions: 37,
  }), "leisure");
  const line = text(element(html, 'data-slot="merge-children"')!);

  assert.match(line, /2 subcategories/);
  assert.match(line, /Leisure/);
  assert.match(line, /Coffee/);
  assert.match(line, /Groceries/);
  assert.match(line, /37/);
});

test("A MOVED CHILD'S BUCKET CHANGE IS NAMED, one line each, like any other", () => {
  /* `ConfirmBucketMove` names every row it is about to move and the history
     that re-buckets with it. Reaching the same event through a merge must not
     say less than reaching it through the parent dropdown. */
  const html = draw(impactOf({
    into: { id: "rent", name: "Rent" },
    children: [
      { ...KIDS[0]!, toBucket: "fixed" },
      { ...KIDS[1]!, toBucket: "fixed" },
    ],
    childrenInto: { id: "rent", name: "Rent" },
    childTransactions: 37,
    warnings: ["Moving between buckets: variable → fixed. Past months will re-bucket."],
  }), "rent");

  const lines = all(html, "child-rebucket").map(text);
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /Coffee/);
  assert.match(lines[0]!, /Variable/i);
  assert.match(lines[0]!, /Fixed/i);
  assert.match(lines[0]!, /9/, "and how much history re-buckets with it");
  assert.match(lines[1]!, /Groceries/);
});

test("a merge inside one bucket names no bucket change", () => {
  const html = draw(impactOf({
    into: { id: "leisure", name: "Leisure" },
    children: KIDS,
    childrenInto: { id: "leisure", name: "Leisure" },
    childTransactions: 37,
  }), "leisure");

  assert.equal(all(html, "child-rebucket").length, 0);
});

test("MERGING INTO A SUBCATEGORY SAYS TOP LEVEL, not the name of a parent that cannot hold them", () => {
  /* One level is the limit, so the destination being a Subcategory means the
     children are promoted instead. Naming the destination here would promise a
     nesting the next screen would not show. */
  const html = draw(impactOf({
    into: { id: "coffee", name: "Coffee" },
    from: [{ id: "food", name: "Food & drinks" }],
    children: [{ id: "groc", name: "Groceries", transactions: 28,
      bucket: "variable", toBucket: "variable" }],
    childrenInto: null,
    childTransactions: 28,
  }), "coffee");
  const line = text(element(html, 'data-slot="merge-children"')!);

  assert.match(line, /top level/);
  assert.doesNotMatch(line, /under Coffee/);
});

/* --------------------------- what did not change -------------------------- */

test("the destination picker still refuses to offer what is being merged away", () => {
  /* khipu-private#70's sixth picker, and the narrowing is the caller's. Asserted here because
     this is now the file that renders it. */
  const html = draw(impactOf({
    into: { id: "leisure", name: "Leisure" },
    children: KIDS,
    childrenInto: { id: "leisure", name: "Leisure" },
  }), "leisure");

  const options = [...html.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(!options.includes("food"), "the category being merged away was offered as its own destination");
  assert.ok(options.includes("coffee"), "a surviving child is a legitimate destination");
});
