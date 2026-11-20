import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { createCategory } from "@/lib/categories";
import { parseFilter, queryTransactions } from "@/lib/transactions/query";

/* ---------------------------------------------------------------------------
   Filtering the transactions list to a Parent category (khipu-private#74).

   FILTERING TO `Food & drinks` AND SEEING NONE OF YOUR COFFEE IS THE MORE
   SURPRISING ANSWER. A Parent category is still a place money goes — spend
   filed directly on it is its own — but a reader who grouped Coffee and
   Groceries under it did so to be able to ask about the group. `category_id = ?`
   answers a question nobody asked: what did I file on the parent ITSELF.

   THE SUBTREE IS DERIVED ONCE, INSIDE `where`, and that is the whole safety
   argument. The COUNT, the page of rows, the page count and the footer total
   all read the same clause and the same bound ids, so they cannot disagree
   about what the reader is looking at. Three separate derivations would be
   three chances to print a count of one set above a list of another — which is
   the failure this page already shipped once, at 2,000 rows of 10,000.

   A CHILDLESS CATEGORY IS THE CASE ALMOST EVERY DATABASE IS IN, so it is
   asserted against the clause it replaced rather than against a number typed
   here: `descendantIds` returns `[id]`, and `IN (?)` is `= ?`.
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

const USER = "99999999-9999-4999-8999-999999999974";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "subtree@example.invalid" });

const accountId = (await scope.store.accounts.create({
  sourceKey: "sub-acct", name: "Current", institution: "bank", kind: "checking",
})).id;

const rent = (await createCategory(scope, "Rent (74)", "fixed"));
const food = (await createCategory(scope, "Food & drinks (74)", "variable"));
const coffee = (await createCategory(scope, "Coffee (74)", "variable", food.id));
const groceries = (await createCategory(scope, "Groceries (74)", "variable", food.id));

let seq = 0;
type Filed = { id: number; amount: number };
const spend = async (
  categoryId: string | null, amount: number, currency = "EUR",
): Promise<Filed> => ({
  amount: -amount,
  id: (await scope.store.transactions.create({
    accountId, date: "2024-01-05", amount: -amount, currency,
    description: `spend ${seq}`, externalId: `sub-${seq++}`, categoryId,
  })).id,
});

/* Two filed on the parent itself and thirteen under its children: more than one
   page at the smallest size the control offers, so paging over the WIDER set is
   a thing these tests can actually exercise. */
const onFood = [await spend(food.id, 20), await spend(food.id, 5)];
/* SEQUENTIAL RATHER THAN `Promise.all`, because `seq` is a shared counter and
   the external ids have to stay distinct — `tx_account_external` is unique on
   `(account_id, external_id)` and twelve concurrent inserts reading one counter
   is how two of them collide. */
const onCoffee: Filed[] = [];
for (let i = 0; i < 12; i++) onCoffee.push(await spend(coffee.id, 3 + i));
const onGroceries = [await spend(groceries.id, 60)];
const onRent = [await spend(rent.id, 900)];
await spend(null, 12);

const SUBTREE = [...onFood, ...onCoffee, ...onGroceries];
const ids = (rows: Filed[]) => rows.map((r) => r.id).sort((a, b) => a - b);
const sum = (rows: Filed[]) => rows.reduce((n, r) => n + r.amount, 0);

/** Every test goes in through the query string, because that is how a link does. */
const ask = async (params: Record<string, string>) => (await queryTransactions(scope, parseFilter(params)));

const categoriesOf = (rows: Array<{ categoryId: string | null }>) =>
  [...new Set(rows.map((r) => r.categoryId))].sort();

/* ----------------------------- the subtree -------------------------------- */

test("FILTERING BY A PARENT RETURNS ITS OWN TRANSACTIONS AND ITS CHILDREN'S", async () => {
  const page = (await ask({ category: food.id, size: "50" }));

  assert.equal(page.total, SUBTREE.length);
  assert.deepEqual(page.rows.map((r) => r.id).sort((a, b) => a - b), (await ids(SUBTREE)));
  assert.deepEqual(categoriesOf(page.rows), [coffee.id, food.id, groceries.id].sort());
});

test("filtering by a Subcategory returns only its own", async () => {
  /* The other half of the same promise: a reader who narrowed to Coffee wants
     Coffee, not the group it happens to sit in. */
  const page = (await ask({ category: coffee.id, size: "50" }));

  assert.equal(page.total, onCoffee.length);
  assert.deepEqual(categoriesOf(page.rows), [coffee.id]);
});

test("A CATEGORY WITH NO CHILDREN BEHAVES EXACTLY AS IT DOES TODAY", async () => {
  /* Asserted against the clause this replaced rather than against a number
     typed above, because "exactly as today" is a claim about the old query. */
  /* COUNTED THROUGH THE PORT, which is the same claim about the old clause made
     without a hand-written SQLite statement: `t.category_id = ?` is what
     `?category=<id>` used to mean, and `transactionMatches` with no other
     filter is what it means now. A subtree of one is the clause it replaced. */
  const before = (await scope.store.reports.transactionMatches({
    view: "all", q: null, categoryId: rent.id, accountId: null,
    from: null, to: null, direction: null, kind: null, bucket: null,
  })).reduce((n, m) => n + m.transactions, 0);

  const page = (await ask({ category: rent.id, size: "50" }));

  assert.equal(page.total, before);
  assert.deepEqual(page.rows.map((r) => r.id), (await ids(onRent)));
});

test("a category id nobody has matches nothing, as a stale link always did", async () => {
  const page = (await ask({ category: "no-such-category", size: "50" }));

  assert.equal(page.total, 0);
  assert.deepEqual(page.rows, []);
});

test("the uncategorised pseudo-category is untouched by any of this", async () => {
  /* `?category=none` is a predicate, not an id, and must not be looked up in
     the tree — it has no parent and no children by construction. */
  const page = (await ask({ category: "none", size: "50" }));

  assert.ok(page.total >= 1);
  assert.deepEqual(categoriesOf(page.rows), [null]);
});

/* ------------------------- the count and the total ------------------------ */

test("THE TOTAL BELONGS TO THE FILTERED SET, NOT TO THE PAGE IN VIEW", async () => {
  /* The header says "15 matches" and the footer used to sum whatever was under
     it. On page 1 of 2 those are different sets, and the footer is the one that
     looks authoritative. Both now come from the same WHERE clause. */
  const page = (await ask({ category: food.id, size: "10", page: "0" }));

  assert.equal(page.rows.length, 10, "the page in view is one page");
  assert.equal(page.total, SUBTREE.length);
  assert.notEqual(page.rows.reduce((n, r) => n + r.amount, 0), sum(SUBTREE));
  assert.deepEqual(page.totals, [{ currency: "EUR", amount: sum(SUBTREE) }]);
});

test("paging walks the wider set without repeating or dropping a row", async () => {
  const first = (await ask({ category: food.id, size: "10", page: "0" }));
  assert.ok(first.pageCount > 1, "the fixture has to span more than one page to prove anything");

  const seen: number[] = [];
  for (let p = 0; p < first.pageCount; p++) {
    seen.push(...(await ask({ category: food.id, size: "10", page: String(p) })).rows.map((r) => r.id));
  }

  assert.equal(new Set(seen).size, seen.length, "a row appeared on two pages");
  assert.deepEqual(seen.sort((a, b) => a - b), (await ids(SUBTREE)));
});

test("a page past the end is clamped, and still describes the subtree", async () => {
  const page = (await ask({ category: food.id, size: "10", page: "999" }));

  assert.equal(page.page, page.pageCount - 1);
  assert.equal(page.total, SUBTREE.length);
  assert.deepEqual(page.totals, [{ currency: "EUR", amount: sum(SUBTREE) }]);
});

test("the footer refuses one total when the subtree spans currencies", async () => {
  /* The same 1:1 assumption that put R$10,000 on the cashflow chart as €10,000,
     and a subtree filter is a new way to gather two currencies under one
     heading — the child may be filed against another account entirely. */
  const travel = (await createCategory(scope, "Travel (74)", "variable"));
  const flights = (await createCategory(scope, "Flights (74)", "variable", travel.id));
  spend(travel.id, 100, "EUR");
  spend(flights.id, 250, "BRL");

  const page = (await ask({ category: travel.id, size: "50" }));

  assert.equal(page.total, 2);
  assert.deepEqual(page.totals, [
    { currency: "BRL", amount: -250 },
    { currency: "EUR", amount: -100 },
  ]);
});

test("the tab counts still ignore every filter, including this one", async () => {
  /* A tab is a place to go. A count that shrank as you narrowed the category
     would be a count of something its own label does not describe. */
  const all = (await ask({ size: "50" }));
  const narrowed = (await ask({ category: coffee.id, size: "50" }));

  assert.deepEqual(narrowed.counts, all.counts);
  assert.notEqual(narrowed.total, all.total);
});

test("the filter is still a link: the query string alone rebuilds the page", async () => {
  /* A reload has nothing but the URL. Parsing it twice from the raw string —
     rather than reusing a filter object — is the only way this test can tell
     the difference between "in the URL" and "in a variable up there". */
  const link = `?category=${food.id}&size=10&page=1`;
  const reload = async () => (await queryTransactions(
    scope, parseFilter(Object.fromEntries(new URLSearchParams(link))),
  ));

  assert.equal(parseFilter(Object.fromEntries(new URLSearchParams(link))).categoryId, food.id);
  assert.equal((await reload()).total, SUBTREE.length, "the second page still counts the whole subtree");
  assert.equal((await reload()).rows.length, SUBTREE.length - 10);
  assert.deepEqual((await reload()).rows.map((r) => r.id), (await reload()).rows.map((r) => r.id));
});
