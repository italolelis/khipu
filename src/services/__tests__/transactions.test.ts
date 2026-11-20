import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { createCategory } from "@/lib/categories";
import { listTransactions, InvalidCursor, type TransactionsInput } from "@/services/transactions";
import { sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   THE CURSOR WALK (khipu-private#243). The property: following `next` until it is absent
   returns every row of the filtered set exactly once, in order, with no gap and
   no repeat — including across rows that share a date, which is where an
   OFFSET or a date-only cursor loses or doubles a row. Count and totals are
   asserted to describe the filtered set, never the page.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ email: `walk-${scope.userId}@example.invalid` });
const ctx = sessionContext(scope);
const acct = (await scope.store.accounts.create({ sourceKey: "w-a", name: "A", institution: null, kind: "checking", currency: "EUR" })).id;
const other = (await scope.store.accounts.create({ sourceKey: "w-b", name: "B", institution: null, kind: "checking", currency: "EUR" })).id;
const food = await createCategory(scope, "Food (243)", "variable");
const rent = await createCategory(scope, "Rent (243)", "fixed");

/* 5 dates x 8 rows: every date is a tie. */
const made: Array<{ id: number; date: string; amount: number; accountId: string; categoryId: string | null }> = [];
let n = 0;
for (let d = 1; d <= 5; d++) {
  for (let k = 0; k < 8; k++) {
    const accountId = n % 4 === 0 ? other : acct;
    const categoryId = n % 3 === 0 ? food.id : n % 3 === 1 ? rent.id : null;
    const amount = -(n + 1);
    const date = `2024-03-0${d}`;
    const row = await scope.store.transactions.create({
      accountId, date, amount, currency: "EUR", description: `Shop ${n % 2 ? "alpha" : "beta"} ${n}`,
      externalId: `w-${n++}`, categoryId,
    });
    made.push({ id: row.id, date, amount, accountId, categoryId });
  }
}
const ordered = (rows: typeof made) => [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

async function walk(filter: TransactionsInput["filter"], limit: number) {
  const seen: number[] = [];
  let cursor: string | undefined;
  let pages = 0;
  let first;
  do {
    const out = await listTransactions(ctx, { filter, limit, cursor });
    first ??= out;
    seen.push(...out.rows.map((r) => r.id));
    cursor = out.next ?? undefined;
    pages++;
    assert.ok(pages < 100, "the walk must terminate");
  } while (cursor);
  return { seen, first: first!, pages };
}

test("THE WALK RETURNS EVERY ROW ONCE, IN ORDER, ACROSS DATE TIES", async () => {
  for (const limit of [1, 3, 7, 8, 40, 50]) {
    const { seen } = await walk({}, limit);
    assert.deepEqual(seen, ordered(made).map((r) => r.id), `limit ${limit}`);
  }
});

test("COUNT AND TOTALS ARE THE FILTERED SET'S, NOT THE PAGE'S", async () => {
  const want = made.filter((r) => r.accountId === other);
  const { first, seen } = await walk({ accountId: other }, 3);
  assert.equal(first.rows.length, 3);
  assert.equal(first.total, want.length);
  assert.deepEqual(first.totals, [{ currency: "EUR", amount: want.reduce((s, r) => s + r.amount, 0) }]);
  assert.deepEqual(seen, ordered(want).map((r) => r.id));
});

test("FILTERS COMBINE: date range, category, bucket and text", async () => {
  const sel = made.filter((r) => r.date >= "2024-03-02" && r.date <= "2024-03-04" && r.categoryId === food.id);
  assert.deepEqual((await walk({ from: "2024-03-02", to: "2024-03-04", categoryId: food.id }, 4)).seen, ordered(sel).map((r) => r.id));

  const fixed = made.filter((r) => r.categoryId === rent.id);
  assert.deepEqual((await walk({ bucket: "fixed" }, 5)).seen, ordered(fixed).map((r) => r.id));
  assert.deepEqual((await walk({ bucket: "fixed", accountId: other }, 5)).seen,
    ordered(fixed.filter((r) => r.accountId === other)).map((r) => r.id));

  const alpha = made.filter((r) => r.categoryId === null && r.id % 1 === 0);
  const q = await walk({ q: "ALPHA", categoryId: "none" }, 4);
  const beta = await walk({ q: "beta", categoryId: "none" }, 4);
  assert.ok(q.seen.length > 0 && beta.seen.length > 0);
  assert.equal(q.seen.length + beta.seen.length, alpha.length);
});

test("A CURSOR BELONGS TO ITS FILTER, AND GARBAGE IS REFUSED", async () => {
  const out = await listTransactions(ctx, { filter: {}, limit: 2 });
  assert.ok(out.next);
  await assert.rejects(listTransactions(ctx, { filter: { accountId: other }, limit: 2, cursor: out.next! }), InvalidCursor);
  await assert.rejects(listTransactions(ctx, { filter: {}, limit: 2, cursor: "not-a-cursor" }), InvalidCursor);
});

test("PAGE MODE (the screen) STILL PAGES BY NUMBER AND CLAMPS", async () => {
  const p = await listTransactions(ctx, { filter: {}, limit: 10, page: 999 });
  assert.equal(p.page, p.pageCount - 1);
  assert.equal(p.total, made.length);
});
