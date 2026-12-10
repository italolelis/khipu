import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods, recentPeriodsWithStreams } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   INCOME BY STREAM, THROUGH THE ROLLUP, ON WHICHEVER ADAPTER IS CONFIGURED (khipu-private#420).

   The new read groups income by Category. What it must never do is disagree
   with the month's own income figure, so the assertions are relationships, not
   amounts: every credit the month counts as income lands in exactly one of
   two named places (a stream or the unsorted), and those places sum to
   `netIncome`. A credit filed under a spending Category is neither: it is a
   refund and nets against that Category's spending (`rollup-refunds.test.ts`).

   The read groups through a CTE on columns named differently from the tables'
   (`stream_id`, `stream_name`): both dialects bind a bare `GROUP BY category_id`
   to `transactions.category_id` before an output alias (AGENTS.md § Persistence),
   and the Salary / Rent pair below is the row that merges if that regresses.
--------------------------------------------------------------------------- */

const USER = "d1a1ec70-0420-4420-8420-000000000420";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "income-streams@example.invalid" });

test(`the figures below are the ${adapter} adapter's`, () => {
  assert.ok(["sqlite", "postgres"].includes(adapter));
});

const account = (await scope.store.accounts.create({
  sourceKey: "i420-current", name: "Current", institution: "bank", kind: "checking", currency: "EUR",
})).id;
const salary = (await scope.store.categories.create({ name: "Salary", slug: "i420-salary", bucket: "income", sortOrder: 1 })).id;
const rent = (await scope.store.categories.create({ name: "Rent received", slug: "i420-rent", bucket: "income", sortOrder: 2 })).id;
const groceries = (await scope.store.categories.create({ name: "Groceries", slug: "i420-groc", bucket: "variable", sortOrder: 3 })).id;

let n = 0;
const credit = (amount: number, categoryId: string | null, date = "2025-09-10") =>
  scope.store.transactions.create({
    accountId: account, date, amount, currency: "EUR",
    description: `i420-${n}`, externalId: `i420-${n++}`, categoryId,
  });
await credit(3000, salary);
await credit(1200, salary, "2025-09-25");
await credit(450, rent);          // below the floor, kept because its Category says income
await credit(800, null);          // above the floor, no Category: unsorted
await credit(650, groceries);     // above the floor, filed under a spending Category: a refund, not income
await credit(30, null);           // below the floor, no Category: not income at all

const september = (await mergedPeriods(scope, { streams: true })).find((p) => p.id === "2025-09");

test("every credit the month counts as income is in exactly one named place, and a refund is in none", () => {
  assert.ok(september?.streams, "the month carries no streams");
  const s = september.streams;
  const byId = new Map(s.filter((x) => x.categoryId).map((x) => [x.categoryId, x]));
  assert.equal(byId.get(salary)?.amount, 4200, "Salary and Rent merged, or Salary was split");
  assert.equal(byId.get(rent)?.amount, 450);
  assert.equal(byId.get(salary)?.bucket, "income");
  assert.equal(byId.get(groceries), undefined, "a refund over the floor was counted as an income stream");
  assert.equal(s.find((x) => x.categoryId === null)?.amount, 800, "the unsorted credit");
  const total = Math.round(s.reduce((a, x) => a + x.amount, 0) * 100) / 100;
  assert.equal(total, september.netIncome, "streams do not add up to the month's income");
});

test("THE SHARED ROLLUP DOES NOT CARRY STREAMS: ONLY THE OVERVIEW'S READ ASKS FOR THEM", async () => {
  const shared = (await mergedPeriods(scope)).find((p) => p.id === "2025-09");
  assert.equal(shared?.streams, undefined, "every page paid for an aggregate only one draws");
  assert.ok(shared && shared.netIncome > 0, "the month itself is unchanged");
  const overview = (await recentPeriodsWithStreams(scope, 120)).find((p) => p.id === "2025-09");
  assert.ok(overview?.streams?.length);
  assert.equal(overview.netIncome, shared.netIncome);
});

/* THE STREAMS FOLLOW THE INCOME READ'S OWN RULES (ADR-0021, ADR-0028). The month
   nets a dividend per payer-day, signed and tax included, and leaves a broker's
   Deposit out as own money moving. A streams read that kept counting credits row
   by row put the reversed €100 and the €5,000 deposit back, and its rows stopped
   adding up to the figure they break down. */
test("A RESTATED DIVIDEND AND A BROKER DEPOSIT: THE STREAMS STILL ADD UP TO THE MONTH", async () => {
  const broker = (await scope.store.accounts.create({
    sourceKey: "i420-broker", name: "Broker cash", institution: "degiro", kind: "brokerage", currency: "EUR",
  })).id;
  const dividends = (await scope.store.categories.create({ name: "Dividends", slug: "i420-div", bucket: "income", sortOrder: 4 })).id;
  const row = (amount: number, description: string, categoryId: string | null, date: string, accountId = broker) =>
    scope.store.transactions.create({
      accountId, date, amount, currency: "EUR", description, counterparty: "Example Realty",
      externalId: `i420-${n++}`, categoryId,
    });
  await credit(2000, salary, "2025-10-01");
  await row(5000, "Deposit", null, "2025-10-02");
  await row(100, "Dividend", dividends, "2025-10-15");
  await row(-100, "Dividend", dividends, "2025-10-15");
  await row(80, "Dividend", dividends, "2025-10-15");
  await row(-12, "Dividend tax withheld", null, "2025-10-15");

  const october = (await mergedPeriods(scope, { streams: true })).find((p) => p.id === "2025-10");
  assert.ok(october?.streams, "the month carries no streams");
  assert.equal(october.streams.find((x) => x.categoryId === dividends)?.amount, 68,
    "the payer-day is one signed, tax-netted figure under the dividend row's Category");
  const total = Math.round(october.streams.reduce((a, x) => a + x.amount, 0) * 100) / 100;
  assert.equal(total, october.netIncome, "streams do not add up to the month's income");
  assert.equal(october.netIncome, 2068, "the deposit was counted, or the dividend was not netted");
});
