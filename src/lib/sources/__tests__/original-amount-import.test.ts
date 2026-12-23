import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { ingest } from "../importer";
import type { FetchResult, RawTransaction } from "../types";

/* ---------------------------------------------------------------------------
   WHAT A FOREIGN PAYMENT CHARGED IS STORED, AND A RE-IMPORT FILLS IT (#151).

   The original amount and currency are the adapter's reading of the row, so
   they are facts the importer owns (AGENTS.md § Persistence: an import must
   refresh the facts it owns). That is the only way a statement imported before
   the adapters read them gets them: import the same file again. Writing them on
   insert only would freeze every earlier row empty for ever.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ email: `original-${scope.userId}@example.invalid` });

const payment = (original?: { amount: number; currency: string }): RawTransaction => ({
  externalId: "card-1", accountExternalId: "main", date: "2026-03-14", amount: -21.37,
  currency: "EUR", description: "Bookshop New York", counterparty: "Bookshop New York", counterpartyIban: null,
  ...(original ? { originalAmount: original.amount, originalCurrency: original.currency } : {}),
});

const file = (t: RawTransaction): FetchResult => ({
  accounts: [{ externalId: "main", name: "Main", kind: "checking", currency: "EUR", iban: null }],
  transactions: [t],
  holdings: [],
  warnings: [],
});

const stored = async () => {
  const rows = await scope.store.transactions.list();
  assert.equal(rows.length, 1, "the payment was stored once, whatever the number of imports");
  return rows[0]!;
};

test(`a row imported before the adapter read the original has none, on the ${adapter} adapter`, async () => {
  await ingest(scope, "n26", file(payment()));
  const row = await stored();
  assert.equal(row.originalAmount, null);
  assert.equal(row.originalCurrency, null);
  assert.equal(row.amount, -21.37);
});

test("RE-IMPORTING THE FILE FILLS THE ORIGINAL ON THE ROW ALREADY THERE, WITHOUT A SECOND ROW", async () => {
  await ingest(scope, "n26", file(payment({ amount: -23, currency: "USD" })));
  const row = await stored();
  assert.equal(row.originalAmount, -23);
  assert.equal(row.originalCurrency, "USD");
  assert.equal(row.amount, -21.37, "the booked amount is the account's own, untouched");
});

test("and an import that states no original clears it, as every fact the importer owns", async () => {
  await ingest(scope, "n26", file(payment()));
  const row = await stored();
  assert.equal(row.originalAmount, null);
  assert.equal(row.originalCurrency, null);
});
