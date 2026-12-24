import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { sessionContext } from "@/services/operation";
import { createProperty, getPropertyPage } from "@/services/property";

/* ---------------------------------------------------------------------------
   THE HOLDING PERIOD FOLLOWS THE READER'S RESIDENCE (spec #43, ADR-0036).

   A Property's milestone used to read its rule from the property's own country
   pack, so a Portuguese resident's flat in Germany showed the German ten years,
   a rule that is not theirs, and a German resident's flat in a country with no
   rule showed nothing. The residence declares the period; the property's
   country only says WHERE the asset is, which is what the treaty notice names.
   Figures here are invented.
--------------------------------------------------------------------------- */

async function reader(residence: string | null) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `hp-${scope.userId}@example.invalid` });
  if (residence) await saveProfile(scope, { residence });
  return sessionContext(scope);
}

const input = (countryCode: string, contractDate = "2024-01-15") =>
  ({ name: "Flat", countryCode, purchasePrice: 300_000, contractDate });

test("A PROPERTY ABROAD SHOWS THE HOLDING-PERIOD DATE OF THE READER'S RESIDENCE", async () => {
  const ctx = await reader("DE");
  const { id } = await createProperty(ctx, { input: input("PT") });
  const { holding } = await getPropertyPage(ctx, { id });
  assert.ok(holding.milestone, "Portugal declares no period, Germany does, and the reader is German");
  assert.equal(holding.milestone.on, "2034-01-16");
});

test("A PROPERTY AT HOME IS UNCHANGED, AND CARRIES NO TREATY NOTICE", async () => {
  const ctx = await reader("DE");
  const { id } = await createProperty(ctx, { input: input("DE") });
  const { holding } = await getPropertyPage(ctx, { id });
  assert.equal(holding.milestone?.on, "2034-01-16");
  assert.equal(holding.treatyNotice, undefined);
});

test("THE PROPERTY'S OWN COUNTRY RULE IS NOT THE READER'S: a German flat, a Portuguese resident", async () => {
  const ctx = await reader("PT");
  const { id } = await createProperty(ctx, { input: input("DE") });
  const { holding } = await getPropertyPage(ctx, { id });
  assert.equal(holding.milestone, undefined, "the German ten years must not be applied to a Portuguese resident");
  assert.ok(
    holding.withheld && /Portugal/.test(holding.withheld) && /no holding period/.test(holding.withheld),
    holding.withheld,
  );
});

test("A RESIDENCE THAT IS NOT SET WITHHOLDS THE DATE AND SAYS THE RESIDENCE IS MISSING", async () => {
  const ctx = await reader(null);
  const { id } = await createProperty(ctx, { input: input("DE") });
  const { holding } = await getPropertyPage(ctx, { id });
  assert.equal(holding.milestone, undefined);
  assert.match(holding.withheld ?? "", /residence/i);
  assert.equal(holding.treatyNotice, undefined, "two countries are needed to name two countries");
});

test("A PROPERTY ABROAD CARRIES THE TWO-COUNTRY NOTICE, WHICH SAYS TREATIES ARE NOT MODELLED", async () => {
  const ctx = await reader("DE");
  const { id } = await createProperty(ctx, { input: input("PT") });
  const { holding } = await getPropertyPage(ctx, { id });
  assert.ok(holding.treatyNotice);
  assert.match(holding.treatyNotice, /Germany/);
  assert.match(holding.treatyNotice, /Portugal/);
  assert.match(holding.treatyNotice, /treat/i);
  assert.match(holding.treatyNotice, /not model/i);
});
