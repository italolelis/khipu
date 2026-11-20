import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { ingest } from "@/lib/sources/importer";
import type { FetchResult } from "@/lib/sources/types";

/* ---------------------------------------------------------------------------
   Transactions typed in by hand.

   The validation is dull and the actions test themselves through the UI. What
   is NOT dull, and is tested here, is the collision surface: a hand-made row
   lives in the same table, under the same unique key, as everything an
   importer writes. The two must not be able to destroy each other.

   These call the library directly rather than the server actions, because the
   actions need a request scope; the risk being tested is in the data, not in
   the wrapper.

   khipu-private#149 MOVED THE FIXTURES ONTO THE PORT AND CHANGED NOTHING ELSE. Every write
   below went through `db.insert` and every read through `db.select`, which is
   what put this file on `scripts/pg-pending.txt` in the first place — there was
   nothing SQLite-specific being exercised, only an untranslated call. Reading a
   transaction back by id goes through `scope.store.transactions.find`, the same
   method `setSplits` already uses; a filtered read goes through `list`, whose
   `accountId` filter is exactly the `WHERE` clause the raw query used to write
   by hand — and the two assertions that read EVERY transaction of the scope
   regardless of account call `list()` with no filter at all, which is the same
   set the old bare `eq(userId)` selected.
--------------------------------------------------------------------------- */

const USER = "3a3a3a3a-9999-4999-8999-aaaaaaaaaaaa";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "manual@example.invalid" });

/** What `createTransaction` writes, minus the request scope. */
async function manual(accountId: string, date: string, amount: number, description: string) {
  return (await scope.store.transactions.create({
    accountId, date, amount, currency: "EUR",
    description, externalId: `manual:${crypto.randomUUID()}`, isManual: true,
  })).id;
}

test("a hand-made row survives a re-import of the account it sits in", async () => {
  /* THE FAILURE THIS PREVENTS: the importer upserts on
     (account_id, external_id). If a manual row could ever be handed an id an
     adapter also produces, the next sync would overwrite the user's own entry
     with a bank row — the amount changes, nothing errors, and the only trace
     is a number that used to be right. The `manual:` prefix plus a UUID makes
     that impossible; this proves the whole path, not just the prefix. */
  const acct = (await scope.store.accounts.create({
    sourceKey: "ing-DE123", name: "Girokonto",
    institution: "ing", kind: "checking", externalId: "DE123",
  })).id;

  const cash = await manual(acct, "2025-04-10", -42.5, "Cash for the market");

  const result: FetchResult = {
    accounts: [{ externalId: "DE123", name: "Girokonto", kind: "checking", currency: "EUR" }],
    transactions: [
      { externalId: "ing-abc", accountExternalId: "DE123", date: "2025-04-10",
        amount: -42.5, currency: "EUR", description: "Something the bank sent" },
    ],
    holdings: [], warnings: [],
  };
  await ingest(scope, "ing", result);
  await ingest(scope, "ing", result);   // twice: re-import is the whole point

  const row = await scope.store.transactions.find(cash);
  assert.ok(row, "the manual row was deleted by a re-import");
  assert.equal(row.amount, -42.5, "a re-import overwrote a hand-entered amount");
  assert.equal(row.description, "Cash for the market", "a re-import overwrote the description");
  assert.equal(row.isManual, true);

  // And the bank's row is there exactly once, beside it rather than instead.
  const all = await scope.store.transactions.list({ accountId: acct });
  assert.equal(all.length, 2, `expected the manual row and one bank row, got ${all.length}`);
});

test("two manual rows that look identical are both kept", async () => {
  // Two €3 coffees on the same day are two coffees. An external id derived
  // from the content would silently collapse them into one.
  const acct = (await scope.store.accounts.create({
    sourceKey: "manual-wallet", name: "Wallet", kind: "cash",
  })).id;

  await manual(acct, "2025-04-11", -3, "Coffee");
  await manual(acct, "2025-04-11", -3, "Coffee");

  const rows = await scope.store.transactions.list({ accountId: acct });
  assert.equal(rows.length, 2, "the second identical entry was swallowed");
});

test("manual rows are findable, which is how a retroactive connection is reconciled", async () => {
  // If a source is connected later for an account that has hand-entered
  // history, someone has to find the overlap. A prefix match on the id is that
  // handle, and it only works while nothing else uses it. The port has no
  // `LIKE`, and does not need one: the scope's whole transaction list is a few
  // rows in this fixture, so filtering the prefix in TypeScript after
  // `list()` is the same read the raw query made, one step later.
  const all = await scope.store.transactions.list();
  const rows = all.filter((r) => r.externalId.startsWith("manual:"));
  assert.ok(rows.length >= 3);
  assert.ok(rows.every((r) => r.isManual), "a manual: id was written without the isManual flag");

  const imported = all.filter((r) => !r.isManual);
  assert.ok(imported.every((r) => !r.externalId.startsWith("manual:")),
    "an imported row was given a manual id");
});

test("a manual account is not mistaken for a syncable one", async () => {
  /* getDbStats drives the Sync button. An account nobody can sync must not
     make the app offer to sync it, and — the subtler half — must not make a
     database with no connections at all look connected. */
  const rows = (await scope.store.accounts.list())
    .filter((a) => a.sourceKey === "manual-wallet");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.institution, null,
    "a manual account claimed an institution, so it looks like an importable source");
});
