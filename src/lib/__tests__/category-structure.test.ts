import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scopeFor } from "@/lib/scope";
import { createCategory, listCategories, upsertCategoryByName } from "@/lib/categories";
import { applyStructure, checkStructure } from "@/lib/ai/structure";
import { flatten } from "@/lib/category-tree";

/* ---------------------------------------------------------------------------
   Accepting structure the model proposed, against a real database.

   `validate.ts` decides what may be OFFERED and is pure. This is the half that
   writes, and it exists to hold one promise down with a measurement rather than
   an argument:

   ACCEPTING CHANGES NO TRANSACTION'S BUCKET. The safety case for letting the
   model propose structure at all is that a grouping which cannot move a Bucket
   cannot restate a month. That is a claim about the database, so it is checked
   against the database — every transaction counted by the Bucket of the
   Category it is filed under, before and after, and the two censuses compared.
   Reasoning about why it cannot happen is what would have missed the bug the
   old `upsertCategoryByName` had for three call sites.

   NOTHING IS WRITTEN UNTIL IT IS ACCEPTED, so the check and the apply are two
   functions and the tests below run the check on its own and assert the tree is
   byte-identical afterwards. Declining is not a code path — it is the absence
   of the second call — which is the only version of "declining" that cannot go
   wrong.

   AND THE PICK IS RE-CHECKED ON ARRIVAL. What comes back from the browser is a
   parent name and some child names, never ids and never a bucket, so a tree
   that changed in between is re-read rather than trusted. Amounts here are
   whole single euros invented for the test.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE AND EVERY READ-BACK GOES THROUGH `Scope`, WHICH IS WHAT LETS
   THIS FILE RUN ON BOTH ADAPTERS. It built its rows with the SQLite query
   builder off `@/db`, so `npm run test:pg` could not get past the first line,
   and `scripts/pg-pending.txt` listed it for that reason. ADR-0004: "The
   suite's value is that flipping one environment variable re-runs every
   existing assertion against a different database." Not one assertion below is
   changed; only where the rows come from.
--------------------------------------------------------------------------- */

const USER = "88888888-8888-4888-8888-888888888878";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "structure@example.invalid" });

const accountId = (await scope.store.accounts.create({
  sourceKey: "str-acct", name: "Current", institution: "bank", kind: "checking",
})).id;

let seq = 0;
const spend = async (categoryId: string) => {
  await scope.store.transactions.create({
    accountId, date: "2024-03-05", amount: -3, currency: "EUR",
    description: `row ${seq}`, externalId: `str-${seq++}`, categoryId,
  });
};

/**
 * Every transaction counted by the Bucket of the Category it is filed under —
 * the same join `rollup.ts` uses, which is what makes this the figure that
 * would actually move on a screen.
 *
 * DERIVED FROM `categoryRows()` RATHER THAN FROM ITS OWN QUERY, since khipu-private#145.
 * The hand-written `GROUP BY c.bucket` it replaces was a SQLite statement off
 * `db.$client`, and it also read `transactions.category_id` directly — where
 * `categoryRows()` counts through the allocations view, so a split part counts.
 * There are no splits in this fixture, so the census is the same number; what
 * changes is that it is now the number the app itself would show.
 */
async function bucketCensus(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const c of await listCategories(scope)) {
    if (!c.transactions) continue;
    out[c.bucket] = (out[c.bucket] ?? 0) + c.transactions;
  }
  return out;
}

/** The whole tree as a comparable value: name, bucket and where it sits. */
const shape = async () =>
  flatten((await listCategories(scope))).map((f) => `${"  ".repeat(f.depth)}${f.category.name} [${f.category.bucket}]`);

/* The fixture: two Buckets, so a cross-Bucket grouping is expressible, and
   history on each Category so a re-bucket would show up in the census. */
const coffee = (await createCategory(scope, "Coffee", "variable"));
const restaurants = (await createCategory(scope, "Restaurants", "variable"));
const rent = (await createCategory(scope, "Rent", "fixed"));
for (let i = 0; i < 4; i++) await spend(coffee.id);
for (let i = 0; i < 3; i++) await spend(restaurants.id);
for (let i = 0; i < 2; i++) spend(rent.id);

const proposal = (parent: string, children: string[]) =>
  ({ parent, children, confidence: "high" as const, reasoning: "grouped by what it is for" });

/* ---------------------------- nothing is written -------------------------- */

test("NOTHING IS WRITTEN UNTIL IT IS ACCEPTED", async () => {
  const before = (await shape());
  const { checked } = (await checkStructure(scope, [proposal("Eating out", ["Coffee", "Restaurants"])]));

  assert.equal(checked.length, 1, "the proposal should have been offered");
  assert.deepEqual((await shape()), before, "checking a proposal wrote something");
  assert.equal(
    (await listCategories(scope)).some((c) => c.name === "Eating out"), false,
    "the parent was created by the preview",
  );
});

test("DECLINING LEAVES THE TREE UNTOUCHED", async () => {
  const before = (await shape());
  (await checkStructure(scope, [
    proposal("Eating out", ["Coffee", "Restaurants"]),
    proposal("Coffee", ["Filter", "Espresso"]),
  ]));
  /* Declining is the absence of the second call, so there is nothing else to
     do here — which is the point. */
  assert.deepEqual((await shape()), before);
});

/* ------------------------------- accepting -------------------------------- */

test("A NEW PARENT CATEGORY IS CREATED WITH THE CATEGORIES THAT MOVE UNDER IT", async () => {
  const census = await bucketCensus();

  const r = (await applyStructure(scope, [{ parent: "Eating out", children: ["Coffee", "Restaurants"] }]));

  assert.deepEqual(r.refused, []);
  assert.equal(r.created, 1, "the parent");
  assert.equal(r.moved, 2, "Coffee and Restaurants");

  const rows = (await listCategories(scope));
  const parent = rows.find((c) => c.name === "Eating out")!;
  assert.equal(parent.parentId, null, "a Parent category is top level");
  assert.equal(parent.bucket, "variable", "its Bucket was derived from its children, not chosen");
  assert.deepEqual(
    rows.filter((c) => c.parentId === parent.id).map((c) => c.name).sort(),
    ["Coffee", "Restaurants"],
  );

  assert.deepEqual(await bucketCensus(), census,
    "accepting a proposal moved transactions between buckets");
});

test("ACCEPTING CHANGES NO TRANSACTION'S BUCKET — counted, not argued", async () => {
  /* The census is the assertion the whole feature rests on: 4 + 3 variable and
     2 fixed before, and the same after a Subcategory is added under a parent
     that already holds history of its own. */
  const before = await bucketCensus();
  assert.deepEqual(before, { variable: 7, fixed: 2 }, "the fixture is not what the test assumes");

  const r = (await applyStructure(scope, [{ parent: "Eating out", children: ["Bakery"] }]));

  assert.deepEqual(r.refused, []);
  assert.equal(r.created, 1, "Bakery is new and is created empty");
  assert.equal(r.moved, 0);

  const bakery = (await listCategories(scope)).find((c) => c.name === "Bakery")!;
  assert.equal(bakery.bucket, "variable", "a Subcategory inherits its parent's Bucket");
  assert.equal(bakery.transactions, 0);
  assert.deepEqual(await bucketCensus(), before);
});

test("a Subcategory under an existing parent, accepted, is one level deep", async () => {
  const rows = (await listCategories(scope));
  const parent = rows.find((c) => c.name === "Eating out")!;
  assert.deepEqual(
    flatten(rows).filter((f) => f.category.parentId === parent.id).map((f) => f.depth),
    [1, 1, 1],
  );
});

/* ------------------------------- refusing --------------------------------- */

test("A CROSS-BUCKET PICK IS REFUSED AT THE WRITE, not only at the offer", async () => {
  /* The browser sends names. Nothing stops a stale page, or anything else,
     posting a grouping the validator never offered — so the write re-runs the
     same check against the tree as it is now. */
  const before = await bucketCensus();
  const treeBefore = (await shape());

  const r = (await applyStructure(scope, [{ parent: "Housing", children: ["Rent", "Bakery"] }]));

  assert.equal(r.created, 0);
  assert.equal(r.moved, 0);
  assert.equal(r.refused.length, 1, "it should say why it wrote nothing");
  assert.match(r.refused[0]!, /bucket/i);
  assert.deepEqual((await shape()), treeBefore);
  assert.deepEqual(await bucketCensus(), before,
    "a refused pick still moved money between buckets");
});

test("a pick naming a category that has since gained children is refused", async () => {
  const before = (await shape());
  const r = (await applyStructure(scope, [{ parent: "Restaurants", children: ["Eating out"] }]));

  assert.equal(r.refused.length, 1);
  assert.deepEqual((await shape()), before);
});

test("accepting the same pick twice is a no-op the second time", async () => {
  const before = (await shape());
  const r = (await applyStructure(scope, [{ parent: "Eating out", children: ["Coffee"] }]));

  assert.equal(r.moved, 0, "Coffee is already there");
  assert.deepEqual((await shape()), before);
});

/* --------------------- the rules flow, still as it was -------------------- */

test("THE RULES FLOW IS UNCHANGED BY ANY OF THIS", async () => {
  /* `acceptProposals` upserts the category a rule names, with the bucket the
     MODEL chose. That is allowed and always was — for a name that does not
     exist yet. What it must never do is edit one it finds, and after this
     feature there is a new way for it to find one: a Subcategory that the
     structure flow just created. Re-bucketing it would split it from its
     parent, and promoting it would undo the grouping, both silently. */
  const before = (await listCategories(scope)).find((c) => c.name === "Coffee")!;
  assert.ok(before.parentId, "the fixture expects Coffee to be a subcategory by now");

  const found = (await upsertCategoryByName(scope, "Coffee", "fixed"));

  assert.equal(found.created, false, "it should have found the existing Coffee");
  assert.equal(found.id, before.id);
  const after = (await listCategories(scope)).find((c) => c.id === before.id)!;
  assert.equal(after.bucket, before.bucket, "the model's bucket was written over an existing one");
  assert.equal(after.parentId, before.parentId, "the grouping was undone by a rule");
});

test("THE MODEL IS NEVER ASKED FOR A BUCKET WHEN IT PROPOSES STRUCTURE", () => {
  /* A grep, because this is the one edit that would quietly void the whole
     safety argument: add `bucket` to the structure schema and the model starts
     choosing what past transactions count as. The rules schema keeps its own
     bucket field, and this asserts both — a guard that only checks the new
     thing would pass just as happily if the old one had been rewritten.

     Same technique `design-system.test.ts` uses, and for the same reason: the
     real loop is an audit nobody runs. */
  const src = readFileSync(join(process.cwd(), "src/lib/ai/tasks.ts"), "utf8");

  const structure = src.slice(src.indexOf("const STRUCTURE_SCHEMA"), src.indexOf("const STRUCTURE_SYSTEM"));
  assert.ok(structure.length > 200, "the slice is wrong — the guard is checking nothing");
  assert.doesNotMatch(structure, /bucket/i, "the structure schema asks the model for a bucket");

  const rules = src.slice(src.indexOf("function ruleSchema("), src.indexOf("const INLINE_FLAGS"));
  assert.ok(rules.length > 200, "the slice is wrong — the guard is checking nothing");
  assert.match(rules, /bucket: \{ type: "string", enum: BUCKET_ENUM \}/,
    "the rules flow lost its bucket field, which is not this ticket's to change");
});

/* -------------------- the database with no subcategories ------------------ */

test("A DATABASE WITH NO SUBCATEGORIES IS UNCHANGED BY ANY OF THIS", async () => {
  /* Most categories will never have a child, and the flow has to be invisible
     on that database rather than merely harmless. */
  const flat = scopeFor("77777777-7777-4777-8777-777777777778");
  await flat.store.users.ensure({ email: "flat@example.invalid" });
  (await createCategory(flat, "Groceries", "variable"));
  (await createCategory(flat, "Salary", "income"));

  const before = flatten((await listCategories(flat)));
  assert.deepEqual(before.map((f) => f.depth), [0, 0]);

  /* Nothing the model could propose across those two is offerable: they are in
     different Buckets, and a new parent over names that do not exist has no
     Bucket to inherit. */
  const { checked } = (await checkStructure(flat, [
    proposal("Everything", ["Groceries", "Salary"]),
    proposal("Life", ["Rent", "Bills"]),
  ]));
  assert.deepEqual(checked, []);
  assert.deepEqual(flatten((await listCategories(flat))), before);
});
