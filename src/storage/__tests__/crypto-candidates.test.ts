import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor, type Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   khipu-private#176 — a transaction on a hand-added account was never a crypto candidate.

   `crypto-candidates.sql` excludes THIS SOURCE'S OWN accounts with
   `a.source_key not like @prefix` (SQLite) / `$2` (Postgres), so that a coin
   the crypto import already created cannot be fed back in and re-decided. For
   an account somebody TYPED IN rather than imported, `source_key` is NULL —
   and `NULL NOT LIKE @prefix` is NULL, not true, under three-valued logic. So
   that row was silently excluded from the candidate set on BOTH dialects, in
   the same direction, which is exactly why no parity check between them could
   ever have caught it: the fix has to be verified by reading the SQL's actual
   answer, not by comparing one dialect to the other.

   Driven through `scope.store.reports.cryptoCandidates` directly rather than
   through `importCryptoTrades` — that path lives in `src/lib/sources/`, out of
   this lane's scope, and the defect is entirely inside the query this file
   owns. `crypto-import.test.ts` covers the end-to-end reconciliation.
--------------------------------------------------------------------------- */

const CRYPTO_SOURCE = "bunq-crypto";

const scopes: Scope[] = [];
function freshScope() {
  const scope = scopeFor(randomUUID());
  scopes.push(scope);
  return scope;
}

test(`crypto-candidates answers, and it is the ${adapter} adapter answering`, () => {
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("A HAND-ADDED ACCOUNT'S TRANSACTION IS A CANDIDATE, null source_key included", async () => {
  const scope = freshScope();
  await scope.store.users.ensure({ name: "Hand-added" });

  /* `sourceKey` omitted — the schema default is NULL, exactly what the
     settings form leaves for an account nobody imported. Before khipu-private#176 this row
     never appeared in `cryptoCandidates` on either adapter. */
  const handAdded = await scope.store.accounts.create({
    name: "Typed in", kind: "checking", currency: "EUR",
  });
  assert.equal(handAdded.sourceKey, null, "the fixture must exercise a null source_key");

  const tx = await scope.store.transactions.create({
    accountId: handAdded.id, date: "2025-08-14", amount: -500, currency: "EUR",
    description: "Purchase of Bitcoin.", externalId: "handadded-pay-1",
  });

  const candidates = await scope.store.reports.cryptoCandidates(CRYPTO_SOURCE);
  assert.ok(candidates.some((c) => c.id === tx.id),
    "a transaction on an account with a null source_key was not a crypto candidate");
});

test("THIS SOURCE'S OWN ACCOUNT IS STILL EXCLUDED, null-account fix included", async () => {
  /* The guard the whole query exists for must survive the fix: feeding a
     crypto import's own created debit back in as a candidate would let a
     second import "enrich" its own creation into a different shape. This
     account's source_key is NOT null, so it was never the row khipu-private#176 is about —
     asserted here so the identity-scoped part of the predicate is not the part
     that quietly stopped working. */
  const scope = freshScope();
  await scope.store.users.ensure({ name: "Own custody" });

  const custody = await scope.store.accounts.create({
    sourceKey: `${CRYPTO_SOURCE}-custody`, name: "bunq crypto", kind: "custody", currency: "EUR",
  });
  const tx = await scope.store.transactions.create({
    accountId: custody.id, date: "2025-08-14", amount: -500, currency: "EUR",
    description: "created by the crypto import itself", externalId: `${CRYPTO_SOURCE}-created-1`,
  });

  const candidates = await scope.store.reports.cryptoCandidates(CRYPTO_SOURCE);
  assert.ok(!candidates.some((c) => c.id === tx.id),
    "this source's own custody account re-entered its own candidate set");
});

after(async () => {
  for (const scope of scopes) {
    for (const account of await scope.store.accounts.list()) {
      await scope.store.accounts.remove(account.id);
    }
  }
});
