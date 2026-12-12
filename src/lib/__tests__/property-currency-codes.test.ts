import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import {
  addInstalment, addLoan, createProperty, updateInstalment, updateLoan, updateProperty,
} from "@/lib/property";
import { trackedCurrencies } from "@/lib/prices/sync";

/* ---------------------------------------------------------------------------
   A property, a loan and an instalment take an ISO 4217 currency or nothing.

   The three took whatever string they were handed. An account's currency was
   already checked against ISO (`services/accounts.ts`); these were not, and each
   stored code became a rate request on the price sync, retried on every run
   because a failed code stores no date. So one reader could add thousands of
   failing sequential requests to the sync, and a typo'd code left the property
   permanently unconvertible with a warning nothing could clear (X-6bbd3356c1).

   REFUSED AT WRITE, because that is the last place the code is still the
   reader's sentence rather than a row every later read must second-guess.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ email: `property-currency-codes-${scope.userId}@example.invalid` });

const property = () => createProperty(scope, {
  name: "Flat", countryCode: "DE", purchasePrice: 300_000, contractDate: "2024-01-15",
});

test("A PROPERTY IN A CURRENCY THAT IS NOT ONE IS REFUSED, CREATED OR EDITED", async () => {
  await assert.rejects(createProperty(scope, {
    name: "Flat", countryCode: "DE", purchasePrice: 300_000, contractDate: "2024-01-15", currency: "QQQ",
  }), /currency/i);
  const id = await property();
  await assert.rejects(updateProperty(scope, id, { currency: "not money" }), /currency/i);
  await updateProperty(scope, id, { currency: "CHF" });   // a real one still goes through
});

test("A LOAN IN A CURRENCY THAT IS NOT ONE IS REFUSED, CREATED OR EDITED", async () => {
  const loan = { propertyId: null, name: "Car", principal: 10_000, annualRate: 0.05, method: "annuity" as const };
  await assert.rejects(addLoan(scope, { ...loan, currency: "ZZZ" }), /currency/i);
  const id = await addLoan(scope, { ...loan, currency: "EUR" });
  await assert.rejects(updateLoan(scope, id, { currency: "EURO" }), /currency/i);
});

test("AN INSTALMENT IN A CURRENCY THAT IS NOT ONE IS REFUSED, ADDED OR EDITED", async () => {
  const propertyId = await property();
  const plan = { propertyId, kind: "deposit" as const, dueOn: "2099-01-01", baseAmount: 1_000 };
  await assert.rejects(addInstalment(scope, { ...plan, currency: "XQV" }), /currency/i);
  const id = await addInstalment(scope, plan);
  await assert.rejects(updateInstalment(scope, id, { currency: "$$$" }), /currency/i);
});

test("A CODE STORED BEFORE THE CHECK IS NOT ASKED OF THE FX PROVIDER", async () => {
  /* Rows written before the write was checked are still there. Written through
     the port, below the check, which is the only way such a row can exist now. */
  const propertyId = await property();
  await scope.store.properties.addInstalments([{
    propertyId, kind: "deposit", dueOn: "2099-01-01", baseAmount: 1_000, currency: "QQQ",
    indexCode: null, note: null,
  }]);
  const tracked = await trackedCurrencies(scope);
  assert.ok(!tracked.has("QQQ"), "a code that is not a currency is still fetched on every sync");
});
