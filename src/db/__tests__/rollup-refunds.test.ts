import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";

/* ---------------------------------------------------------------------------
   A CREDIT UNDER A SPENDING CATEGORY IS A REFUND, AND A SHARE ROW IS NEVER INCOME.

   FOUND IN TESTING. A credit on a bank account that the reader had filed under a
   spending Category was dropped from spending —
   the spend read keeps money out, plus anything on a card — and then counted as
   INCOME the moment it cleared the floor that exists to tell a salary from a
   refund. The same euro vanished from one side and appeared on the other.

   ONE, a refund nets against the Category it came out of, as it already does on a
   card. TWO, a Category the reader chose outranks the floor in both directions:
   a spending Category stops a large credit that the floor alone would let in.
   THREE, a row that moved shares (it carries a `quantity`) is the depot changing
   shape whatever its `movement` says; an adapter that forgets to set `movement`
   must not turn a sale into a salary, so the income reads check the quantity too.

   EVERY INCOME READ IS ASSERTED, because four files carry the same predicate and
   the rollup, the payers table, the streams and the budget's income months are
   shown side by side.
--------------------------------------------------------------------------- */

const USER = randomUUID();
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "rollup-refund@example.invalid" });

const bank = (await scope.store.accounts.create({
  sourceKey: "rrf-bank", name: "Current", institution: "ing", kind: "checking", currency: "EUR",
})).id;

const cat = (name: string, bucket: "fixed" | "variable" | "invest" | "income") =>
  scope.store.categories.create({ name, slug: `rrf-${name.toLowerCase()}`, bucket }).then((c) => c.id);
const insurance = await cat("Insurance", "fixed");
const transfer = await cat("Transfer", "variable");
const salary = await cat("Salary", "income");
const investments = await cat("Investments", "invest");

let seq = 0;
const row = (
  date: string, amount: number, description: string, categoryId?: string,
  over: { movement?: "trade"; securityId?: string; quantity?: number } = {},
) => scope.store.transactions.create({
  accountId: bank, date, amount, currency: "EUR", description, counterparty: description,
  externalId: `rrf-${seq++}`, categoryId: categoryId ?? null, ...over,
});

const MONTH = "2026-04";
await row(`${MONTH}-01`, 3000, "Employer pay", salary);
await row(`${MONTH}-03`, -1200, "Insurer premium", insurance);
/* A refund far over the floor, filed under the spending Category it came out of. */
await row(`${MONTH}-10`, 700, "Insurer refund", insurance);
/* And a small one, under the floor, which the floor alone already kept out of income. */
await row(`${MONTH}-11`, 40, "Transfer back", transfer);
await row(`${MONTH}-12`, -300, "Transfer out", transfer);
/* An uncategorised credit over the floor is still read as income: nothing says otherwise. */
await row(`${MONTH}-14`, 800, "Unfiled credit");

/* Share rows whose adapter did not say `trade`: a sale's proceeds, once with no
   Category and once under an income Category, and once under Investments. */
await row(`${MONTH}-20`, 5000, "SELL ABC via EUR", undefined, { securityId: "coin:ABC", quantity: -2 });
await row(`${MONTH}-21`, 4000, "SELL DEF via EUR", salary, { securityId: "coin:DEF", quantity: -3 });
await row(`${MONTH}-22`, 1500, "SELL GHI via EUR", investments, { securityId: "coin:GHI", quantity: -1 });

const FLOOR = 500;
const EXPECTED_INCOME = 3000 + 800;

const near = (actual: number | null | undefined, expected: number, why: string) =>
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, `${why}: expected ${expected}, got ${actual}`);

test("a refund over the floor nets against its own Category and is not income", async () => {
  const april = (await mergedPeriods(scope)).find((p) => p.id === MONTH)!;
  near(april.netIncome, EXPECTED_INCOME, "April's income");
  const line = (name: string) => april.lines?.find((l) => l.category === name)?.amount;
  near(line("Insurance"), 1200 - 700, "insurance, net of its refund");
  near(line("Transfer"), 300 - 40, "transfer, net of the small credit back");
});

test("a share row without `movement` is not income, whatever Category it carries", async () => {
  const april = (await mergedPeriods(scope)).find((p) => p.id === MONTH)!;
  near(april.netIncome, EXPECTED_INCOME, "April's income");
  assert.equal(april.lines?.find((l) => l.category === "Investments"), undefined,
    "a sale filed under Investments reached the spend buckets as a refund");
});

test("every income read agrees on the same month", async () => {
  const months = await scope.store.reports.incomeMonths("EUR", FLOOR, INVESTMENT_INSTITUTION_LIST);
  near(months.find((m) => m.month === MONTH)?.total, EXPECTED_INCOME, "income-months");

  const payers = (await scope.store.reports.monthlyPayers("EUR", FLOOR, INVESTMENT_INSTITUTION_LIST))
    .filter((p) => p.month === MONTH);
  near(payers.reduce((n, p) => n + (p.total ?? 0), 0), EXPECTED_INCOME, "payers");
  assert.ok(!payers.some((p) => /SELL|refund|back/i.test(p.description)), "a sale or a refund was a payer");

  const streams = (await scope.store.reports.monthlyIncomeStreams("EUR", FLOOR, INVESTMENT_INSTITUTION_LIST))
    .filter((s) => s.month === MONTH);
  near(streams.reduce((n, s) => n + (s.total ?? 0), 0), EXPECTED_INCOME, "streams");
});

test("the budget's category spend nets the refund the same way", async () => {
  const stats = await scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST);
  const insuranceApril = stats.find((s) => s.categoryId === insurance && s.month === MONTH);
  near(insuranceApril?.spent, 1200 - 700, "category spend for insurance");
});
