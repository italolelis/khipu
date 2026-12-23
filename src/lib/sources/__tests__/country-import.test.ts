import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { ingest } from "../importer";
import type { FetchResult, RawTransaction } from "../types";

/* ---------------------------------------------------------------------------
   THE COUNTRY A SOURCE STATES IS STORED, AND A RE-IMPORT REFRESHES IT (#150).

   The country is the adapter's reading of the row, so it is one of the facts
   the importer owns (AGENTS.md § Persistence: an import must refresh the facts
   it owns). A statement imported again after an adapter learns to read the
   country fills it in; the alternative, writing it on insert only, would freeze
   every row imported before the change with no country for ever.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ email: `country-${scope.userId}@example.invalid` });

const payment = (country?: string): RawTransaction => ({
  externalId: "p-1", accountExternalId: "main", date: "2026-03-14", amount: -4.5,
  currency: "EUR", description: "Coffee bar", counterparty: "Coffee bar", counterpartyIban: null,
  ...(country ? { country } : {}),
});

const file = (t: RawTransaction): FetchResult => ({
  accounts: [{ externalId: "main", name: "Main", kind: "checking", currency: "EUR", iban: null }],
  transactions: [t],
  holdings: [],
  warnings: [],
});

const stored = async () => {
  const rows = await scope.store.transactions.list();
  assert.equal(rows.length, 1, "the payment was stored once");
  return rows[0]!;
};

test(`the country is stored, on the ${adapter} adapter`, async () => {
  await ingest(scope, "bunq", file(payment("NL")));
  assert.equal((await stored()).country, "NL");
});

test("A RE-IMPORT REFRESHES THE COUNTRY, AS A FACT THE IMPORTER OWNS", async () => {
  await ingest(scope, "bunq", file(payment("BE")));
  assert.equal((await stored()).country, "BE");
});

test("and a Source that states no country leaves it empty, never a guessed home", async () => {
  await ingest(scope, "bunq", file(payment()));
  assert.equal((await stored()).country, null);
});
