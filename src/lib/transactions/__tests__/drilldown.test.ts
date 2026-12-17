import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { incomeLinks } from "@/lib/income-links";
import { parseFilter } from "@/lib/transactions/query";
import { mergedPeriods } from "@/db/rollup";
import { importCryptoTrades } from "@/lib/sources/crypto/import";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";

/* ---------------------------------------------------------------------------
   WHAT AN OVERVIEW TILE LINKS TO, AND WHAT COUNTS AS UNFILED WORK.

   FOUND IN TESTING. A tile that read "discretionary" opened a list whose total was
   far larger than the tile: the `bucket` and `direction` filters kept the legs of
   transfers between the reader's own accounts, which every figure leaves out.
   And the review queue offered a broker's sales, with income
   Categories — a sale has no Category the cashflow reads, so it is not work. A
   PAYMENT that carries a quantity and no `trade` mark is spending, so it is.

   EVERY READ IS ASKED, because the count, the rows, the footer total and the
   queue are separate files per dialect and each one carries the predicate.
--------------------------------------------------------------------------- */

const USER = randomUUID();
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "drilldown@example.invalid" });

const bank = (await scope.store.accounts.create({
  sourceKey: "dd-bank", name: "Current", institution: "ing", kind: "checking", currency: "EUR",
})).id;
const broker = (await scope.store.accounts.create({
  sourceKey: "dd-broker", name: "Depot", institution: "trading212", kind: "brokerage", currency: "EUR",
})).id;

const category = (name: string, bucket: "fixed" | "variable" | "invest" | "income") =>
  scope.store.categories.create({ name, slug: `dd-${name.toLowerCase()}`, bucket }).then((c) => c.id);
const groceries = await category("Groceries", "variable");
const transfer = await category("Transfer", "variable");
const salary = await category("Salary", "income");

let seq = 0;
const row = (accountId: string, date: string, amount: number, description: string, over: {
  categoryId?: string; isInternal?: boolean; movement?: "trade"; securityId?: string; quantity?: number;
} = {}) => scope.store.transactions.create({
  accountId, date, amount, currency: "EUR", description, counterparty: description,
  externalId: `dd-${seq++}`, ...over,
});

await row(bank, "2026-05-02", -60, "Market", { categoryId: groceries });
/* Both legs of a move between the reader's own accounts, filed under a spending Category. */
await row(bank, "2026-05-03", -500, "Own transfer out", { categoryId: transfer, isInternal: true });
await row(bank, "2026-05-03", 500, "Own transfer in", { categoryId: transfer, isInternal: true });
await row(bank, "2026-05-04", 2500, "Employer pay", { categoryId: salary });

/* Unfiled work, and the rows that are not: a share trade, and a fill whose adapter did not say `trade`. */
await row(bank, "2026-05-05", -15, "Corner shop");
await row(broker, "2026-05-06", 900, "SELL Example ETF 3 @ 300", { movement: "trade", securityId: "XX0000000009", quantity: -3 });
await row(broker, "2026-05-06", -600, "BUY Example ETF 2 @ 300", { movement: "trade", securityId: "XX0000000009", quantity: 2 });
await row(broker, "2026-05-07", 700, "SELL ABC via EUR", { securityId: "coin:ABC", quantity: -1 });

const base = {
  view: "all", q: null, categoryId: null, accountId: null,
  from: "2026-05-01", to: "2026-05-31", direction: null, kind: null, bucket: null,
} as const;
const count = async (q: Parameters<typeof scope.store.reports.transactionMatches>[0]) =>
  (await scope.store.reports.transactionMatches(q)).reduce((n, m) => n + m.transactions, 0);
const total = async (q: Parameters<typeof scope.store.reports.transactionMatches>[0]) =>
  (await scope.store.reports.transactionMatches(q)).reduce((n, m) => n + m.amount, 0);
const descriptions = async (q: Parameters<typeof scope.store.reports.transactionPage>[0]) =>
  (await scope.store.reports.transactionPage(q, 50, 0)).map((t) => t.description).sort();

/** The query a tile's link means, parsed the way the page parses it. */
const ofLink = (href: string) => {
  const f = parseFilter(Object.fromEntries(new URL(href, "http://x").searchParams));
  return {
    ...base, from: f.from ?? null, to: f.to ?? null, direction: f.direction ?? null,
    bucket: f.bucket ?? null, categoryId: f.categoryId ?? null,
  } as const;
};
const links = incomeLinks({ from: "2026-05-01", to: "2026-05-31" });

test("the Discretionary link lists what the tile counted, and the footer agrees", async () => {
  const q = ofLink(links.discretionary);
  assert.deepEqual(await descriptions(q), ["Market"], "an own-transfer leg is in the tile's list");
  assert.equal(await count(q), 1);
  assert.equal(await total(q), -60);
});

test("the Money in link leaves out the legs of a move between the reader's own accounts", async () => {
  const q = ofLink(links.income);
  const rows = await descriptions(q);
  assert.ok(!rows.includes("Own transfer in"), "an internal credit is listed as money in");
  assert.ok(rows.includes("Employer pay"));
  assert.equal(await count(q), rows.length, "the footer counts a different set from the page");
});

test("the Internal tab still shows them, even narrowed by a direction", async () => {
  const q = { ...base, view: "internal", direction: "out" } as const;
  assert.deepEqual(await descriptions(q), ["Own transfer out"]);
  assert.equal(await count(q), 1);
});

test("a share trade is not unfiled work, anywhere it is counted or listed", async () => {
  assert.equal((await scope.store.reports.transactionViewCounts()).uncategorised, 1,
    "the tab counts a trade as uncategorised");
  const tab = { ...base, view: "uncategorised" } as const;
  const none = { ...base, categoryId: "none" } as const;
  assert.deepEqual(await descriptions(tab), ["Corner shop"]);
  assert.deepEqual(await descriptions(none), ["Corner shop"]);
  assert.equal(await count(tab), 1);
  assert.equal(await count(none), 1);

  const queue = await scope.store.reports.reviewGroups(50);
  assert.deepEqual(queue.map((g) => g.merchant), ["Corner shop"],
    "the review queue groups a sale, so an income Category is offered for it");
  assert.deepEqual(
    (await scope.store.reports.uncategorisedTransactions()).map((t) => t.description), ["Corner shop"],
    "the model is asked to categorise a sale",
  );
  assert.deepEqual(await scope.store.reports.reviewGroupTransactionIds("sell example etf 3 @ 300", "EUR"), []);
  assert.deepEqual(await scope.store.reports.reviewGroupTransactionIds("buy example etf 2 @ 300", "EUR"), []);
});

test("a purchase a crypto export matched to a bank payment stays unfiled work, in every copy of the predicate", async () => {
  /* The import adds a coin and a quantity to a payment and does not mark it a trade, so every
     spending figure still counts it. Its own user, so the counts above are not disturbed. */
  const own = scopeFor(randomUUID());
  await own.store.users.ensure({ email: `dd-coin-${randomUUID()}@example.invalid` });
  const account = (await own.store.accounts.create({
    sourceKey: `dd-coin-${randomUUID()}`, name: "Current", institution: "ing", kind: "checking", currency: "EUR",
  })).id;
  await own.store.transactions.create({
    accountId: account, date: "2026-05-08", amount: -100, currency: "EUR",
    description: "Example Exchange payment", counterparty: "Example Exchange", externalId: "dd-coin-1",
  });
  const buy = (date: string, sourceAmount: number) => ({
    date, kind: "BUY", sourceAmount, sourceUnit: "EUR", targetAmount: 2, targetUnit: "ABC",
    targetPrice: sourceAmount / 2, targetPriceUnit: "EUR", fee: 0, feeUnit: "EUR",
  });
  /* One matches the payment above and enriches it; the other has none and is created. */
  const report = await importCryptoTrades(own, [buy("2026-05-08", 100), buy("2026-05-09", 40)]);
  assert.deepEqual([report.enriched, report.created], [1, 1]);

  const reports = own.store.reports;
  const spend = await reports.uncategorisedSpend(INVESTMENT_INSTITUTION_LIST);
  assert.equal(spend.uncategorised, 2, "spending counts both purchases");
  assert.equal(spend.uncategorisedAmount, 100 + 40);
  const may = (await mergedPeriods(own)).find((p) => p.id === "2026-05")!;
  assert.equal(may.lines?.find((l) => l.category === "Uncategorised")?.amount, 100 + 40);

  assert.equal((await reports.transactionViewCounts()).uncategorised, 2, "the tab's count");
  for (const q of [{ ...base, view: "uncategorised" } as const, { ...base, categoryId: "none" } as const]) {
    assert.equal((await reports.transactionPage(q, 50, 0)).length, 2, "the page");
    assert.equal((await reports.transactionMatches(q)).reduce((n, m) => n + m.transactions, 0), 2, "the footer");
  }
  assert.equal((await reports.uncategorisedTransactions()).length, 2, "the model's list");
  const queue = await reports.reviewGroups(50);
  assert.equal(queue.length, 2, "the review queue");
  for (const g of queue) {
    assert.equal((await reports.reviewGroupTransactionIds(g.merchantKey, "EUR")).length, 1,
      "a settle must file what the queue showed");
  }
});
