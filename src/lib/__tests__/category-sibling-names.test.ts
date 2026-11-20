import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scopeFor } from "@/lib/scope";
import {
  categoryImpact, createCategory, listCategories, mergeCategories, setParent,
  updateCategory, upsertCategoryByName,
} from "@/lib/categories";
import { findByName } from "@/lib/category-tree";

/* ---------------------------------------------------------------------------
   A name is unique among its SIBLINGS, not across the whole tree.

   `Coffee` under `Food & drinks` and `Coffee` under `Office` is an ordinary
   thing to want the moment Categories nest, and the unique index was
   user-wide — so it could not exist, and a reader was pushed into
   `Office coffee`, which is the workaround the tree was built to remove. Three
   acceptance criteria across khipu-private#72, khipu-private#75 and khipu-private#79 were about telling two same-named
   children apart, all three implemented, all three unreachable.

   TWO PARTIAL INDEXES, NOT ONE COMPOSITE, and the reason is SQLite's. A unique
   index over `(user_id, parent_id, slug)` does NOT constrain top-level rows,
   because `NULL` is not equal to itself there — every top-level Category has a
   null parent, so they would all be mutually distinct and `Rent` could be
   created twice. So the rule is written as the two rules it actually is: unique
   among top-level Categories, and unique among one parent's children.

   THE MOVE IS THE CASE THAT IS EASY TO MISS. Creating a clashing name is
   refused where a reader can see it; dragging `Coffee` under an `Office` that
   already has one is the same collision arriving sideways, and the database
   would have raised a constraint error rather than a sentence.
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

const USER = "c0ffee00-8701-4701-8701-000000000087";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "siblings@example.invalid" });

const drinks = (await createCategory(scope, "Food & drinks", "variable"));
const office = (await createCategory(scope, "Office", "variable"));

/* ------------------------------ creating ---------------------------------- */

test("THE SAME NAME MAY EXIST UNDER TWO DIFFERENT PARENTS", async () => {
  const a = (await createCategory(scope, "Coffee", "variable", drinks.id));
  const b = (await createCategory(scope, "Coffee", "variable", office.id));

  assert.notEqual(a.id, b.id);
  assert.equal(a.parentId, drinks.id);
  assert.equal(b.parentId, office.id);
});

test("but not twice under the SAME parent", async () => {
  await assert.rejects(async () => (await createCategory(scope, "Coffee", "variable", drinks.id)),
    /already.*Food & drinks|Food & drinks.*already/i);
});

test("and two TOP-LEVEL categories still may not share a name", async () => {
  /* The half a composite index over a nullable column would have silently
     stopped enforcing. */
  await assert.rejects(async () => (await createCategory(scope, "Office", "variable")), /already/i);
});

test("a subcategory may share its name with a top-level category", async () => {
  /* They are not siblings, so they do not compete. `Office` the area and
     `Food & drinks › Office` the habit are different rows. */
  const child = (await createCategory(scope, "Office", "variable", drinks.id));

  assert.equal(child.parentId, drinks.id);
  assert.ok((await listCategories(scope)).filter((c) => c.name === "Office").length >= 2);
});

/* ------------------------------- renaming --------------------------------- */

test("renaming onto a sibling's name is refused", async () => {
  const tea = (await createCategory(scope, "Tea", "variable", office.id));

  await assert.rejects(async () => (await updateCategory(scope, tea.id, { name: "Coffee" })), /already/i);
  assert.equal((await listCategories(scope)).find((c) => c.id === tea.id)?.name, "Tea");
});

test("renaming onto a name held elsewhere in the tree is fine", async () => {
  const tea = (await listCategories(scope)).find((c) => c.name === "Tea")!;
  (await updateCategory(scope, tea.id, { name: "Stationery" }));

  assert.equal((await listCategories(scope)).find((c) => c.id === tea.id)?.name, "Stationery");
});

/* -------------------------------- moving ---------------------------------- */

test("MOVING A CATEGORY ONTO A SIBLING'S NAME IS REFUSED WITH A SENTENCE", async () => {
  /* The collision arriving sideways. Both parents already have a `Coffee`, so
     nothing can move — but a fresh one under neither can, until it tries. */
  const loose = (await createCategory(scope, "Coffee", "variable"));
  assert.equal(loose.parentId, null, "top level, and the only one at that level");

  await assert.rejects(async () => (await setParent(scope, loose.id, drinks.id)), /already has|already a/i);
  assert.equal((await listCategories(scope)).find((c) => c.id === loose.id)?.parentId, null,
    "and nothing was written");
});

test("moving somewhere with no clash still works", async () => {
  const mugs = (await createCategory(scope, "Mugs", "variable"));
  (await setParent(scope, mugs.id, office.id));

  assert.equal((await listCategories(scope)).find((c) => c.id === mugs.id)?.parentId, office.id);
});

test("promoting a child that would clash at top level is refused too", async () => {
  /* There is already a top-level `Coffee`. Promotion is the one move the tree
     module always allows, so the name check has to be a separate question. */
  const child = (await listCategories(scope)).find((c) => c.name === "Coffee" && c.parentId === office.id)!;

  await assert.rejects(async () => (await setParent(scope, child.id, null)), /already/i);
});

/* --------------------------- finding by name ------------------------------ */

test("A BARE NAME TWO CATEGORIES ANSWER TO RESOLVES TO NEITHER", async () => {
  /* khipu-private#79's fifth criterion, and until now it could not happen. A reconstructed
     line typed "Coffee" has no way to say which, and guessing moves a figure
     while saying nothing. */
  assert.equal(findByName((await listCategories(scope)), "Coffee"), null);
  assert.ok(findByName((await listCategories(scope)), "Food & drinks"), "an unshared name still resolves");
});

test("CREATE-OR-FIND REFUSES A NAME THAT ANSWERS TO TWO CATEGORIES", async () => {
  /* It backs the rule dialog and the model's accept path. Preferring the
     top-level namesake would be a decision nobody made and nothing afterwards
     could show; picking whichever sorted first is the same thing with worse
     odds. There are two `Office`s by now — the area, and the habit under
     Food & drinks — so the answer is to say so. */
  await assert.rejects(async () => (await upsertCategoryByName(scope, "Office", "variable")),
    /names 2 categories/i);
});

test("and finds the one, when there is exactly one", async () => {
  const found = (await upsertCategoryByName(scope, "Food & drinks", "variable"));

  assert.equal(found.id, drinks.id);
  assert.equal(found.created, false);
});

test("and creates a top-level one when there is none", async () => {
  const made = (await upsertCategoryByName(scope, "Postage", "variable"));

  assert.equal(made.created, true);
  assert.equal((await listCategories(scope)).find((c) => c.id === made.id)?.parentId, null);
});

/* ---------------------- the collision reached by a merge ------------------ */

test("MERGING TWO PARENTS THAT EACH HOLD THE SAME CHILD NAME IS REFUSED, IN THE PREVIEW", async () => {
  /* THE COLLISION khipu-private#87 CREATED. Under a user-wide unique slug this shape could
     not be built, so the merge path never had to think about it. Now both
     `Food & drinks` and `Office` can hold a `Coffee` — and merging one into the
     other re-parents a `Coffee` onto a parent that already has one.

     It reached SQLite: `UNIQUE constraint failed: categories.user_id,
     categories.parent_id, categories.slug`, a raw constraint string shown to a
     reader after a preview that said the merge was fine. Nothing was lost — the
     transaction rolled back — but the operation was impossible on exactly the
     shape the ticket set out to allow, and the screen offered it first. */
  const a = (await createCategory(scope, "Merge source", "variable"));
  const b = (await createCategory(scope, "Merge target", "variable"));
  (await createCategory(scope, "Espresso", "variable", a.id));
  (await createCategory(scope, "Espresso", "variable", b.id));

  const impact = (await categoryImpact(scope, [a.id], b.id));
  assert.equal(impact.blocked, true, "the preview has to know before the button is offered");
  assert.ok(impact.warnings.some((w) => /Espresso/.test(w)), "and name the child in the way");

  await assert.rejects(async () => (await mergeCategories(scope, [a.id], b.id)), /Espresso/);
  assert.ok((await listCategories(scope)).some((c) => c.id === a.id), "nothing was removed");
});

test("DELETING A PARENT WHOSE CHILD CLASHES AT TOP LEVEL IS REFUSED, NOT CRASHED", async () => {
  /* The same collision arriving through the cascade. Deleting a parent promotes
     its children, and a promoted child lands next to whatever is already there
     — so a child called `Petrol` under a top-level `Petrol` makes the whole
     delete fail on a unique index, which is khipu-private#73's promise breaking rather than
     bending. */
  (await createCategory(scope, "Petrol", "variable"));
  const car = (await createCategory(scope, "Car", "variable"));
  (await createCategory(scope, "Petrol", "variable", car.id));

  const impact = (await categoryImpact(scope, [car.id], null));
  assert.equal(impact.blocked, true);
  assert.ok(impact.warnings.some((w) => /Petrol/.test(w)));

  await assert.rejects(async () => (await mergeCategories(scope, [car.id], null)), /Petrol/);
  assert.ok((await listCategories(scope)).some((c) => c.id === car.id), "the parent is still there");
});

test("a merge whose children do not clash is unaffected", async () => {
  /* The ordinary case, which is nearly every case. */
  const a = (await createCategory(scope, "Plain source", "variable"));
  const b = (await createCategory(scope, "Plain target", "variable"));
  (await createCategory(scope, "Only child", "variable", a.id));

  const impact = (await categoryImpact(scope, [a.id], b.id));
  assert.equal(impact.blocked, false);
  (await mergeCategories(scope, [a.id], b.id));

  const moved = (await listCategories(scope)).find((c) => c.name === "Only child")!;
  assert.equal(moved.parentId, b.id, "re-parented, as before");
});

/* ---------------------- one slug rule, and only one ----------------------- */

test("NOTHING RE-IMPLEMENTS THE CATEGORY SLUG RULE", () => {
  /* khipu-private#87's last criterion, and the guard finding #4 would have been caught by.
     A name resolves to a row through `slugOf`, and every writer of a slug has
     to agree with every reader of one — `findByName` is correct only while they
     do. There were five copies of this one-liner before the epic; nothing would
     have failed loudly if one drifted, a name would simply have stopped
     matching the row it named, on one route in.

     THE PATTERN, NOT THE WORD, so a comment may still name it — the same
     distinction the `allowNegative` guard draws next door in
     `design-system.test.ts`. */
  const roots = ["src", "scripts"];
  const copy = /toLowerCase\(\)\s*\.replace\(\/\[\^a-z0-9\]\+\/g,\s*"-"\)/;

  const walk = (dir: string): string[] => readdirSync(join(process.cwd(), dir), {
    withFileTypes: true,
  }).flatMap((e) => {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) return walk(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });

  const offenders = roots.flatMap(walk)
    .filter((f) => f !== "src/lib/category-tree.ts")
    /* Tests included this file, which QUOTES the pattern to prove the guard
       fires. A test is not a write path, and one that cannot state what it is
       looking for is worse than one that is skipped. */
    .filter((f) => !f.includes("__tests__"))
    .filter((f) => copy.test(readFileSync(join(process.cwd(), f), "utf8")));

  /* `services/accounts.ts` (moved from the action, ADR-0009) slugs an ACCOUNT source key. Same characters, a
     different identity, and joining them would be a coincidence mistaken for a
     rule — so it is named here rather than silently matched. */
  assert.deepEqual(offenders, ["src/services/accounts.ts"],
    "a second copy of the Category slug rule is back:\n  " + offenders.join("\n  "));
});

test("…and the guard would notice one", () => {
  const copy = /toLowerCase\(\)\s*\.replace\(\/\[\^a-z0-9\]\+\/g,\s*"-"\)/;

  assert.ok(copy.test('const slug = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, "-");'));
  assert.ok(!copy.test('import { slugOf } from "@/lib/category-tree";'));
  assert.ok(!copy.test("/* the slug rule lives in category-tree */"), "a comment may name it");
});
