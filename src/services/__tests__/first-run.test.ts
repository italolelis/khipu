import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { OperationRefused, sessionContext } from "@/services/operation";
import { completeFirstRun, getFirstRun, getProfile, updateProfile } from "@/services/profile";

/* ---------------------------------------------------------------------------
   FIRST RUN (khipu-private#307): who is asked, what the answers do, and what is refused.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `first-${scope.userId}@example.invalid` });
  return sessionContext(scope);
}

test("A NEW USER, WITH NO SAVED PROFILE, IS ASKED", async () => {
  assert.equal((await getFirstRun(await fresh())).needed, true);
});

test("A USER WHO HAS SAVED A PROFILE IS NEVER ASKED, WHATEVER THE CURRENCY IS", async () => {
  /* The owner's shape: a row with EUR, the very value an unsaved profile falls back
     to. Detection by "has a currency" could not tell these apart. */
  for (const currency of ["EUR", "USD"]) {
    const ctx = await fresh();
    await updateProfile(ctx, { currency });
    assert.equal((await getFirstRun(ctx)).needed, false, currency);
  }
});

test("ANSWERING SAVES BOTH ANSWERS, AND THE STEP NEVER COMES BACK", async () => {
  const ctx = await fresh();
  await completeFirstRun(ctx, { currency: "GBP", country: "DE" });
  const p = await getProfile(ctx);
  assert.equal(p.currency, "GBP");
  assert.equal(p.residence, "DE");
  assert.equal((await getFirstRun(ctx)).needed, false);
});

test("SOMEWHERE ELSE STORES NO COUNTRY, SO KHIPU SAYS NOTHING ABOUT TAX", async () => {
  const ctx = await fresh();
  await completeFirstRun(ctx, { currency: "EUR", country: "XX" });
  assert.equal((await getProfile(ctx)).residence, null);
  assert.equal((await getFirstRun(ctx)).needed, false, "EUR and no country still counts as answered");
});

test("AN UNKNOWN COUNTRY OR CURRENCY IS REFUSED AND LEAVES THE USER STILL TO BE ASKED", async () => {
  const ctx = await fresh();
  await assert.rejects(completeFirstRun(ctx, { currency: "EUR", country: "ZZ" }), OperationRefused);
  await assert.rejects(completeFirstRun(ctx, { currency: "XYZ", country: "DE" }), OperationRefused);
  await assert.rejects(completeFirstRun(ctx, { currency: "eur", country: "DE" }), OperationRefused);
  assert.equal((await getFirstRun(ctx)).needed, true);
});

test("THE COUNTRIES OFFERED ARE THE PACKS PLUS SOMEWHERE ELSE, AND THE CURRENCIES EXIST", async () => {
  const { countries, currencies } = await getFirstRun(await fresh());
  assert.equal(countries.at(-1)?.code, "XX");
  assert.equal(countries.at(-1)?.name, "Somewhere else");
  assert.ok(countries.some((c) => c.code === "DE"));
  assert.ok(currencies.some((c) => c.code === "EUR" && /euro/i.test(c.name)));
});
