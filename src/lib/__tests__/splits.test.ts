import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { getSplits, setSplits, SplitError } from "@/db/allocations";
import { categoryStats, listCategories } from "@/lib/categories";
import { mergedPeriods } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   One payment, more than one purpose.

   The interesting failures are not "does it store two rows". They are:

     · does the money still ADD UP after splitting (nothing created, nothing
       lost, the parent untouched so the bank still reconciles), and
     · does every aggregation see the parts, or does one of them quietly keep
       reading the parent and report a number that looks fine?

   The second is why the allocations view exists, so it is what most of these
   assert — against the real rollup and the real category statistics rather
   than against the view directly.

   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. It used to build its users, accounts, categories and transactions
   with the SQLite query builder off `@/db`, and read the parent transaction and
   the raw allocation count back the same way, so `npm run test:pg` could not get
   past the first split and `scripts/pg-pending.txt` listed it for exactly that
   reason. Not one assertion below is changed; only where the rows come from.
   `reports.allocationsById` replaces the literal `SELECT COUNT(*) FROM
   transaction_allocations`, and it is a better fit than the raw count ever was:
   it reads the SAME view every other assertion in this file reads, and it says
   which allocation survived (one row, `splitId` null) rather than merely how
   many there were.
--------------------------------------------------------------------------- */

const USER = "5b117000-5555-4555-8555-555555555555";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "splits@example.invalid", name: "Ada Lovelace" });

const account = (await scope.store.accounts.create({
  sourceKey: "sp-ing", name: "Girokonto", institution: "ing", kind: "checking",
})).id;

async function category(name: string, bucket: string, order: number) {
  return (await scope.store.categories.create({
    name, slug: `sp-${order}`, bucket, sortOrder: order,
  })).id;
}
const instalment = await category("Brazil property instalment", "invest", 1);
const caixinha = await category("Nubank caixinha", "invest", 2);
const groceries = await category("Groceries", "variable", 3);

let seq = 0;
async function tx(amount: number, date = "2025-05-15", categoryId: string | null = null) {
  return (await scope.store.transactions.create({
    accountId: account, date, amount, currency: "EUR",
    description: "Ada Lovelace", counterparty: "Ada Lovelace",
    externalId: `sp-${seq++}`, categoryId,
  })).id;
}

test("a split leaves the bank's own figure untouched", async () => {
  /* THE WHOLE DESIGN RESTS ON THIS. The obvious implementation rewrites the
     parent to €400 and inserts a €1,000 sibling — which breaks reconciliation
     against the statement, and breaks re-import, because the ING adapter keys
     on (date, amount, balance) and would not recognise the row. */
  const id = await tx(-1400);
  await setSplits(scope, id, [
    { categoryId: instalment, amount: -400 },
    { categoryId: caixinha, amount: -1000 },
  ]);

  const parent = (await scope.store.transactions.find(id))!;
  assert.equal(parent.amount, -1400, "the parent's amount was rewritten");
  assert.equal(parent.categoryId, null,
    "the parent kept a category, which is now a second answer the totals ignore");
  assert.equal((await getSplits(scope, id)).length, 2);
});

test("the parts must add up to the parent, exactly", async () => {
  const id = await tx(-1400);
  await assert.rejects(
    () => setSplits(scope, id, [
      { categoryId: instalment, amount: -400 },
      { categoryId: caixinha, amount: -900 },
    ]),
    (e: Error) => e instanceof SplitError && /unallocated/.test(e.message),
    "€100 was allowed to vanish from every total",
  );
  await assert.rejects(
    () => setSplits(scope, id, [
      { categoryId: instalment, amount: -400 },
      { categoryId: caixinha, amount: -1100 },
    ]),
    (e: Error) => e instanceof SplitError && /over/.test(e.message),
    "€100 was allowed to appear from nowhere",
  );
  assert.equal((await getSplits(scope, id)).length, 0, "a rejected split was written anyway");
});

test("every part runs the same direction as the parent", async () => {
  // −1500 and +100 sums to −1400 and means something nobody intended.
  const id = await tx(-1400);
  await assert.rejects(
    () => setSplits(scope, id, [
      { categoryId: instalment, amount: -1500 },
      { categoryId: caixinha, amount: 100 },
    ]),
    (e: Error) => e instanceof SplitError && /money out/.test(e.message),
  );
});

test("a one-part split is refused — that is just a category", async () => {
  const id = await tx(-1400);
  await assert.rejects(
    () => setSplits(scope, id, [{ categoryId: instalment, amount: -1400 }]),
    (e: Error) => e instanceof SplitError && /at least two/.test(e.message),
  );
});

test("clearing the splits restores the transaction as one allocation", async () => {
  const id = await tx(-600);
  await setSplits(scope, id, [
    { categoryId: groceries, amount: -250 },
    { categoryId: instalment, amount: -350 },
  ]);
  assert.equal((await getSplits(scope, id)).length, 2);

  await setSplits(scope, id, []);
  assert.equal((await getSplits(scope, id)).length, 0, "the splits survived being cleared");

  /* THE VIEW ITSELF, ASKED FOR THIS TRANSACTION BY ID — the same read the
     property screen uses to re-describe a dismissed charge. A transaction that
     went back to being its own single allocation is exactly one row here, with
     `splitId` null; two rows would mean the clear left a stray part behind, and
     zero would mean the transaction stopped being an allocation at all. */
  const rows = await scope.store.reports.allocationsById([id], []);
  assert.equal(rows.length, 1, "the transaction did not go back to being its own allocation");
  assert.equal(rows[0]!.splitId, null);
});

test("splitting cannot reach another user's transaction", async () => {
  const other = "5b117999-6666-4666-8666-666666666666";
  await scopeFor(other).store.users.ensure({ email: "othersplit@example.invalid" });
  const mine = await tx(-100);
  await assert.rejects(
    () => setSplits(scopeFor(other), mine, [
      { categoryId: null, amount: -60 }, { categoryId: null, amount: -40 },
    ]),
    (e: Error) => e instanceof SplitError && /No such transaction/.test(e.message),
    "one user split another user's payment",
  );
  assert.equal((await getSplits(scope, mine)).length, 0);
});

test("THE POINT: the cashflow rollup attributes each part to its own category", async () => {
  /* Against the transactions table this passes for the wrong reason — the
     whole €1,400 lands in one category and the month's total is still right,
     so only the per-category figures are wrong. Both are asserted. */
  const owner = "5b117aaa-7777-4777-8777-777777777777";
  const sc = scopeFor(owner);
  await sc.store.users.ensure({ email: "rollupsplit@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "rs-ing", name: "Giro", institution: "ing", kind: "checking",
  })).id;
  const inst = (await sc.store.categories.create({
    name: "Instalment", slug: "rs-inst", bucket: "fixed", sortOrder: 1,
  })).id;
  const pot = (await sc.store.categories.create({
    name: "Savings pot", slug: "rs-pot", bucket: "invest", sortOrder: 2,
  })).id;

  await sc.store.transactions.create({
    accountId: acct, date: "2025-05-25", amount: 5000, currency: "EUR",
    description: "Salary", externalId: "rs-in",
  });
  const combined = (await sc.store.transactions.create({
    accountId: acct, date: "2025-05-15", amount: -1400, currency: "EUR",
    description: "Wise", counterparty: "Wise", externalId: "rs-out",
  })).id;

  await setSplits(sc, combined, [
    { categoryId: inst, amount: -400 },
    { categoryId: pot, amount: -1000 },
  ]);

  const month = (await mergedPeriods(sc)).find((p) => p.id === "2025-05");
  assert.ok(month, "no May period was produced");

  const byName = new Map(month.lines.map((l) => [l.category, l.amount]));
  assert.equal(byName.get("Instalment"), 400,
    "the instalment part did not reach the rollup on its own");
  assert.equal(byName.get("Savings pot"), 1000,
    "the savings part did not reach the rollup on its own");

  // And the two parts together are still exactly what left the account.
  const total = month.lines.reduce((n, l) => n + l.amount, 0);
  assert.equal(total, 1400, "splitting created or destroyed money");

  // The bucket split is the reason any of this matters: €1,000 of that payment
  // is saving, and before splits the whole €1,400 wore one bucket.
  const invest = month.lines.filter((l) => l.bucket === "invest")
    .reduce((n, l) => n + l.amount, 0);
  assert.equal(invest, 1000, "the saving half was not counted as saving");
});

test("category statistics and history counts see the parts too", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2025-06-15T00:00:00Z") });
  const owner = "5b117bbb-8888-4888-8888-888888888888";
  const sc = scopeFor(owner);
  await sc.store.users.ensure({ email: "statsplit@example.invalid" });
  const acct = (await sc.store.accounts.create({
    sourceKey: "ss-ing", name: "Giro", institution: "ing", kind: "checking",
  })).id;
  const pot = (await sc.store.categories.create({
    name: "Pot", slug: "ss-pot", bucket: "invest", sortOrder: 1,
  })).id;
  const other = (await sc.store.categories.create({
    name: "Other", slug: "ss-oth", bucket: "variable", sortOrder: 2,
  })).id;

  let n = 0;
  for (const m of ["03", "04", "05"]) {
    const id = (await sc.store.transactions.create({
      accountId: acct, date: `2025-${m}-15`, amount: -1400, currency: "EUR",
      description: "Wise", externalId: `ss-${n++}`,
    })).id;
    await setSplits(sc, id, [
      { categoryId: pot, amount: -1000 },
      { categoryId: other, amount: -400 },
    ]);
  }

  const stats = (await categoryStats(sc));
  const potStats = stats.find((x) => x.categoryId === pot);
  assert.ok(potStats, "a category used only inside splits reported no history at all");
  assert.equal(potStats.months, 3);
  assert.equal(potStats.typical, 1000, "the average used the split part, not the whole transaction");

  // And the category list's history count, which drives "safe to delete?".
  const listed = (await listCategories(sc)).find((c) => c.id === pot)!;
  assert.equal(listed.transactions, 3,
    "a category used only inside splits looked unused, and so looked safe to delete");
});
