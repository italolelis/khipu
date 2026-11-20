import assert from "node:assert/strict";
import { test } from "node:test";
import { all, attr, element, has, mockNavigation, render, text } from "@/views/__tests__/render";
import type { CategoryRow } from "@/lib/categories";

mockNavigation("/settings");

const { CategoriesTable, legalParentsFor } =
  await import("@/components/settings/CategoriesTable");

/* ---------------------------------------------------------------------------
   The settings screen, once a Category can have a Parent.

   THE REGRESSION THAT MATTERS MOST IS THE BORING ONE. khipu-private#71: "A Category with no
   children behaves exactly as it does today", because most never will have one.
   So the first test here renders a flat list and asserts nothing moved, and
   every other test is about what a reader sees only after they opt in.

   WHAT A SUBCATEGORY CANNOT DO IS AS IMPORTANT AS WHAT IT CAN. Its Bucket is
   its parent's and the control has to say so rather than silently discarding
   the change — a disabled control with no explanation reads as a bug.
--------------------------------------------------------------------------- */

const cat = (over: Partial<CategoryRow> = {}): CategoryRow => ({
  id: "c1", slug: "rent", name: "Rent", bucket: "fixed",
  parentId: null, sortOrder: 1, transactions: 12, rules: 1, budget: null,
  ...over,
});

const FLAT = [
  cat({ id: "rent", slug: "rent", name: "Rent", bucket: "fixed", sortOrder: 1 }),
  cat({ id: "pay", slug: "salary", name: "Salary", bucket: "income", sortOrder: 2 }),
];

const TREE = [
  ...FLAT,
  cat({ id: "food", slug: "food", name: "Food & drinks", bucket: "variable", sortOrder: 3 }),
  cat({ id: "coffee", slug: "coffee", name: "Coffee", bucket: "variable",
    parentId: "food", sortOrder: 4 }),
  cat({ id: "groc", slug: "groceries", name: "Groceries", bucket: "variable",
    parentId: "food", sortOrder: 5 }),
];

const draw = (rows: CategoryRow[]) => render(<CategoriesTable initial={rows} />);

/** Each category row, in document order, by the id it carries. */
const rowsOf = (html: string) => all(html, "category-row").map((r) => attr(r, "data-id"));

/* ------------------------------ the no-op -------------------------------- */

test("A FLAT LIST IS DRAWN EXACTLY AS IT WAS, at no indent and with nothing new", () => {
  /* The state every existing database is in. */
  const html = draw(FLAT);

  assert.deepEqual(rowsOf(html), ["rent", "pay"]);
  for (const r of all(html, "category-row")) {
    assert.equal(attr(r, "data-depth"), "0");
  }
});

test("a flat list's bucket controls are all live", () => {
  for (const r of all(draw(FLAT), "category-row")) {
    const bucket = element(r, "data-slot=\"bucket\"");
    assert.ok(bucket, "every top-level category sets its own bucket");
    assert.equal(has(bucket, "disabled"), false);
  }
});

/* ------------------------------ the tree --------------------------------- */

test("CHILDREN ARE DRAWN BENEATH THEIR OWN PARENT, in the reader's order", () => {
  assert.deepEqual(rowsOf(draw(TREE)), ["rent", "pay", "food", "coffee", "groc"]);

  const byId = new Map(all(draw(TREE), "category-row").map((r) => [attr(r, "data-id"), r]));
  assert.equal(attr(byId.get("food")!, "data-depth"), "0");
  assert.equal(attr(byId.get("coffee")!, "data-depth"), "1");
  assert.equal(attr(byId.get("groc")!, "data-depth"), "1");
});




test("A SUBCATEGORY'S BUCKET IS NOT A CONTROL AT ALL, and says whose it is", () => {
  /* It follows its parent, so there is nothing to choose. A disabled dropdown
     would still invite the click; text with a mark carries the explanation
     instead, and the explanation names the parent because naming it is also the
     instruction for how to change it. */
  const coffee = all(draw(TREE), "category-row").find((r) => attr(r, "data-id") === "coffee")!;
  const bucket = element(coffee, 'data-slot="bucket"')!;

  assert.ok(bucket.startsWith("<span"), "not a button — there is nothing to open");
  assert.match(text(bucket), /Variable/);
  assert.match(bucket, /Follows Food &amp; drinks/);
});

test("a top-level category's bucket IS still editable, one click away", () => {
  const rent = all(draw(TREE), "category-row").find((r) => attr(r, "data-id") === "rent")!;
  const bucket = element(rent, 'data-slot="bucket"')!;

  assert.ok(bucket.startsWith("<button"), "its own to set, so it opens");
  assert.match(text(bucket), /Fixed/);
  assert.equal(has(bucket, "disabled"), false);
});

test("THE PARENT READS AS A WORD, NOT A DROPDOWN — that was the whole complaint", () => {
  /* Thirty rows each carried a live `<select>` saying "— top level —", which is
     a feature's no-op case rendered as its loudest state. An em dash is the
     same answer, quietly. */
  const rows = all(draw(TREE), "category-row");
  const parentOf = (id: string) =>
    element(rows.find((r) => attr(r, "data-id") === id)!, 'data-slot="parent"')!;

  assert.equal(text(parentOf("rent")).trim(), "—", "no parent is an answer, not a blank");
  assert.equal(text(parentOf("coffee")).trim(), "Food & drinks");
  assert.equal((draw(TREE).match(/<select/g) ?? []).length, 0,
    "no dropdown is rendered until one is asked for");
});

test("and it is a button, so the keyboard reaches it", () => {
  /* Hover would make editing mouse-only. The affordance carries the accessible
     name and the focus ring. */
  const rent = all(draw(TREE), "category-row").find((r) => attr(r, "data-id") === "rent")!;

  assert.match(element(rent, 'data-slot="parent"')!, /^<button/);
  assert.match(element(rent, 'data-slot="name"')!, /aria-label="Name of Rent"/);
});

test("ONLY LEGAL PARENTS ARE OFFERED, so no move on that menu can fail", async () => {
  /* The dropdown opens on a click, so this is asserted against the list that
     fills it. Offering the rest and refusing afterwards teaches the rule one
     failure at a time. */
  const ids = (id: string) => legalParentsFor(TREE, id).map((r) => r.id);

  assert.deepEqual((await ids("rent")), ["pay", "food"], "any top-level category, itself excluded");
  assert.deepEqual((await ids("food")), [], "it has children, so it cannot become one");
  assert.deepEqual((await ids("coffee")), ["rent", "pay", "food"], "including the parent it already has");

  for (const id of ["rent", "food", "coffee"]) {
    assert.ok(!(await ids(id)).includes(id), `${id} was offered as its own parent`);
    assert.ok(!(await ids(id)).includes("groc"), "a subcategory cannot take children");
  }
});

test("MOVE UP AND DOWN STILL BOUND AT THE ENDS, now per level", () => {
  /* The first child cannot move above its own parent and the last cannot move
     out from under it — the buttons bound within the level, not across the
     whole flattened list. */
  /* Through `has`, NOT a bare /\sdisabled/ — the button's class list contains
     `disabled:opacity-25`, so the loose test reported every arrow as disabled
     and the assertion below passed for the wrong reason. */
  const rows = all(draw(TREE), "category-row");
  const up = (id: string) =>
    has(element(rows.find((r) => attr(r, "data-id") === id)!, "Move")!, "disabled");

  assert.equal(up("rent"), true, "first top-level row");
  assert.equal(up("coffee"), true, "first child of its parent");
  assert.equal(up("groc"), false, "second child can move up within its parent");
});

/* ------------------------------ creating --------------------------------- */

/* THE ADD FORM IS NOT ASSERTED HERE. It sits behind a disclosure — the screen
   opens on a "New category" button — so it does not exist in server-rendered
   markup, the same boundary the split dialog hits. That a new Category can be
   created directly under a parent, and takes that parent's Bucket, is asserted
   where it is decided: `lib/__tests__/category-parents`.

   THE MERGE DIALOG WAS ON THE FAR SIDE OF THAT BOUNDARY TOO, and khipu-private#73 brought it
   back: what it now says about a parent's children is prose, and prose is only
   checkable as markup. `ConfirmMerge` is exported and rendered from a fixture in
   `__tests__/categories-merge-preview`. */

test("the screen still opens on the button that reveals the add form", () => {
  assert.match(text(draw(TREE)), /New category/);
});

/* ---------------------------------------------------------------------------
   THE TREE IS PAGED BY PARENT, and the reason is a measurement rather than taste.

   Measured at 1440×900 against the real database, the Categories & rules reading
   was 3.576 screens against the 3.5-screen ceiling — 39 rows and 1,789px of this
   table — and it got there by the owner adding four categories. A surface with no
   bound at all is one whose length is a fact about somebody's data, and halving
   the rules table beside it had already been spent.

   PAGED IN PARENTS AND NOT IN ROWS, which is the whole of the design. A child
   without the parent above it says nothing about where it sits, so a row-paged
   tree would cut a family in half at whatever boundary the arithmetic landed on.
   Both halves of that are asserted below, because the second is the one a future
   "just use DataTable" would quietly break.
--------------------------------------------------------------------------- */

/** `n` top-level categories, the third of which has two children. */
const many = (n: number): CategoryRow[] => [
  ...Array.from({ length: n }, (_, i) =>
    cat({ id: `p${i}`, slug: `p${i}`, name: `Parent ${i}`, sortOrder: i + 1 })),
  cat({ id: "kid-a", slug: "kid-a", name: "Kid A", parentId: "p2", sortOrder: 100 }),
  cat({ id: "kid-b", slug: "kid-b", name: "Kid B", parentId: "p2", sortOrder: 101 }),
];

test("A LIST THAT FITS IS DRAWN WHOLE, and shows no pager", () => {
  /* The boring case first, as khipu-private#71 argued for the flat list: most readers have
     fewer categories than a page and must see no change at all. */
  const html = draw(many(4));

  assert.deepEqual(rowsOf(html), ["p0", "p1", "p2", "kid-a", "kid-b", "p3"]);
  /* MATCHED ON THE MARKUP, NOT THROUGH `has`, which reads attributes off the first
     tag of a fragment — so this assertion could not fail as first written. */
  assert.doesNotMatch(html, /aria-label="Next page"/,
    "a pager was drawn under a table that fits");
});

test("A PAGE IS TEN TOP-LEVEL CATEGORIES, AND CARRIES THEIR CHILDREN WITH THEM", () => {
  /* Twelve parents, so the first page is ten of them — plus the two children of
     the third, which is what makes the page thirteen ROWS and ten categories. A
     row-paged table would have drawn ten rows and left a child on page two under
     no parent at all. */
  const html = draw(many(12));
  const drawn = rowsOf(html);

  assert.deepEqual(drawn, [
    "p0", "p1", "p2", "kid-a", "kid-b", "p3", "p4", "p5", "p6", "p7", "p8", "p9",
  ], "the page is not ten top-level categories with their children");
  assert.ok(!drawn.includes("p10"), "the eleventh parent is on the first page");

  /* NO FAMILY IS SPLIT, asserted as a property over whatever was drawn rather
     than against this fixture's shape — the claim is about any page, and a
     fixture can only ever be one. */
  for (const r of all(html, "category-row")) {
    if (attr(r, "data-depth") !== "1") continue;
    const id = attr(r, "data-id");
    const parentId = many(12).find((c) => c.id === id)!.parentId!;
    assert.ok(drawn.includes(parentId),
      `${id} is drawn on a page its parent ${parentId} is not on`);
  }
});

test("…and the pager counts in the unit it pages in", () => {
  /* "showing 1–10 of 12" beside a table drawing thirteen rows would be a figure
     contradicting the screen it sits under, which is the one thing a count may
     never do. So it says what it is counting. */
  const html = text(draw(many(12)));

  assert.match(html, /1–10 of 12 top-level categories/);
  assert.doesNotMatch(html, /of 14\b/, "the pager counted rows, which is not what it pages in");
});
