import assert from "node:assert/strict";
import { test } from "node:test";
import { validateStructure, type StructureRow } from "@/lib/ai/validate";

/* ---------------------------------------------------------------------------
   The one structural constraint on the model, checked in code.

   khipu-private#78 widens what the model may propose from Rules to STRUCTURE: a Subcategory
   under an existing Parent category, or a new Parent category with the existing
   Categories that would move under it. AGENTS.md § Non-negotiables draws its
   line at ASSIGNMENT, and the reason it gives is reproducibility — a Category
   the model puts on a Transaction lands in an aggregate that then cannot be
   reproduced. A grouping does not assign anything. What it CAN
   do is change a Bucket, because a Subcategory inherits its parent's, and that
   would restate every past month's savings rate and emergency runway. So the
   validator's job is exactly one thing: refuse any proposal that could move a
   Bucket. A proposal that cannot change a Bucket cannot restate a month.

   THE MODEL IS NEVER ASKED FOR A BUCKET, which is why there is no bucket field
   to validate. The Bucket of a new Parent category is DERIVED from the children
   it names — they must already share one, or there is nothing to derive and the
   proposal goes. That is the same hole `upsertCategoryByName` closed: a
   model-chosen bucket written over an existing Category's history.

   DROPPED, NOT REPAIRED, following `validateBudgetPlan` above it. Trimming a
   bad child out of a grouping and offering the rest would put a proposal in
   front of the reader that the model never made.
--------------------------------------------------------------------------- */

/** A tree with two Buckets in it, so a cross-Bucket grouping is expressible. */
const rows: StructureRow[] = [
  { id: "food", name: "Food & drinks", bucket: "variable", parentId: null, transactions: 40 },
  { id: "coffee", name: "Coffee", bucket: "variable", parentId: null, transactions: 12 },
  { id: "restaurants", name: "Restaurants", bucket: "variable", parentId: null, transactions: 9 },
  { id: "rent", name: "Rent", bucket: "fixed", parentId: null, transactions: 24 },
  { id: "insurance", name: "Insurance", bucket: "fixed", parentId: null, transactions: 6 },
];

const one = (parent: string, children: string[]) =>
  validateStructure([{ parent, children, confidence: "high", reasoning: "why" }], rows);

/* ---------------------- a Subcategory under an existing parent ------------ */

test("A SUBCATEGORY CAN BE PROPOSED UNDER AN EXISTING PARENT", () => {
  const { checked } = one("Food & drinks", ["Bakery"]);

  assert.equal(checked.length, 1, "the proposal was not offered");
  const p = checked[0]!;
  assert.equal(p.parent.id, "food", "it should have resolved the existing parent");
  assert.deepEqual(p.creating, ["Bakery"], "Bakery does not exist and would be created");
  assert.deepEqual(p.moving, [], "nothing existing moves");
  assert.equal(p.bucket, "variable", "the new Subcategory inherits its parent's Bucket");
});

test("an existing Category moves under an existing parent when the Buckets already agree", () => {
  const { checked } = one("Food & drinks", ["Coffee"]);

  assert.equal(checked.length, 1);
  assert.deepEqual(checked[0]!.moving, [{ id: "coffee", name: "Coffee", transactions: 12 }]);
  assert.equal(checked[0]!.bucket, "variable");
});

/* ------------------------- a new Parent category -------------------------- */

test("A NEW PARENT CATEGORY IS PROPOSED WITH THE CATEGORIES THAT WOULD MOVE UNDER IT", () => {
  const { checked } = one("Eating out", ["Coffee", "Restaurants"]);

  assert.equal(checked.length, 1);
  const p = checked[0]!;
  assert.equal(p.parent.id, null, "there is no such Category yet, so it would be created");
  assert.equal(p.parent.name, "Eating out");
  assert.deepEqual(p.moving.map((m) => m.id), ["coffee", "restaurants"]);
  assert.equal(p.bucket, "variable",
    "the new parent's Bucket is derived from the children, never chosen by the model");
});

/* ------------------------------ THE CONSTRAINT ---------------------------- */

test("A PARENT WHOSE NAMED CHILDREN DO NOT ALREADY SHARE ONE BUCKET IS NEVER OFFERED", () => {
  /* Rent is fixed and Coffee is variable. Grouping them would give one of them
     the other's Bucket, and every past month would restate — the savings rate
     and the emergency runway move backwards through the whole history. */
  const { checked, flags } = one("Living", ["Rent", "Coffee"]);

  assert.deepEqual(checked, [], "a cross-Bucket grouping was offered to the reader");
  assert.ok(flags.some((f) => /bucket/i.test(f)), `no flag said why: ${flags.join(" | ")}`);
});

test("the same refusal when the parent EXISTS and a child is from another Bucket", () => {
  const { checked } = one("Food & drinks", ["Rent"]);
  assert.deepEqual(checked, [], "Rent would have been dragged from fixed to variable");
});

test("a NEW parent with no existing children has no Bucket to derive, so it is dropped", () => {
  /* This is the case that would otherwise need a model-chosen bucket, which is
     exactly what `upsertCategoryByName` exists to refuse. */
  const { checked, flags } = one("Hobbies", ["Climbing", "Pottery"]);

  assert.deepEqual(checked, []);
  assert.ok(flags.some((f) => f.includes("Hobbies")), `no flag named it: ${flags.join(" | ")}`);
});

/* ------------------------------- one level -------------------------------- */

test("a parent that is itself a Subcategory cannot take children", () => {
  const nested: StructureRow[] = [
    ...rows,
    { id: "beans", name: "Beans", bucket: "variable", parentId: "coffee", transactions: 3 },
  ];
  const r = validateStructure(
    [{ parent: "Beans", children: ["Filters"], confidence: "high", reasoning: "" }], nested,
  );
  assert.deepEqual(r.checked, [], "that would be three levels deep");
});

test("a Category that already has children of its own cannot become a Subcategory", () => {
  const nested: StructureRow[] = [
    ...rows,
    { id: "beans", name: "Beans", bucket: "variable", parentId: "coffee", transactions: 3 },
  ];
  const r = validateStructure(
    [{ parent: "Food & drinks", children: ["Coffee"], confidence: "high", reasoning: "" }], nested,
  );
  assert.deepEqual(r.checked, [], "Coffee has Beans under it, so moving it would nest two deep");
});

/* --------------------------- nonsense and no-ops -------------------------- */

test("a proposal that names itself as its own subcategory is dropped", () => {
  assert.deepEqual(one("Coffee", ["Coffee"]).checked, []);
});

test("an empty parent name or an empty child list is dropped", () => {
  assert.deepEqual(one("  ", ["Coffee"]).checked, []);
  assert.deepEqual(one("Eating out", []).checked, []);
});

test("a proposal that would change nothing is not offered", () => {
  const nested: StructureRow[] = [
    ...rows.filter((r) => r.id !== "coffee"),
    { id: "coffee", name: "Coffee", bucket: "variable", parentId: "food", transactions: 12 },
  ];
  const r = validateStructure(
    [{ parent: "Food & drinks", children: ["Coffee"], confidence: "high", reasoning: "" }], nested,
  );
  assert.deepEqual(r.checked, [], "Coffee is already there — there is nothing to accept");
});

test("a Subcategory moving between two parents is flagged, because the reader would not expect it", () => {
  const nested: StructureRow[] = [
    ...rows.filter((r) => r.id !== "coffee"),
    { id: "coffee", name: "Coffee", bucket: "variable", parentId: "food", transactions: 12 },
  ];
  const r = validateStructure(
    [{ parent: "Restaurants", children: ["Coffee"], confidence: "high", reasoning: "" }], nested,
  );
  assert.equal(r.checked.length, 1);
  assert.ok(r.checked[0]!.flags.some((f) => f.includes("Food & drinks")),
    `the flag should name where it comes from: ${r.checked[0]!.flags.join(" | ")}`);
});

test("A CATEGORY CLAIMED BY TWO PARENTS IS NOT A CHOICE THE READER CAN TICK TWICE", () => {
  /* Both would be offered, both would be pre-ticked, and the second
     `setParent` would silently win — or, for a name that does not exist yet,
     the second `createCategory` would throw on the clash and roll the whole
     accepted batch back. */
  const r = validateStructure([
    { parent: "Eating out", children: ["Coffee"], confidence: "high", reasoning: "" },
    { parent: "Treats", children: ["Coffee", "Cake"], confidence: "high", reasoning: "" },
  ], rows);

  assert.equal(r.checked.length, 1);
  assert.equal(r.checked[0]!.parent.name, "Eating out", "the first claim stands");
  assert.ok(r.flags.some((f) => f.includes("Coffee")), `no flag said why: ${r.flags.join(" | ")}`);
});

test("a batch that would nest two levels ACROSS two proposals is caught", () => {
  /* Each of these is legal alone. Accepted together, Coffee is a Subcategory
     of Eating out AND the parent of Beans — and the whole batch is one
     transaction, so the throw would lose the good proposal too. */
  const r = validateStructure([
    { parent: "Eating out", children: ["Coffee"], confidence: "high", reasoning: "" },
    { parent: "Coffee", children: ["Beans"], confidence: "high", reasoning: "" },
  ], rows);

  assert.equal(r.checked.length, 1);
  assert.equal(r.checked[0]!.parent.name, "Eating out");
});

test("and the same collision the other way round", () => {
  const r = validateStructure([
    { parent: "Coffee", children: ["Beans"], confidence: "high", reasoning: "" },
    { parent: "Eating out", children: ["Coffee"], confidence: "high", reasoning: "" },
  ], rows);

  assert.equal(r.checked.length, 1);
  assert.equal(r.checked[0]!.parent.name, "Coffee");
});

test("two batches converging on the same parent produce one proposal", () => {
  const r = validateStructure([
    { parent: "Eating out", children: ["Coffee"], confidence: "high", reasoning: "" },
    { parent: "eating  out", children: ["Restaurants"], confidence: "low", reasoning: "" },
  ], rows);
  assert.equal(r.checked.length, 1, "the second is the same parent under a different spelling");
});

/* ------------------- a database with no subcategories --------------------- */

test("A FLAT DATABASE IS THE ORDINARY CASE AND NOTHING HERE ASSUMES A TREE", () => {
  /* Most categories will never have a child. Every row above is top level, and
     the validator has to read that as a tree of depth zero rather than as
     missing data. */
  assert.ok(rows.every((r) => r.parentId === null));
  assert.equal(one("Food & drinks", ["Coffee"]).checked.length, 1);
  assert.deepEqual(validateStructure([], rows), { checked: [], flags: [] });
});
