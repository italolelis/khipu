import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { after } from "node:test";
import { scopeFor } from "@/lib/scope";
import { ingest } from "../importer";
import { syncPrices } from "@/lib/prices/sync";
import { getAdapter } from "../registry";
import type { FetchResult, RawTransaction } from "../types";

/* ---------------------------------------------------------------------------
   A partial export must not redefine the depot.

   THE FAILURE, on real money. Holdings are replaced per source rather than
   appended to, which is right for a source that REPORTS its positions. A CSV
   adapter does not report them, it DERIVES them from whatever rows it was
   handed — so "the positions in this file" is only ever "the positions in
   whatever date range the user chose to export". Together, those two
   defensible behaviours meant a short upload cut a long-standing depot down to
   the handful of positions that file happened to mention, and reported success.

   IT DID NOT EVEN NEED NEW ROWS. Every transaction in the offending file was
   already stored and deduped away — zero inserted — and the holdings were
   deleted and rewritten regardless. A redundant re-upload was enough.

   The fix is to rebuild a derived source from stored history rather than from
   the file, which makes a partial export purely additive. These tests use the
   Trade Republic source id because the behaviour is keyed on the adapter's
   declared capability, and a made-up id has no capabilities at all.
--------------------------------------------------------------------------- */

const SOURCE = "traderepublic";
/* UNIQUE PER RUN, because the store is shared across the whole run on both
   adapters: one `.tmp/test.db` for fifty files, one Postgres schema rebuilt
   once per run. A fixed id would make these assertions depend on what the
   previous run of this file left behind. */
const TEST_USER = randomUUID();

const scope = scopeFor(TEST_USER);
await scope.store.users.ensure({
  name: "Derived holdings", email: "derived-holdings@example.invalid",
});

/**
 * Everything this source has ever put in, gone, so each run starts level.
 *
 * REMOVING THE ACCOUNTS IS ENOUGH, which is the schema's design rather than a
 * shortcut: `transactions` and `holdings` both reference `accounts.id` with
 * `ON DELETE CASCADE`, declared once in each schema file so the two cannot
 * drift. It is also stronger than what it replaced, which deleted the two
 * tables by hand and left the accounts behind.
 */
async function reset() {
  for (const account of await scope.store.accounts.list()) {
    await scope.store.accounts.remove(account.id);
  }
}

const ACCOUNTS = [
  { externalId: "cash", name: "Test cash", kind: "checking" as const, currency: "EUR", iban: null },
  { externalId: "depot", name: "Test depot", kind: "brokerage" as const, currency: "EUR", iban: null },
];

/** A buy, in the shape the adapter emits one. */
const buy = (id: string, date: string, isin: string, shares: number, price: number): RawTransaction => ({
  externalId: id, accountExternalId: "depot", date, amount: -(shares * price),
  currency: "EUR", description: `BUY ${isin}`, counterparty: isin, counterpartyIban: null,
  securityIsin: isin, quantity: shares, pricePerShare: price,
});

const WIDE = ["IE0000000001", "IE0000000002", "IE0000000003", "IE0000000004"];

/** Six years, four positions — the history that was already there. */
const history = (): FetchResult => ({
  accounts: ACCOUNTS,
  transactions: WIDE.map((isin, i) => buy(`h${i}`, `2020-0${i + 1}-15`, isin, 10, 100)),
  holdings: WIDE.map((isin) => ({
    accountExternalId: "depot", name: `Fund ${isin.slice(-1)}`, isin,
    value: 1_000, shares: 10, costBasis: 1_000, assetClass: "equity-etf",
  })),
  warnings: [],
});

/** Two months, one position — what a narrow export reconstructs. */
const narrow = (): FetchResult => ({
  accounts: ACCOUNTS,
  transactions: [buy("n1", "2026-07-02", WIDE[0]!, 5, 120)],
  holdings: [{
    accountExternalId: "depot", name: "Fund 1", isin: WIDE[0]!,
    value: 600, shares: 5, costBasis: 600, assetClass: "equity-etf",
  }],
  warnings: [],
});

const depot = async () =>
  (await scope.store.holdings.list()).filter((h) => h.isin?.startsWith("IE"));

test("A NARROW EXPORT OVER A WIDE HISTORY LEAVES EVERY POSITION STANDING", async () => {
  /* The bug, in one assertion. The narrow file mentions one of the four
     positions; the other three used to be deleted because the file did not
     name them. */
  await reset();
  await ingest(scope, SOURCE, history());
  assert.equal((await depot()).length, 4, "the wide import did not produce four positions");

  await ingest(scope, SOURCE, narrow());

  assert.equal((await depot()).length, 4,
    `a two-month export destroyed ${4 - (await depot()).length} positions it simply did not mention`);
});

test("and the position the narrow export DOES mention gains its shares", async () => {
  /* Additive, not merely non-destructive. Ten shares were already stored and
     the file adds five, so the rebuild has to see fifteen — reading the file
     alone would say five and reading only the old holding would say ten. */
  await reset();
  await ingest(scope, SOURCE, history());
  await ingest(scope, SOURCE, narrow());

  const touched = (await depot()).find((h) => h.isin === WIDE[0]);
  assert.equal(touched?.shares, 15);
  assert.equal(touched?.costBasis, 1_600, "1,000 already spent, plus 600 in this file");
});

test("A REDUNDANT RE-UPLOAD OF A NARROW FILE CHANGES NOTHING", async () => {
  /* The sharpest form of the bug, and the one that actually happened: the
     destructive path never depended on new data arriving. Every row in the
     offending file was already stored and deduped away — `rows_inserted` was
     zero — and the depot was deleted and rewritten regardless.

     Re-uploading the WIDE file would not show it, because rewriting the same
     four positions from the same file lands on the same numbers. It takes a
     narrow file whose rows are all already known: nothing to insert, and
     everything it fails to mention to lose. */
  await reset();
  await ingest(scope, SOURCE, history());
  await ingest(scope, SOURCE, narrow());
  const before = (await depot()).map((h) => `${h.isin}:${h.shares}:${h.costBasis}`).sort();
  assert.equal(before.length, 4);

  const again = await ingest(scope, SOURCE, narrow());

  assert.equal(again.inserted, 0, "the second upload was supposed to be entirely duplicate");
  assert.deepEqual((await depot()).map((h) => `${h.isin}:${h.shares}:${h.costBasis}`).sort(), before,
    "an upload that inserted nothing still changed the depot");
});

test("a position sold down to nothing still disappears", async () => {
  /* The rebuild must not become a ratchet. Reconstructing from history is
     additive about FILES, not about shares — a position genuinely closed by a
     sale has to leave, or the fix for a depot that shrank wrongly becomes a
     depot that can never shrink at all. */
  await reset();
  await ingest(scope, SOURCE, history());

  await ingest(scope, SOURCE, {
    accounts: ACCOUNTS,
    transactions: [{
      externalId: "s1", accountExternalId: "depot", date: "2026-08-01", amount: 1_400,
      currency: "EUR", description: `SELL ${WIDE[1]}`, counterparty: WIDE[1]!, counterpartyIban: null,
      securityIsin: WIDE[1]!, quantity: -10, pricePerShare: 140,
    }],
    holdings: [], warnings: [],
  });

  assert.ok(!(await depot()).some((h) => h.isin === WIDE[1]), "a fully sold position is still held");
  assert.equal((await depot()).length, 3);
});

test("A TRANSFER OUT TAKES ITS COST WITH IT, PROPORTIONALLY", async () => {
  /* The case that proves the rebuild shares one implementation with the
     adapter rather than re-deriving cost from the amount column. A delivery
     moves shares and no cash, so summing amounts leaves the WHOLE cost sitting
     on the fraction that stayed behind — 1,000 on four shares here instead of
     400. See `positions.ts`. */
  await reset();
  await ingest(scope, SOURCE, history());

  await ingest(scope, SOURCE, {
    accounts: ACCOUNTS,
    transactions: [{
      externalId: "d1", accountExternalId: "depot", date: "2026-08-02", amount: 0,
      currency: "EUR", description: `FREE_DELIVERY ${WIDE[2]}`, counterparty: WIDE[2]!,
      counterpartyIban: null, securityIsin: WIDE[2]!, quantity: -6, pricePerShare: undefined,
    }],
    holdings: [], warnings: [],
  });

  const left = (await depot()).find((h) => h.isin === WIDE[2]);
  assert.equal(left?.shares, 4);
  assert.equal(left?.costBasis, 400, "cost has to leave with the shares, not stay behind");
});

test("a source that reports its positions is still replaced wholesale", async () => {
  /* The other half of the capability, and the reason it is a capability rather
     than a blanket change of behaviour. An API returning live positions is
     authoritative about absence: a position it stops naming has genuinely been
     sold, and keeping it would be the mirror-image bug. */
  assert.equal(getAdapter("trading212")?.capabilities.holdings, "reports");
  assert.equal(getAdapter(SOURCE)?.capabilities.holdings, "derives");
});

test("A POSITION THE REBUILD CANNOT SEE IS KEPT, NOT DELETED", async () => {
  /* THE REGRESSION THIS BRANCH NEARLY SHIPPED, found in review and worth the
     length because it is the same shape as the bug being fixed.

     A transaction only carries `securityIsin` when the identifier is
     ISIN-shaped, but the position accumulator keys on the raw symbol whatever
     shape it is. So a position identified by something that is not an ISIN
     lands with `security_id` NULL, the rebuild cannot see it — and because the
     derived path discards the file's own reconstruction AND still deletes
     wholesale, it would vanish altogether. Worse than before the fix, which
     at least emitted it with no isin.

     A position the rebuild structurally cannot account for therefore falls
     back to what the file said, which is exactly the old behaviour for exactly
     those rows: no better, and no longer catastrophically worse. */
  await reset();
  await ingest(scope, SOURCE, history());

  await ingest(scope, SOURCE, {
    accounts: ACCOUNTS,
    transactions: [{
      externalId: "x1", accountExternalId: "depot", date: "2026-08-03", amount: -250,
      currency: "EUR", description: "BUY NOTANISIN", counterparty: "NOTANISIN",
      counterpartyIban: null, quantity: 2, pricePerShare: 125,
    }],
    holdings: [{
      accountExternalId: "depot", name: "Unlisted thing", isin: undefined,
      value: 250, shares: 2, costBasis: 250, assetClass: "stock",
    }],
    warnings: [],
  });

  const all = await scope.store.holdings.list();
  assert.ok(all.some((h) => h.name === "Unlisted thing"),
    `a position with no ISIN was deleted rather than kept: ${all.map((h) => h.name).join(", ")}`);
  assert.equal((await depot()).length, 4, "and the four ISIN positions are still there too");
});

test("a file that still lists a position history says was SOLD does not resurrect it", async () => {
  /* The trap in the fallback above, and it was live for one commit. Falling
     back for any holding the rebuild did not emit resurrects the ones it
     deliberately closed: a narrow export covering a period when a position was
     open still lists it, and history knows it was sold since.

     So the fallback is for holdings with no identifier at all — the ones the
     rebuild CANNOT see — never for the ones it looked at and dropped. */
  await reset();
  await ingest(scope, SOURCE, history());
  await ingest(scope, SOURCE, {
    accounts: ACCOUNTS,
    transactions: [{
      externalId: "s9", accountExternalId: "depot", date: "2026-08-01", amount: 1_400,
      currency: "EUR", description: `SELL ${WIDE[3]}`, counterparty: WIDE[3]!, counterpartyIban: null,
      securityIsin: WIDE[3]!, quantity: -10, pricePerShare: 140,
    }],
    holdings: [], warnings: [],
  });
  assert.ok(!(await depot()).some((h) => h.isin === WIDE[3]), "precondition: it should be closed");

  // An older, narrower export that still believes the position is open.
  await ingest(scope, SOURCE, {
    accounts: ACCOUNTS,
    transactions: [],
    holdings: [{
      accountExternalId: "depot", name: "Fund 4", isin: WIDE[3]!,
      value: 1_000, shares: 10, costBasis: 1_000, assetClass: "equity-etf",
    }],
    warnings: [],
  });

  assert.ok(!(await depot()).some((h) => h.isin === WIDE[3]),
    "a sold position came back because a stale file still listed it");
});

after(async () => {
  // The store outlives this file; the `users` row is unique to this run and is
  // counted by nothing. See `reset` for why the accounts are enough.
  await reset();
});

test("A PROVIDER SPLIT AFTER A BUY RESTATES THE DERIVED SHARES, and what the buy cost does not move", async () => {
  /* The rebuild summed raw quantities, so 3 shares bought before a 3-for-1 read
     as 3 in the depot while `performance.ts` counted 9 — two answers for one
     position (ADR-0018). Only splits dated AFTER the fill restate it, and the
     cost is money, which a split never changes. */
  await reset();
  const isin = "IE000SPLIT01";
  const symbol = `SPLIT-${randomUUID()}`;
  await scope.shared.securities.upsert({ id: isin, isin, name: "Splitter", assetClass: null });
  await scope.shared.securities.resolve(isin, {
    symbol, currency: null, exchange: null, provider: "test", resolvedAt: "2026-01-01",
  });
  await scope.shared.priceSplits.record(symbol, [{ date: "2026-06-01", ratio: 3 }]);

  await ingest(scope, SOURCE, {
    accounts: ACCOUNTS,
    transactions: [
      buy("sp-before", "2026-05-01", isin, 3, 100),
      // Dated after the split: already in today's shares, so it must NOT be restated.
      buy("sp-after", "2026-07-01", isin, 2, 40),
    ],
    holdings: [], warnings: [],
  });

  const held = (await scope.store.holdings.list()).find((h) => h.isin === isin);
  assert.equal(held?.shares, 11, "3 before a 3:1 split is 9, and 2 after it stays 2");
  assert.equal(held?.costBasis, 380, "a split changed what the position cost");
});

/** A price sync with the network refused, so it learns nothing itself and
 *  only what is already stored decides the outcome. */
async function offlineSync() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("offline", { status: 503 })) as typeof fetch;
  try {
    await syncPrices(scope);
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("A SPLIT LEARNED AFTER THE IMPORT RESTATES THE DEPOT ON THE NEXT PRICE SYNC", async () => {
  /* The order a fresh install actually runs in: the Statement is imported
     first, before any symbol is resolved, so every split factor is 1 and the
     depot is stored at the raw count. A price sync then records the split.
     The rebuild ran only on import, so the position stayed at 3 until somebody
     happened to re-import — a projection whose input changed with nothing
     refreshing it (ADR-0008).

     THE SPLIT IS RECORDED BEFORE THIS USER'S SYNC, NOT DURING IT, because
     `priceSplits` is shared: another user's sync is what usually learns it.
     A rebuild gated on "this sync recorded a split" skipped exactly this case.
     The network is refused, so the sync learns nothing new itself. */
  await reset();
  /* A FRESH ISIN, SO THE ROW IS GENUINELY UNRESOLVED. This used to resolve a
     fixed one to a split-less stand-in and then resolve it again; the port now
     writes a resolution only while the row has no symbol (F-da5c13f792), so a
     second resolution of one row is exactly what it refuses. */
  /* Ending in a digit: an ISIN's last character is its check digit, and the
     trade path does not read a string ending in a letter as one (`ISIN` in
     `src/lib/security-id.ts`). */
  const isin = `IE${randomUUID().replace(/-/g, "").slice(0, 9).toUpperCase()}2`;
  const symbol = `SPLIT-${randomUUID()}`;
  await scope.shared.securities.upsert({ id: isin, isin, name: "Late splitter", assetClass: null });

  await ingest(scope, SOURCE, {
    accounts: ACCOUNTS,
    transactions: [buy("late-before", "2026-05-01", isin, 3, 100)],
    holdings: [], warnings: [],
  });
  const before = (await scope.store.holdings.list()).find((h) => h.isin === isin);
  assert.equal(before?.shares, 3, "no split is known yet, so the raw count is right");

  await scope.shared.securities.resolve(isin, {
    symbol, currency: null, exchange: null, provider: "test", resolvedAt: "2026-01-01",
  });
  await scope.shared.priceSplits.record(symbol, [{ date: "2026-06-01", ratio: 3 }]);

  await offlineSync();

  const held = (await scope.store.holdings.list()).find((h) => h.isin === isin);
  assert.equal(held?.shares, 9, "the split was known before this sync and the depot never heard");
  assert.equal(held?.costBasis, 300, "a split changed what the position cost");
});

test("A PRICE SYNC THAT CHANGES NOTHING LEAVES THE DEPOT'S ROWS ALONE", async () => {
  /* EVERY SYNC REBUILDS NOW, and a rebuild that replaced the rows regardless
     handed every holding a new id every night. Nothing references a holding's
     id in the schema, but the reader does: a manual value typed into a form
     opened before the sync is saved against the old id, and `setManualValue`
     updates nothing and says nothing. A sync whose rebuild matches what is
     stored must leave the rows, ids and all, as they were. */
  await reset();
  const isin = "IE000STEADY1";
  await ingest(scope, SOURCE, {
    accounts: ACCOUNTS,
    transactions: [buy("steady-1", "2026-03-02", isin, 4, 50)],
    holdings: [], warnings: [],
  });
  const before = (await scope.store.holdings.list()).find((h) => h.isin === isin);
  assert.ok(before, "the import derived no position");
  await scope.store.holdings.setManualValue(before.id, {
    marketValue: 260, marketValueAsOf: "2026-03-03", marketValueSource: "manual",
  });

  await offlineSync();

  const after = (await scope.store.holdings.list()).find((h) => h.isin === isin);
  assert.equal(after?.id, before.id, "an unchanged depot was deleted and re-inserted");
  assert.equal(after?.shares, 4);
  assert.equal(after?.marketValue, 260, "the reader's own figure did not survive the sync");
  assert.equal(after?.marketValueSource, "manual");
});
