import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor, type Scope } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   A month typed off a paper statement, and where its lines belong in the tree.

   `period_lines` HAS NO CATEGORY ID COLUMN AND IS NOT GETTING ONE. khipu-private#71's last
   acceptance criterion was "no migration to the rollup or to reconstructed
   months", and the reason is in the rows themselves: somebody sat with a PDF
   and typed "Coffee" months before the Category called Coffee existed. There is
   no id to store. So the only join available is the name, and khipu-private#79 is that join.

   WHAT THESE TESTS ARE ACTUALLY GUARDING is the difference between WHERE a line
   sits and WHAT it sums to. Matching a name to a Subcategory moves a line under
   a parent on screen; it must not move a euro. The reconstructed months are the
   only record of the period before the importers existed, so a rollup that
   restated one would be rewriting history that cannot be re-derived from
   anything — and it would do it silently, because a total that is wrong by a
   line still looks like a total. The before/after around the reparenting below
   is that assertion written as arithmetic rather than as an argument.

   NO TRANSACTIONS ARE SEEDED FOR THESE MONTHS, deliberately. A reconstructed
   month with imported transactions beside it is the `coversSources` shadowing
   problem, which has its own tests; mixing the two here would mean a failure
   could be either. What is under test is the aggregate on its own.

   ---------------------------------------------------------------------------
   khipu-private#143 MOVED THE FIXTURES ONTO THE PORT SO THESE FIGURES ARE ASSERTED ON BOTH
   ADAPTERS. Not one expected number changed. `rollup-currency.test.ts` carries
   the argument for why a fixture that branches on the adapter was rejected.

   THE READ THIS FILE EXERCISES IS THE ONE THE PORT HAD TO ADD FOR IT.
   `Reporting.categoryNodes()` is four columns of every category, which the
   rollup hands to `findByName` — because slugging and comparing names is
   TypeScript's job and not a thing to write twice in SQL. A `parent_id` column
   aliased to `parentId` is also where Postgres would have folded the identifier
   to lower case and returned every category as top level, with no error; the
   quoting in `category-nodes.sql` is what stops that, and the first two tests
   below are what would catch it.
--------------------------------------------------------------------------- */

/* One user per shape of tree. The seed is module level and runs once, so two
   scenarios sharing a user would mean the ambiguity fixture decided what the
   nesting fixture could be called. */
const NESTED = "c0ffee00-7001-4001-8001-000000000079";
const AMBIGUOUS = "c0ffee00-7002-4002-8002-000000000079";
const FLAT = "c0ffee00-7003-4003-8003-000000000079";

async function user(id: string, email: string) {
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email });
  return scope;
}

function category(
  scope: Scope, name: string, slug: string, bucket: string, parentId: string | null = null,
) {
  return scope.store.categories
    .create({ name, slug, bucket, parentId, sortOrder: 1 })
    .then((c) => c.id);
}

/** A month nobody imported: a stored period and the lines somebody typed into it. */
function reconstruct(
  scope: Scope, key: string, netIncome: number,
  lines: Array<{ category: string; bucket: string; amount: number }>,
) {
  /* THE HEADER AND THE LINES IN ONE CALL, which is the shape `PeriodWrites` was
     given rather than a convenience for this file: a period with no lines is
     skipped by the rollup entirely, so landing one write and losing the other
     produces a month that exists in the table and nowhere on screen. */
  return scope.store.periods
    .create({ key, label: key, netIncome, source: "manual" }, lines)
    .then((p) => p.id);
}

const monthOf = async (scope: Scope, key: string) => {
  const p = (await mergedPeriods(scope)).find((x) => x.id === key);
  assert.ok(p, `${key} is missing from the rollup entirely`);
  return p;
};

const lineOf = async (scope: Scope, key: string, category: string) => {
  const l = (await monthOf(scope, key)).lines.find((x) => x.category === category);
  assert.ok(l, `no line called ${category} in ${key}`);
  return l;
};

/* --------------------------- a tree with a child -------------------------- */

const nested = await user(NESTED, "reconstructed-nested@example.invalid");
const drinks = await category(nested, "Food & drinks", "r79-drinks", "variable");
const coffee = await category(nested, "Coffee", "r79-coffee", "variable");
const transport = await category(nested, "Transport", "r79-transport", "variable");

/* THE NAMES ARE TYPED THE WAY A HUMAN TYPES THEM — a trailing space, a lower
   case initial — because that is the whole reason the match is on the slug and
   not on the bytes. The two sides were written months apart. */
await reconstruct(nested, "2021-03", 4_000, [
  { category: "coffee ", bucket: "variable", amount: 120 },
  { category: "Food & drinks", bucket: "variable", amount: 300 },
  /* A BUCKET THAT DISAGREES WITH THE CATEGORY'S, on purpose. Whoever typed the
     month filed Transport as fixed; the Category says variable. Matching must
     not take the opportunity to correct that — the bucket is what the savings
     rate is computed from, and restating it would move the rate on a month
     whose only record is this row. */
  { category: "Transport", bucket: "fixed", amount: 90 },
  { category: "Parking meters", bucket: "variable", amount: 45 },
]);

/* The arithmetic of the month as it stands BEFORE anything is nested — read
   once, up front, so the assertions below compare against a recorded fact
   rather than against a recomputation of the same expression. */
const before = await monthOf(nested, "2021-03");
const total = (p: { lines: Array<{ amount: number }> }) =>
  p.lines.reduce((sum, l) => sum + l.amount, 0);
const byBucket = (p: { lines: Array<{ bucket: string; amount: number }> }) => {
  const out: Record<string, number> = {};
  for (const l of p.lines) out[l.bucket] = (out[l.bucket] ?? 0) + l.amount;
  return out;
};
const totalBefore = total(before);
const bucketsBefore = byBucket(before);
const amountsBefore = Object.fromEntries(before.lines.map((l) => [l.category, l.amount]));

/* Coffee becomes a Subcategory of Food & drinks. Written through the repository
   rather than through `setParent` so the test exercises the rollup and not the
   writer — and because the buckets already agree, which is what `setParent`
   would otherwise be here to enforce. */
await nested.store.categories.update(coffee, { parentId: drinks });

test(`the figures below are the ${adapter} adapter's`, () => {
  // See `rollup-currency.test.ts` for why every parity file states this.
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("a hand-entered line naming a Subcategory is matched to it", async () => {
  assert.equal((await lineOf(nested, "2021-03", "coffee ")).categoryId, coffee);
});

test("a hand-entered line naming a Parent category is matched to the parent, not to a child", async () => {
  const line = await lineOf(nested, "2021-03", "Food & drinks");
  assert.equal(line.categoryId, drinks);
  assert.notEqual(
    line.categoryId, coffee,
    "the parent's line landed on its child — a parent is not the sum of its children here, "
    + "it has spend of its own",
  );
});

test("an unmatched name stays a top-level line, and creates no Category", async () => {
  const line = await lineOf(nested, "2021-03", "Parking meters");
  assert.equal(
    line.categoryId, undefined,
    "a name the tree does not know acquired an id — it must stay top level, because "
    + "refusing it would block a reconstruction and guessing would move a figure",
  );
  assert.equal(line.amount, 45, "an unmatched line must still be counted, not dropped");

  /* READ BACK THROUGH THE SAME PORT THE ROLLUP READS, which is the read that
     would be wrong if a name had grown a category. `categoryNodes` is scoped to
     this user by the query, so this counts only this fixture's tree. */
  const names = (await nested.store.reports.categoryNodes()).map((c) => c.name).sort();
  assert.deepEqual(
    names, ["Coffee", "Food & drinks", "Transport"],
    "reading a month created a Category — a typo in a reconstruction would grow the list",
  );
});

test("nesting a Category changes where a reconstructed line sits, never what the month sums to", async () => {
  const after = await monthOf(nested, "2021-03");

  assert.equal(total(after), totalBefore, "the month's spend moved when Coffee gained a parent");
  assert.deepEqual(byBucket(after), bucketsBefore, "a bucket total moved, so the savings rate did");
  assert.deepEqual(
    Object.fromEntries(after.lines.map((l) => [l.category, l.amount])), amountsBefore,
    "a line's own figure changed",
  );
  assert.equal(after.netIncome, before.netIncome, "the month's income moved");
  assert.equal(after.lines.length, before.lines.length, "matching merged or split a line");

  /* And the bucket the typist chose survived the match. */
  assert.equal((await lineOf(nested, "2021-03", "Transport")).bucket, "fixed");
  assert.equal((await lineOf(nested, "2021-03", "Transport")).categoryId, transport);
});

/* ------------------- two children with the same name --------------------- */

/* THE APP'S OWN CREATE PATH CANNOT BUILD THIS TODAY — `createCategory` refuses a
   name whose slug already exists, whoever the parent is. It is written through
   the repository here because the rows can still arrive that way: an import, a
   restore, or the day that uniqueness is relaxed to per-parent, which is the
   natural next request for a tree. The point of the test is that the rollup
   does not depend on the constraint holding. */
const ambiguous = await user(AMBIGUOUS, "reconstructed-ambiguous@example.invalid");
const home = await category(ambiguous, "Home", "r79-home", "variable");
const office = await category(ambiguous, "Office", "r79-office", "variable");
await category(ambiguous, "Coffee", "r79-coffee-home", "variable", home);
await category(ambiguous, "Coffee", "r79-coffee-office", "variable", office);

await reconstruct(ambiguous, "2021-04", 3_000, [
  { category: "Coffee", bucket: "variable", amount: 75 },
]);

test("two Subcategories of one name leave a hand-entered line top level rather than guessing", async () => {
  const line = await lineOf(ambiguous, "2021-04", "Coffee");
  assert.equal(
    line.categoryId, undefined,
    "a bare name that two Categories answer to was resolved to one of them — a line under "
    + "the wrong parent moves a figure and says nothing about having done so",
  );
  assert.equal(line.amount, 75, "the ambiguous line was dropped instead of left where it was");
});

/* ------------------------ a tree with no children ------------------------ */

const flat = await user(FLAT, "reconstructed-flat@example.invalid");
await category(flat, "Groceries", "r79-groceries", "variable");
await category(flat, "Rent", "r79-rent", "fixed");

await reconstruct(flat, "2021-05", 2_500, [
  { category: "Groceries", bucket: "variable", amount: 400 },
  { category: "Rent", bucket: "fixed", amount: 1_200 },
  { category: "Bicycle repairs", bucket: "variable", amount: 60 },
]);

test("a database with no Subcategories reconstructs a month exactly as it always has", async () => {
  const month = await monthOf(flat, "2021-05");

  /* Every category is top level, so nothing can be re-placed and the month has
     to come back as it was authored: the same lines, the same buckets, the same
     figures, biggest first. */
  assert.deepEqual(
    month.lines.map((l) => ({ category: l.category, bucket: l.bucket, amount: l.amount })),
    [
      { category: "Rent", bucket: "fixed", amount: 1_200 },
      { category: "Groceries", bucket: "variable", amount: 400 },
      { category: "Bicycle repairs", bucket: "variable", amount: 60 },
    ],
  );
  assert.equal(month.netIncome, 2_500);
  assert.equal(month.coverage, "full");
  assert.equal(
    month.lines.find((l) => l.category === "Bicycle repairs")?.categoryId, undefined,
    "a name with no Category behind it must stay unmatched even in a flat tree",
  );
});
