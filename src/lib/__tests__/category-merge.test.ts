import assert from "node:assert/strict";
import { test } from "node:test";
import { setSplits } from "@/db/allocations";
import { scopeFor } from "@/lib/scope";
import {
  categoryImpact, createCategory, deleteCategory, listCategories, mergeCategories,
} from "@/lib/categories";

/* ---------------------------------------------------------------------------
   Deleting and merging a Category that has children.

   THE SCREEN ALREADY PROMISES THIS AND COULD NOT KEEP IT. "Deleting one asks
   where its history should go and shows you exactly what will move before it
   moves — nothing is lost by accident." A parent with children was the case the
   promise did not cover: the FK promoted the children on delete, which is
   right, and nothing on the preview said so; and a merge re-pointed the
   transactions and ORPHANED the children, scattering a group the reader had
   built to the top level with no mention of it either.

   SO EVERY TEST HERE IS PAIRED. What the preview says, and then what the apply
   does — because the two-step is the feature, and a preview that is right about
   an apply that is wrong is the same failure as saying nothing.

   A CATEGORY WITH NO CHILDREN BEHAVES EXACTLY AS IT DOES TODAY, asserted first
   and asserted again for the merge, because most Categories will never have a
   child and this whole file has to be invisible to them.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. It built its users, accounts, transactions and rules with the
   SQLite query builder off `@/db`, so `npm run test:pg` could not get past the
   first line — and `scripts/pg-pending.txt` listed it for exactly that reason.
   ADR-0004: "The suite's value is that flipping one environment variable
   re-runs every existing assertion against a different database." Not one
   assertion below is changed; only where the rows come from.

   AT MODULE SCOPE, WITH TOP-LEVEL `await`. The tests share one parent-and-two-
   children family per case and the ids have to exist before the first `test()`
   registers. `module: "esnext"` makes that legal, and node:test awaits the
   module before running anything in it.
--------------------------------------------------------------------------- */

const USER = "99999999-9999-4999-8999-999999999973";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "merge@example.invalid" });

const accountId = (await scope.store.accounts.create({
  sourceKey: "mrg-acct", name: "Current", institution: "bank", kind: "checking",
})).id;

let seq = 0;
const spend = async (categoryId: string | null, amount = 10) =>
  (await scope.store.transactions.create({
    accountId, date: "2024-03-05", amount: -amount, currency: "EUR",
    description: `spend ${seq}`, externalId: `mrg-${seq++}`, categoryId,
  })).id;

const rule = async (categoryId: string, pattern: string) =>
  (await scope.store.rules.create({
    categoryId, pattern, matchField: "description", priority: 50,
  })).id;

const row = async (id: string) => (await listCategories(scope)).find((c) => c.id === id);

/** A fresh parent with two children, named per test so the cases stay apart. */
async function family(prefix: string, bucket = "variable") {
  const parent = (await createCategory(scope, `${prefix}`, bucket));
  const a = (await createCategory(scope, `${prefix} A`, bucket, parent.id));
  const b = (await createCategory(scope, `${prefix} B`, bucket, parent.id));
  return { parent, a, b };
}

/* ----------------------------- the no-op --------------------------------- */

test("A CHILDLESS CATEGORY IS UNCHANGED BY ALL OF THIS, deleted or merged", async () => {
  /* The state every existing database is in, and the criterion this file is
     most at risk of breaking: the new fields have to be empty rather than
     absent, so a caller reading them does not have to know whether the feature
     applies. */
  const lonely = (await createCategory(scope, "Lonely", "variable"));
  await spend(lonely.id);
  const into = (await createCategory(scope, "Somewhere", "variable"));

  const del = (await categoryImpact(scope, [lonely.id], null));
  assert.deepEqual(del.children, []);
  assert.equal(del.childrenInto, null);
  assert.equal(del.childTransactions, 0);
  assert.equal(del.transactions, 1, "its own history, counted as it always was");

  const mrg = (await categoryImpact(scope, [lonely.id], into.id));
  assert.deepEqual(mrg.children, []);
  assert.equal(mrg.childrenInto, null);
  assert.equal(mrg.childTransactions, 0);

  (await mergeCategories(scope, [lonely.id], into.id));
  assert.equal((await row(lonely.id)), undefined);
  assert.equal((await row(into.id))!.transactions, 1);
});

/* ------------------------------ deleting --------------------------------- */

test("THE DELETE PREVIEW SAYS THE CHILDREN ARE PROMOTED, and how many", async () => {
  /* The FK has always promoted them. Nothing said so, which is the half that
     makes "nothing is lost by accident" a promise rather than a hope — a reader
     looking at a parent with four subcategories under it has no way to know
     whether the delete button takes four Categories or one. */
  const { parent, a, b } = (await family("Travel"));
  await spend(parent.id);
  await spend(a.id);
  await spend(a.id);
  await spend(b.id);

  const impact = (await categoryImpact(scope, [parent.id], null));

  assert.deepEqual(impact.children.map((c) => c.name).sort(), ["Travel A", "Travel B"]);
  assert.equal(impact.childrenInto, null, "top level, because there is nowhere else");
  assert.equal(impact.childTransactions, 3, "the history that stays with them");
  assert.equal(impact.transactions, 1, "and the parent's own, which is what re-points");

  /* Nothing has happened yet — the preview is a read. */
  assert.equal((await row(a.id))!.parentId, parent.id);
});

test("A PROMOTED CHILD KEEPS ITS OWN BUCKET — there is no parent to inherit from", async () => {
  /* Reverting to whatever it was created with would restore a value the reader
     has not seen since it was filed under this parent. */
  const { parent, a, b } = (await family("Wellbeing", "fixed"));

  const impact = (await categoryImpact(scope, [parent.id], null));
  for (const c of impact.children) {
    assert.equal(c.bucket, "fixed");
    assert.equal(c.toBucket, "fixed", "promotion is not a bucket move");
  }

  (await deleteCategory(scope, parent.id, null));

  assert.equal((await row(parent.id)), undefined, "the parent is gone");
  for (const k of [a, b]) {
    assert.equal((await row(k.id))!.parentId, null, `${k.name} was promoted`);
    assert.equal((await row(k.id))!.bucket, "fixed", `${k.name} kept its bucket`);
  }
});

test("a promoted child keeps its own transactions, rules and budget", async () => {
  const { parent, a } = (await family("Learning"));
  await spend(a.id);
  const rid = await rule(a.id, "/udemy/i");

  (await deleteCategory(scope, parent.id, null));

  assert.equal((await row(a.id))!.transactions, 1);
  assert.equal((await scope.store.rules.find(rid))!.categoryId, a.id,
    "a rule on the CHILD points at a category that still exists, so it must not move");
});

/* ------------------------------- merging --------------------------------- */

test("MERGING RE-PARENTS THE CHILDREN RATHER THAN SCATTERING THEM", async () => {
  /* This is the defect. The transactions moved, the rules moved, and the
     children were left to the FK's `set null` — so merging "Food & drinks" into
     "Essentials" broke the group apart and put its subcategories back at top
     level, silently. */
  const { parent, a, b } = (await family("Hobbies"));
  const into = (await createCategory(scope, "Leisure", "variable"));
  await spend(parent.id);
  await spend(a.id);

  const impact = (await categoryImpact(scope, [parent.id], into.id));
  assert.equal(impact.childrenInto?.id, into.id);
  assert.equal(impact.childrenInto?.name, "Leisure");
  assert.deepEqual(impact.children.map((c) => c.name).sort(), ["Hobbies A", "Hobbies B"]);
  assert.equal(impact.childTransactions, 1);

  /* Still a read. */
  assert.equal((await row(a.id))!.parentId, parent.id);

  (await mergeCategories(scope, [parent.id], into.id));

  assert.equal((await row(parent.id)), undefined);
  for (const k of [a, b]) assert.equal((await row(k.id))!.parentId, into.id, `${k.name} moved under Leisure`);
  assert.equal((await row(into.id))!.transactions, 1, "the parent's own history came across");
  assert.equal((await row(a.id))!.transactions, 1, "the child's stayed the child's");
});

test("A MOVED CHILD'S BUCKET CHANGE IS NAMED, like any other bucket change", async () => {
  /* A subcategory carries a copy of its parent's Bucket, so re-parenting it
     across Buckets rewrites what its past months COUNT AS — the same event the
     re-parent preview already names, reached through a different door. */
  const { parent, a } = (await family("Courses", "variable"));
  const into = (await createCategory(scope, "Insurance & fees", "fixed"));
  await spend(a.id);
  await spend(a.id);

  const impact = (await categoryImpact(scope, [parent.id], into.id));

  const child = impact.children.find((c) => c.id === a.id)!;
  assert.equal(child.bucket, "variable");
  assert.equal(child.toBucket, "fixed", "it takes the destination's bucket");
  assert.equal(child.transactions, 2, "and this much history re-buckets with it");
  assert.ok(
    impact.warnings.some((w) => /bucket/i.test(w)),
    "moving a whole group into another bucket has to be flagged",
  );

  (await mergeCategories(scope, [parent.id], into.id));
  assert.equal((await row(a.id))!.bucket, "fixed", "the stored copy followed the new parent");
});

test("merging within one bucket moves the children and re-buckets nothing", async () => {
  const { parent, a } = (await family("Pets", "variable"));
  const into = (await createCategory(scope, "Household", "variable"));

  const impact = (await categoryImpact(scope, [parent.id], into.id));
  for (const c of impact.children) assert.equal(c.bucket, c.toBucket);

  (await mergeCategories(scope, [parent.id], into.id));
  assert.equal((await row(a.id))!.bucket, "variable");
  assert.equal((await row(a.id))!.parentId, into.id);
});

test("MERGING INTO A SUBCATEGORY PROMOTES THE CHILDREN, because one level is the limit", async () => {
  /* The destination is legal — history can be filed anywhere — but it cannot
     take children of its own without making the two-level tree the whole
     feature refuses. Promotion is the honest outcome, and the preview says
     "top level" rather than naming a parent that could not hold them. */
  const other = (await createCategory(scope, "Transport", "variable"));
  const bike = (await createCategory(scope, "Bike", "variable", other.id));
  const { parent, a } = (await family("Commute"));

  const impact = (await categoryImpact(scope, [parent.id], bike.id));
  assert.equal(impact.childrenInto, null, "Bike is itself a subcategory");
  assert.deepEqual(impact.children.map((c) => c.name).sort(), ["Commute A", "Commute B"]);
  for (const c of impact.children) assert.equal(c.toBucket, c.bucket, "promotion keeps the bucket");

  (await mergeCategories(scope, [parent.id], bike.id));

  assert.equal((await row(a.id))!.parentId, null);
  assert.equal((await row(bike.id))!.parentId, other.id, "the destination did not move");
});

test("MERGING A PARENT INTO ITS OWN CHILD leaves that child holding its siblings", async () => {
  /* "This whole group is really just Coffee" is a real thing to mean. The
     destination is promoted by the same FK that promotes any child of a deleted
     parent, and the siblings land under it — so the group survives with a new
     head instead of being flattened. */
  const { parent, a, b } = (await family("Subscriptions"));
  await spend(parent.id);

  const impact = (await categoryImpact(scope, [parent.id], a.id));
  assert.equal(impact.childrenInto?.id, a.id);
  assert.deepEqual(impact.children.map((c) => c.id), [b.id],
    "the destination is not offered as a child of itself");

  (await mergeCategories(scope, [parent.id], a.id));

  assert.equal((await row(a.id))!.parentId, null, "promoted, because its parent is gone");
  assert.equal((await row(b.id))!.parentId, a.id, "and its sibling came with it");
  assert.equal((await row(a.id))!.transactions, 1);
});

test("a child named in the merge is removed with the parent, not re-parented", async () => {
  /* Selecting both a parent and one of its children means both are going away.
     Re-parenting a row that is about to be deleted would be a write with no
     reader, and counting it in `children` would tell the reader something
     survives that does not. */
  const { parent, a, b } = (await family("Gifts"));
  const into = (await createCategory(scope, "Presents", "variable"));

  const impact = (await categoryImpact(scope, [parent.id, a.id], into.id));
  assert.deepEqual(impact.children.map((c) => c.id), [b.id]);

  (await mergeCategories(scope, [parent.id, a.id], into.id));
  assert.equal((await row(a.id)), undefined, "it was named, so it went");
  assert.equal((await row(b.id))!.parentId, into.id);
});

test("RULES POINTING AT ANYTHING THAT GOES AWAY ARE RE-POINTED, as they already are", async () => {
  const { parent, a } = (await family("Media"));
  const into = (await createCategory(scope, "Entertainment", "variable"));
  const onParent = await rule(parent.id, "/netflix/i");
  const onChild = await rule(a.id, "/spotify/i");

  const impact = (await categoryImpact(scope, [parent.id], into.id));
  assert.equal(impact.rules, 1, "only the rules on what is being removed move");

  (await mergeCategories(scope, [parent.id], into.id));

  assert.equal((await scope.store.rules.find(onParent))!.categoryId, into.id);
  assert.equal((await scope.store.rules.find(onChild))!.categoryId, a.id,
    "the child survives, so its rule must keep pointing at it");
});

/* ------------------------- what the count promises ------------------------ */

test("A SPLIT PART MOVES WITH THE TRANSACTION IT IS PART OF", async () => {
  /* THE PREVIEW COUNTED THESE AND THE MERGE DID NOT MOVE THEM. `listCategories`
     counts history through `transaction_allocations`, so a category used only
     as one half of a split still reports its transactions — and the merge
     updated `transactions` and `rules` and left `transaction_splits` to the
     FK's `set null`. So the preview said "3 transactions move to X", one of
     them was a split part, and that part came out uncategorised instead.
     Silently, and in the direction the whole two-step exists to rule out. */
  const from = (await createCategory(scope, "Notary", "variable"));
  const into = (await createCategory(scope, "Fees", "variable"));
  const other = (await createCategory(scope, "Deed", "variable"));

  const txId = await spend(null, 100);
  await setSplits(scope, txId, [
    { categoryId: from.id, amount: -60 },
    { categoryId: other.id, amount: -40 },
  ]);

  const impact = (await categoryImpact(scope, [from.id], into.id));
  assert.equal(impact.transactions, 1, "the split part is history, and is counted as such");

  (await mergeCategories(scope, [from.id], into.id));

  const parts = await scope.store.splits.list(txId);
  assert.deepEqual(
    parts.map((p) => p.categoryId).sort(),
    [into.id, other.id].sort(),
    "the part the preview counted was uncategorised instead of moved",
  );
  assert.equal((await row(into.id))!.transactions, 1, "and the destination shows what it was promised");
});

test("WHETHER A MERGE IS POSSIBLE IS A FIELD, not a substring of a sentence", async () => {
  /* It was read twice, out of the human-facing copy, with two different
     substrings: the server threw on `w.includes("cannot be merged into
     itself")` and the confirm button disabled itself on `w.includes("cannot be
     merged")`. Rewording that sentence — or translating it — would have
     silently unblocked one, or both, and the failure would be a merge that
     should not have been offered rather than an error anybody could see.

     The sentence is still there, because the reader needs it. It is just no
     longer load-bearing. */
  const cats = (await listCategories(scope));
  const self = cats[0]!;

  const blocked = (await categoryImpact(scope, [self.id], self.id));
  assert.equal(blocked.blocked, true);
  assert.ok(blocked.warnings.some((w) => /itself/.test(w)), "and it still says why");

  const fine = (await categoryImpact(scope, [self.id], cats[1]!.id));
  assert.equal(fine.blocked, false);
});
