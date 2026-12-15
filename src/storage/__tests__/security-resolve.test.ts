import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { globalScope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   A listing is resolved once, for everybody, and the port is what keeps it so.

   `securities` is one row per instrument, shared by every reader who holds it
   (ADR-0041). `resolve` was an unconditional UPDATE by id, and the only
   "still unresolved" check was the price sync's in-memory filter, read before
   a loop of network calls. Two readers' syncs overlapping in that window meant
   the second answer replaced the first, and every reader of the row was
   repriced on whichever listing and currency the later sync picked
   (F-da5c13f792). Nothing on screen said a second resolution had happened.

   A fresh id per test: the table is global to the test database.
--------------------------------------------------------------------------- */

const fresh = async () => {
  const id = `XR${randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`;
  await globalScope().shared.securities.upsert({ id, isin: id, name: "Fund", assetClass: null });
  return id;
};

const resolution = (symbol: string, currency: string) => ({
  symbol, currency, exchange: null, provider: "test", resolvedAt: "2026-01-01",
});

test("A SECOND RESOLUTION OF A RESOLVED ROW WRITES NOTHING, and says so", async () => {
  const id = await fresh();
  const { securities } = globalScope().shared;

  assert.equal(await securities.resolve(id, resolution("FIRST.DE", "EUR")), true,
    "the first resolution of an unresolved row reported that it wrote nothing");
  assert.equal(await securities.resolve(id, resolution("SECOND.L", "GBp")), false,
    "a resolution that lost the race reported a write");

  const row = await securities.find(id);
  assert.equal(row?.symbol, "FIRST.DE", "a later sync replaced the listing every reader is priced on");
  assert.equal(row?.currency, "EUR", "a later sync replaced the currency every reader is priced in");
});

test("A ROW THAT FAILED BEFORE STILL RESOLVES, and the failure is cleared", async () => {
  const id = await fresh();
  const { securities } = globalScope().shared;
  await securities.fail(id, "no listing found at this provider");

  assert.equal(await securities.resolve(id, resolution("FUND.DE", "EUR")), true);
  const row = await securities.find(id);
  assert.equal(row?.symbol, "FUND.DE");
  assert.equal(row?.resolveError, null, "a resolved row kept the sentence saying it could not resolve");
});
