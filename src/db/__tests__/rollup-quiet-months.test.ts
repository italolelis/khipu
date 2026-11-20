import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { netTransfers } from "@/lib/transfers";

/* ---------------------------------------------------------------------------
   A MONTH WHOSE ONLY ACTIVITY IS WHAT A RATE MUST NAME IS STILL A MONTH.

   The month list was built from spending and income. A month whose only rows
   were a sale had no spend line (trades leave the spend buckets) and no income
   (a sale is not income), so it was dropped, and its "net sales" note with it.
   A month whose only row was a transfer to an account Khipu does not hold
   (flagged own_name, ADR-0029) vanished the same way, with its gap notice.
   Invented figures and names.
--------------------------------------------------------------------------- */

async function world() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `quiet-${randomUUID()}@example.invalid`, name: "Ada Byron Lovelace" });
  const account = async (label: string, institution: string, kind: string) =>
    (await scope.store.accounts.create({
      sourceKey: `quiet-${label}-${randomUUID()}`, name: label, institution, kind, currency: "EUR",
    })).id;
  return { scope, account };
}

test("A MONTH WITH ONLY A SALE IS LISTED, AND NAMES THE SALE", async () => {
  const { scope, account } = await world();
  const broker = await account("Invest", "trading212", "brokerage");
  await scope.store.transactions.create({
    accountId: broker, date: "2025-03-12", amount: 900, currency: "EUR", description: "SELL Example ETF",
    externalId: "q-sell", movement: "trade", securityId: "XX0000000009", quantity: -3,
  });
  const march = (await mergedPeriods(scope)).find((p) => p.id === "2025-03");
  assert.ok(march, "the sale-only month is missing");
  assert.equal(march!.netSales, 900);
});

test("A MONTH WITH ONLY AN OWN-NAME TRANSFER IS LISTED, AND NAMES THE GAP", async () => {
  const { scope, account } = await world();
  const bank = await account("Current", "bunq", "checking");
  await scope.store.transactions.create({
    accountId: bank, date: "2025-04-08", amount: -700, currency: "EUR", description: "Transfer",
    counterparty: "Ada Lovelace", externalId: "q-own",
  });
  await netTransfers(scope);
  const april = (await mergedPeriods(scope)).find((p) => p.id === "2025-04");
  assert.ok(april, "the own-name-only month is missing");
  assert.equal(april!.ownTransfers?.out, 700);
});
