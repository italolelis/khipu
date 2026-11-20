import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { reapplyRules, ruleDrift } from "@/lib/rules";
import { ingest } from "@/lib/sources/importer";
import type { FetchResult } from "@/lib/sources/types";

/* ---------------------------------------------------------------------------
   A spending rule must not reach a broker's own rows, on all three sweeps.

   `applyRules` carries the guard (`lib/rules.ts` § A SPENDING RULE MUST NOT REACH
   A BROKER'S OWN ROWS), and the unit tests in `rules.test.ts` prove it over
   literals. What they cannot say is that the importer, `reapplyRules` and
   `ruleDrift` each hand it the facts it needs — a guard that one of them did not
   feed would let the sweeps disagree about what a rule moves.

   The broker here is `trading212`, a real adapter id. Names and figures invented.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ email: `rules-guard-${scope.userId}@example.invalid` });

const rent = (await scope.store.categories.create({
  name: "Rent guard", slug: `rent-guard-${scope.userId}`, bucket: "fixed", sortOrder: 1,
})).id;
const investIncome = (await scope.store.categories.create({
  name: "Fund income guard", slug: `fund-income-guard-${scope.userId}`, bucket: "invest", sortOrder: 2,
})).id;

/* A global spending rule that a fund's name trips, and a lower-priority invest rule
   that should get the row instead. */
await scope.store.rules.create({ pattern: "/income/i", categoryId: rent, priority: 1 });
await scope.store.rules.create({ pattern: "/income/i", categoryId: investIncome, priority: 2 });

const bank = await scope.store.accounts.create({
  sourceKey: "ing-guard", name: "Giro", institution: "ing", kind: "checking", currency: "EUR",
});
const broker = await scope.store.accounts.create({
  sourceKey: "trading212-guard", name: "Depot", institution: "trading212", kind: "brokerage", currency: "EUR",
});

const row = (accountId: string, externalId: string, description: string, extra: object = {}) =>
  scope.store.transactions.create({
    accountId, date: "2026-03-02", amount: -50, currency: "EUR", description, externalId, ...extra,
  });

const bankLine = await row(bank.id, "g1", "Real Estate Income Partners, March");
const brokerFee = await row(broker.id, "g2", "Transaction fee income");
const groceries = (await scope.store.categories.create({
  name: "Groceries guard", slug: `groceries-guard-${scope.userId}`, bucket: "variable", sortOrder: 3,
})).id;
await scope.store.rules.create({ pattern: "/market|cash sweep/i", categoryId: groceries, priority: 1 });
const card = await row(broker.id, "g4", "Market card purchase");
const sweep = await row(broker.id, "g5", "Cash sweep to savings");
const trade = await row(bank.id, "g3", "Buy Real Estate Income Fund", { movement: "trade" });

test("reapplyRules: the spending rule files the bank line and skips the broker's rows", async () => {
  await reapplyRules(scope);
  const at = async (id: number) => (await scope.store.transactions.find(id))!.categoryId;
  assert.equal(await at(bankLine.id), rent, "the guard must not stop an ordinary bank line");
  // The guarded rule was SKIPPED, not final: the invest rule below it took the rows.
  assert.equal(await at(brokerFee.id), investIncome, "a broker-account row was filed as spending");
  assert.equal(await at(card.id), groceries);
  assert.equal(await at(sweep.id), null);
  assert.equal(await at(trade.id), investIncome, "a share movement was filed as spending");
});

test("ruleDrift agrees with the sweep: nothing is left to move after it", async () => {
  /* The sweep and the drift count must consult the same rules the same way, or
     the page reports rows the sweep will never move (or the reverse). */
  assert.equal(await ruleDrift(scope), 0);
});

test("the importer applies the same guard to a broker's rows as it lands them", async () => {
  const result: FetchResult = {
    accounts: [{ externalId: "main", name: "Depot import", kind: "brokerage", currency: "EUR", iban: null }],
    transactions: [
      { externalId: "i1", accountExternalId: "main", date: "2026-03-05", amount: -20, currency: "EUR",
        description: "Transaction fee Real Estate Income Fund", counterparty: null },
    ],
    holdings: [],
    warnings: [],
  };
  await ingest(scope, "trading212", result);
  const stored = (await scope.store.transactions.list()).find((t) => t.externalId === "i1")!;
  assert.equal(stored.categoryId, investIncome, "the importer filed a broker row under a spending rule");
});
