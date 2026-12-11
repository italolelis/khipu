import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";

/* ---------------------------------------------------------------------------
   A CASH COUPON THAT CARRIES AN ISIN IS STILL CASH, AND STILL INCOME.

   FOUND IN REVIEW. Keeping a share sale out of income by the presence of a
   `security_id` also dropped a broker's coupon and its interest distribution, which
   name the bond or fund they came from and move no shares: they cleared the income
   floor before, and vanished from all four income reads and from the review queue
   after. What a trade has and a coupon does not is a QUANTITY (every adapter that
   writes a fill writes one), so that is the signal — the ISIN alone says which
   instrument a row is about, not whether any of it changed hands.

   EVERY READ IS ASKED, because the income reads and the review predicates are
   separate files per dialect and each carries its own copy.
--------------------------------------------------------------------------- */

const USER = randomUUID();
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "income-coupons@example.invalid" });

const depot = (await scope.store.accounts.create({
  sourceKey: "ic-depot", name: "Depot cash", institution: "degiro", kind: "checking", currency: "EUR",
})).id;
const bank = (await scope.store.accounts.create({
  sourceKey: "ic-bank", name: "Current", institution: "ing", kind: "checking", currency: "EUR",
})).id;

let seq = 0;
const row = (
  accountId: string, date: string, amount: number, description: string,
  over: { movement?: "trade"; securityId?: string; quantity?: number } = {},
) => scope.store.transactions.create({
  accountId, date, amount, currency: "EUR", description, counterparty: description,
  externalId: `ic-${seq++}`, ...over,
});

const MONTH = "2026-04";
/* A bank anchors the month, so the rollup has a spending source and the income is a month's income. */
await row(bank, `${MONTH}-02`, -40, "Corner shop");
/* Cash rows an adapter files with the ISIN of the instrument and no quantity. */
await row(depot, `${MONTH}-10`, 700, "Coupon — Example Bond", { securityId: "XS0000000001" });
await row(depot, `${MONTH}-12`, 650, "Interest distribution — Example Fund", { securityId: "IE0000000002" });
/* And a sale: proceeds of shares that changed hands, which is never earnings or unfiled work. */
await row(depot, `${MONTH}-20`, 5000, "SELL Example ETF via EUR", { securityId: "IE0000000003", quantity: -4 });

const FLOOR = 500;
const COUPONS = 700 + 650;

const near = (actual: number | null | undefined, expected: number, why: string) =>
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, `${why}: expected ${expected}, got ${actual}`);

test("a coupon and an interest distribution are in every income read, a sale is not", async () => {
  const april = (await mergedPeriods(scope)).find((p) => p.id === MONTH)!;
  near(april.netIncome, COUPONS, "the rollup's income");

  const months = await scope.store.reports.incomeMonths("EUR", FLOOR, INVESTMENT_INSTITUTION_LIST);
  near(months.find((m) => m.month === MONTH)?.total, COUPONS, "income-months");

  const payers = (await scope.store.reports.monthlyPayers("EUR", FLOOR, INVESTMENT_INSTITUTION_LIST))
    .filter((p) => p.month === MONTH);
  near(payers.reduce((n, p) => n + (p.total ?? 0), 0), COUPONS, "payers");

  const streams = (await scope.store.reports.monthlyIncomeStreams("EUR", FLOOR, INVESTMENT_INSTITUTION_LIST))
    .filter((s) => s.month === MONTH);
  near(streams.reduce((n, s) => n + (s.total ?? 0), 0), COUPONS, "streams");
});

test("a coupon is unfiled work, a sale is not, in every copy of the review predicate", async () => {
  assert.equal((await scope.store.reports.transactionViewCounts()).uncategorised, 3,
    "the tab: the shop charge and both coupons, not the sale");

  const base = {
    view: "uncategorised", q: null, categoryId: null, accountId: null,
    from: `${MONTH}-01`, to: `${MONTH}-30`, direction: null, kind: null, bucket: null,
  } as const;
  const none = { ...base, view: "all", categoryId: "none" } as const;
  const names = async (q: typeof base | typeof none) =>
    (await scope.store.reports.transactionPage(q, 50, 0)).map((t) => t.description).sort();
  const unfiled = ["Coupon — Example Bond", "Corner shop", "Interest distribution — Example Fund"].sort();
  assert.deepEqual(await names(base), unfiled, "the tab's page");
  assert.deepEqual(await names(none), unfiled, "category=none");
  const count = async (q: typeof base | typeof none) =>
    (await scope.store.reports.transactionMatches(q)).reduce((n, m) => n + m.transactions, 0);
  assert.equal(await count(base), 3, "the tab's footer");
  assert.equal(await count(none), 3, "category=none's footer");

  const queue = (await scope.store.reports.reviewGroups(50)).map((g) => g.merchant).sort();
  assert.deepEqual(queue, unfiled, "the review queue");
  assert.deepEqual(
    (await scope.store.reports.uncategorisedTransactions()).map((t) => t.description).sort(), unfiled,
    "the model's list",
  );
  assert.equal((await scope.store.reports.reviewGroupTransactionIds("coupon — example bond", "EUR")).length, 1,
    "a settle must file what the queue showed");
  assert.deepEqual(await scope.store.reports.reviewGroupTransactionIds("sell example etf via eur", "EUR"), []);
});
