import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scopeFor } from "@/lib/scope";
import {
  createCategory, listCategories, mergeCategories, rebucketImpact,
  reorderCategories, reparentImpact, setParent, updateCategory,
  upsertCategoryByName,
} from "@/lib/categories";
import { flatten } from "@/lib/category-tree";

/* ---------------------------------------------------------------------------
   A Category with a Parent, where it is written down.

   `category-tree.ts` decides what is LEGAL and is pure. This is the half that
   touches the database, and everything here is about the two promises khipu-private#71 makes
   about data that already exists:

   A CATEGORY WITH NO CHILDREN BEHAVES EXACTLY AS IT DOES TODAY. The ticket
   calls this "the regression that matters most, since most never will have
   one", and it is right — every assertion about a childless category in this
   file is really an assertion that the feature is invisible.

   AND THE BUCKET COPY STAYS TRUE. A subcategory carries its parent's Bucket in
   its own row so the rollup's raw SQL keeps working. Every write that could
   pull those apart is here: creating under a parent, re-bucketing a parent,
   re-parenting across Buckets, promoting back to top level.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. It built its rows with the SQLite query builder off `@/db`, so
   `npm run test:pg` could not get past the first line, and
   `scripts/pg-pending.txt` listed it for that reason. ADR-0004: "The suite's
   value is that flipping one environment variable re-runs every existing
   assertion against a different database." Not one assertion below is changed;
   only where the rows come from.
--------------------------------------------------------------------------- */

const USER = "99999999-9999-4999-8999-999999999971";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "parents@example.invalid" });

const accountId = (await scope.store.accounts.create({
  sourceKey: "par-acct", name: "Current", institution: "bank", kind: "checking",
})).id;

let seq = 0;
const spend = async (categoryId: string | null, amount = 10) =>
  (await scope.store.transactions.create({
    accountId, date: "2024-01-05", amount: -amount, currency: "EUR",
    description: `spend ${seq}`, externalId: `par-${seq++}`, categoryId,
  })).id;

const row = async (id: string) => (await listCategories(scope)).find((c) => c.id === id)!;

/* ------------------------------ creating --------------------------------- */

test("A CATEGORY IS TOP LEVEL UNLESS SOMEBODY SAYS OTHERWISE", async () => {
  /* The whole existing database is this case. */
  const rent = (await createCategory(scope, "Rent", "fixed"));

  assert.equal(rent.parentId, null);
  assert.deepEqual(flatten((await listCategories(scope))).map((f) => f.depth), [0]);
});

test("A SUBCATEGORY TAKES ITS PARENT'S BUCKET, whatever it was asked for", async () => {
  /* Not a validation error — the caller is a dropdown that should not have
     offered the choice. Silently correcting it is right here because the bucket
     is not the child's to set, and refusing would turn a UI slip into a dead
     end. */
  const food = (await createCategory(scope, "Food & drinks", "variable"));
  const coffee = (await createCategory(scope, "Coffee", "fixed", food.id));

  assert.equal(coffee.parentId, food.id);
  assert.equal(coffee.bucket, "variable", "it asked for fixed and got its parent's");
});

test("a new subcategory lands at the end of its own parent's children", async () => {
  const food = (await listCategories(scope)).find((c) => c.name === "Food & drinks")!;
  (await createCategory(scope, "Groceries", "variable", food.id));

  const tree = flatten((await listCategories(scope)));
  assert.deepEqual(
    tree.map((f) => [f.category.name, f.depth]),
    [["Rent", 0], ["Food & drinks", 0], ["Coffee", 1], ["Groceries", 1]],
  );
});

/* ----------------------------- re-parenting ------------------------------ */

test("REPARENTING ACROSS BUCKETS NAMES THE FIGURES FIRST, then moves them", async () => {
  /* The same contract delete and merge already keep on this screen: the
     destructive half never runs on the first click. */
  const insurance = (await createCategory(scope, "Insurance", "fixed"));
  await spend(insurance.id);
  await spend(insurance.id);
  const food = (await listCategories(scope)).find((c) => c.name === "Food & drinks")!;

  const preview = (await reparentImpact(scope, insurance.id, food.id));
  assert.equal(preview.refused, null);
  assert.equal(preview.from, "fixed");
  assert.equal(preview.to, "variable");
  assert.equal(preview.transactions, 2, "two transactions re-bucket");
  assert.deepEqual(preview.moving.map((m) => m.name), ["Insurance"]);

  /* Nothing has happened yet. */
  assert.equal((await row(insurance.id)).bucket, "fixed");
  assert.equal((await row(insurance.id)).parentId, null);

  (await setParent(scope, insurance.id, food.id));
  assert.equal((await row(insurance.id)).bucket, "variable");
  assert.equal((await row(insurance.id)).parentId, food.id);
});

test("reparenting within the same bucket moves nothing and says so", async () => {
  const food = (await listCategories(scope)).find((c) => c.name === "Food & drinks")!;
  const snacks = (await createCategory(scope, "Snacks", "variable"));
  await spend(snacks.id);

  const preview = (await reparentImpact(scope, snacks.id, food.id));
  assert.equal(preview.from, preview.to);
  assert.equal(preview.transactions, 0, "same bucket, so nothing re-buckets");
  assert.deepEqual(preview.moving, []);
});

test("PROMOTING A CHILD KEEPS THE BUCKET IT HAD — there is no parent to inherit from", async () => {
  /* khipu-private#73 states it for delete; it is the same rule here. The alternative is
     reverting to whatever it was created with, which is a value the reader has
     not seen since. */
  const food = (await listCategories(scope)).find((c) => c.name === "Food & drinks")!;
  const insurance = (await listCategories(scope)).find((c) => c.name === "Insurance")!;
  assert.equal(insurance.parentId, food.id);

  (await setParent(scope, insurance.id, null));

  assert.equal((await row(insurance.id)).parentId, null);
  assert.equal((await row(insurance.id)).bucket, "variable", "kept, not reverted to fixed");
});

test("an illegal move is refused with the tree's own sentence, and writes nothing", async () => {
  const food = (await listCategories(scope)).find((c) => c.name === "Food & drinks")!;
  const coffee = (await listCategories(scope)).find((c) => c.name === "Coffee")!;

  const preview = (await reparentImpact(scope, food.id, coffee.id));
  assert.ok(preview.refused, "a parent cannot move under its own child");
  assert.match(preview.refused!, /Coffee/);

  await assert.rejects(async () => (await setParent(scope, food.id, coffee.id)), /Coffee/);
  assert.equal((await row(food.id)).parentId, null, "nothing was written");
});

/* ------------------------- re-bucketing a parent -------------------------- */

test("CHANGING A PARENT'S BUCKET TAKES ITS CHILDREN WITH IT, and says so before it does", async () => {
  const dining = (await createCategory(scope, "Dining", "variable"));
  const lunch = (await createCategory(scope, "Lunch", "variable", dining.id));
  await spend(dining.id);
  await spend(lunch.id);
  await spend(lunch.id);

  const preview = (await rebucketImpact(scope, dining.id, "fixed"));
  assert.equal(preview.from, "variable");
  assert.equal(preview.to, "fixed");
  assert.deepEqual(preview.moving.map((m) => m.name).sort(), ["Dining", "Lunch"]);
  assert.equal(preview.transactions, 3, "the parent's own and its children's");

  (await updateCategory(scope, dining.id, { bucket: "fixed" }));

  assert.equal((await row(dining.id)).bucket, "fixed");
  assert.equal((await row(lunch.id)).bucket, "fixed", "the child followed");
});

test("A CHILD'S BUCKET IS NOT ITS OWN TO SET", async () => {
  /* The control is disabled on screen; this is the half that holds when
     something calls the action anyway. */
  const dining = (await listCategories(scope)).find((c) => c.name === "Dining")!;
  const lunch = (await listCategories(scope)).find((c) => c.name === "Lunch")!;

  await assert.rejects(async () => (await updateCategory(scope, lunch.id, { bucket: "invest" })), /Dining/);
  assert.equal((await row(lunch.id)).bucket, (await row(dining.id)).bucket);
});

test("renaming a subcategory is still just a rename", async () => {
  const lunch = (await listCategories(scope)).find((c) => c.name === "Lunch")!;
  (await updateCategory(scope, lunch.id, { name: "Lunch out" }));

  assert.equal((await row(lunch.id)).name, "Lunch out");
  assert.equal((await row(lunch.id)).parentId, (await listCategories(scope)).find((c) => c.name === "Dining")!.id);
});

/* -------------------------- order, and deletion --------------------------- */

test("reordering orders children within their parent", async () => {
  const all = (await listCategories(scope));
  const dining = all.find((c) => c.name === "Dining")!;
  const food = all.find((c) => c.name === "Food & drinks")!;
  const kids = all.filter((c) => c.parentId === food.id);

  /* Depth-first, with the children reversed. */
  const order = [dining.id, food.id, ...kids.map((k) => k.id).reverse()];
  (await reorderCategories(scope, order));

  const flat = flatten((await listCategories(scope)).filter((c) => c.id === food.id || c.parentId === food.id));
  assert.deepEqual(
    flat.map((f) => f.category.id),
    [food.id, ...kids.map((k) => k.id).reverse()],
  );
});

test("DELETING A PARENT PROMOTES ITS CHILDREN rather than taking them with it", async () => {
  /* The failure this schema was shaped around, one level up: a cascade that
     silently removes work the reader did one decision at a time. */
  const food = (await listCategories(scope)).find((c) => c.name === "Food & drinks")!;
  const kidsBefore = (await listCategories(scope)).filter((c) => c.parentId === food.id);
  assert.ok(kidsBefore.length >= 2);

  (await mergeCategories(scope, [food.id], null));

  const after = (await listCategories(scope));
  assert.equal(after.find((c) => c.id === food.id), undefined, "the parent is gone");
  for (const k of kidsBefore) {
    const still = after.find((c) => c.id === k.id);
    assert.ok(still, `${k.name} survived`);
    assert.equal(still!.parentId, null, `${k.name} was promoted`);
  }
});

/* --------------------- the ways a name can collide ------------------------ */

test("A NAME THAT ALREADY EXISTS IS REFUSED, not quietly turned into an edit", async () => {
  /* THE UPSERT WAS THE HOLE IN THE WHOLE DESIGN. Creating conflicted on
     (user, slug) and set name, bucket AND parent on whatever row it hit — so
     typing an existing name could re-bucket that category's entire history, or
     promote a subcategory, with no preview and nothing on screen to say so.
     Both of those have their own control on this screen, and both of those
     controls show the figures first. */
  const insurance = (await listCategories(scope)).find((c) => c.name === "Insurance")!;

  await assert.rejects(async () => (await createCategory(scope, "Insurance", "fixed")), /already/i);
  assert.equal((await row(insurance.id)).bucket, "variable", "its bucket was not rewritten");
});

test("A REUSED NAME MAKES A NEW CATEGORY, and does not reach into the old one", async () => {
  /* This asserted a refusal until names became unique among SIBLINGS rather
     than across the tree, which is khipu-private#87 — so `Somewhere else › Dining` beside a
     top-level `Dining` is now a legitimate pair. What the test was really
     guarding survives, and is the part that was ever in doubt: the legality
     check once ran against a synthetic row with no id, so a name collision
     could hijack whatever row it landed on. It creates rather than reaches. */
  const dining = (await listCategories(scope)).find((c) => c.name === "Dining" && !c.parentId)!;
  const kids = (await listCategories(scope)).filter((c) => c.parentId === dining.id);
  assert.ok(kids.length, "Dining is a parent");

  const other = (await createCategory(scope, "Somewhere else", "fixed"));
  const made = (await createCategory(scope, "Dining", "fixed", other.id));

  assert.notEqual(made.id, dining.id, "a new row, not the old one under a new parent");
  assert.equal(made.parentId, other.id);
  assert.equal((await row(dining.id)).parentId, null, "the original is still top level");
  for (const k of kids) assert.equal((await row(k.id)).parentId, dining.id, "and still has its children");
});

test("but the same name twice under one parent is still refused", async () => {
  const other = (await listCategories(scope)).find((c) => c.name === "Somewhere else")!;
  await assert.rejects(async () => (await createCategory(scope, "Dining", "fixed", other.id)), /already has/i);
});

test("FINDING A CATEGORY BY NAME NEVER REWRITES THE ONE IT FINDS", async () => {
  /* `createRuleFrom` and the model's accept flow both need create-or-find, and
     both used to conflict-update the bucket. A rule named after an existing
     parent would rewrite that parent's bucket and leave its children on the old
     one — and in the model's case the new bucket was one the MODEL chose, which
     AGENTS.md forbids outright: the model is never asked for a Bucket. */
  /* A NAME ONLY ONE CATEGORY ANSWERS TO. Since khipu-private#87 a name can belong to a
     top-level Category and to a Subcategory under someone else, and create-or-
     find refuses that rather than guessing — which is a different rule, tested
     next door. What is under test here is what it does when it DOES find one. */
  const kept = (await createCategory(scope, "Stationery", "variable"));
  const before = (await row(kept.id));

  const found = (await upsertCategoryByName(scope, "Stationery", "income"));

  assert.equal(found.id, kept.id, "it found the existing one");
  assert.equal(found.created, false);
  assert.equal((await row(kept.id)).bucket, before.bucket, "and changed nothing about it");
  assert.equal((await row(kept.id)).parentId, before.parentId);
});

test("…and creates a top-level one when there is nothing to find", async () => {
  const made = (await upsertCategoryByName(scope, "Brand new", "invest"));

  assert.equal((await row(made.id)).name, "Brand new");
  assert.equal((await row(made.id)).bucket, "invest");
  assert.equal((await row(made.id)).parentId, null);
});

/* ------------------- and nowhere else may write a bucket ------------------ */

test("NO WRITE PATH OUTSIDE THIS MODULE MAY SET A CATEGORY'S BUCKET ON CONFLICT", () => {
  /* THE SAME BUG WAS WRITTEN FIVE TIMES. Every one of these upserted on
     (user, slug) with `bucket` in the update branch, so naming an existing
     Category rewrote it — and once a Category can have children, rewriting a
     parent's bucket leaves its children carrying the old one, with nothing on
     any screen saying the fixed / variable split just moved for history.

     Three were in the app and are gone, replaced by `upsertCategoryByName`,
     which finds or creates and never edits what it finds. Two more were in
     `scripts/`, where nobody was looking, and a seed or a rule import would
     have reintroduced the drift from outside the app entirely.

     A GREP, BECAUSE THE FIX IS EASY TO UNDO BY COPYING THE NEXT UPSERT ALONG.
     It is narrow on purpose, and the narrowing is load-bearing: the conflict
     TARGET has to be `categories`. The first version asked only for a
     conflict-update naming `bucket` and caught `period_lines`, which has a
     bucket column of its own and is entitled to update it — a guard that cries
     about a legitimate write is one somebody eventually deletes. */
  const files = [
    "src/lib/categories.ts", "src/app/ai/actions.ts", "src/services/ai.ts", "src/app/transactions/actions.ts",
    "scripts/rules.ts", "scripts/seed.ts", "src/services/rules.ts", "src/services/imports.ts",
  ];

  const offenders = files.filter((f) => {
    const src = readFileSync(join(process.cwd(), f), "utf8");
    return /onConflictDoUpdate\(\{[^}]*s\.categories\.slug[\s\S]{0,200}?set:\s*\{[^}]*\bbucket\b/
      .test(src);
  });

  assert.deepEqual(offenders, [],
    "a category upsert is rewriting `bucket` again:\n  " + offenders.join("\n  "));
});

test("…and the guard can see the files it claims to guard", () => {
  /* A grep over nothing passes for ever. */
  for (const f of ["src/lib/categories.ts", "src/services/imports.ts"]) {
    assert.ok(readFileSync(join(process.cwd(), f), "utf8").includes("categories"), f);
  }
  /* Mutation-checked both ways: the shape it hunts, and the neighbouring shape
     it must leave alone. */
  const hunted =
    /onConflictDoUpdate\(\{[^}]*s\.categories\.slug[\s\S]{0,200}?set:\s*\{[^}]*\bbucket\b/;

  assert.match(
    "onConflictDoUpdate({ target: [s.categories.userId, s.categories.slug], " +
    "set: { name, bucket } })", hunted,
    "the pattern would not match the shape it is looking for",
  );
  assert.ok(
    !hunted.test("onConflictDoUpdate({ target: [s.periodLines.periodId, " +
      "s.periodLines.category], set: { bucket: l.bucket } })"),
    "a period line is entitled to its own bucket, and this must not object",
  );
});
