import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { adapter } from "@/storage";
import { globalScope, scopeFor, type Scope } from "@/lib/scope";
import { importCryptoTrades, CRYPTO_SOURCE } from "../crypto/import";
import { syncSecurities } from "@/lib/prices/sync";
import type { CryptoTrade } from "../crypto/reconcile";

/* ---------------------------------------------------------------------------
   Applying the decisions, against a real database.

   THE DOUBLE COUNT IS THE ONLY THING THAT MATTERS HERE. A crypto purchase is
   already in the bank feed as an ordinary €500 outflow. If this writes a second
   debit, spending is overstated by every coin ever bought and nothing on screen
   says so. So the assertion is arithmetic over the whole account: total spent
   before, total spent after, unchanged.

   Against the real database on purpose, like `importer.test.ts` beside it — a
   mock would prove the mock behaves. Its own user, so nothing here perturbs or
   is perturbed by whatever is in the development database.
--------------------------------------------------------------------------- */

/* A USER PER TEST, AND THE FIRST VERSION SHARED ONE.
   Every test here seeds the same €500 debit on 2025-08-14, so by the fourth
   test there were four of them and the trade matched all four — correctly
   refused as ambiguous, and every later assertion failed for a reason that was
   the fixture rather than the code. Sharing state between tests whose whole
   subject is "how many things match this" was never going to hold.

   AND A FRESH UUID RATHER THAN A COUNTED ONE, SINCE khipu-private#146. The ids used to be
   derived from a counter, so running this file twice against the same store hit
   a unique constraint in the FIXTURE — which the old version worked around by
   deleting three tables first. A UUID per scope needs no clearing at all, and
   on Postgres, where the schema is rebuilt once per run rather than per file,
   the counter would have collided with whatever else the run had created. */
const scopes: Scope[] = [];
function freshScope() {
  const scope = scopeFor(randomUUID());
  scopes.push(scope);
  return { scope, userId: scope.userId };
}

/** An invented row in the shape of a real export, to the cent. */
const BUY: CryptoTrade = {
  date: "2025-08-14", kind: "BUY",
  sourceAmount: 500, sourceUnit: "EUR",
  targetAmount: 0.00456422, targetUnit: "BTC",
  targetPrice: 109000.00, targetPriceUnit: "EUR",
  fee: 2.5, feeUnit: "EUR",
};

/**
 * A bank account with the crypto debit already in it, as bunq delivers it.
 *
 * BUILT THROUGH THE PORT SINCE khipu-private#146, so this file runs on both adapters — and
 * `transactions.create` rather than `upsert`, because a fixture that MEANS a
 * new row should fail if one is already there rather than quietly updating it.
 */
async function bankWithPurchase(scope: Scope): Promise<{ accountId: string; txId: number }> {
  await scope.store.users.ensure({ name: "Crypto", email: `crypto-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    sourceKey: "__bank__", name: "Main", kind: "checking", currency: "EUR",
  });
  const tx = await scope.store.transactions.create({
    accountId: account.id, date: "2025-08-14", amount: -500, currency: "EUR",
    description: "Purchase of 0.004564220000000 Bitcoin.", counterparty: "Bitcoin",
    externalId: "__bank__-pay-1",
  });
  return { accountId: account.id, txId: tx.id };
}

/**
 * The signed sum over one account, which is THE assertion in this file.
 *
 * `accountTotals()` RATHER THAN A `SUM`, because the reporting port already
 * answers exactly this question and its Postgres copy carries the `::int` on
 * the count and returns the sum as a `double precision`. A hand-written `SUM`
 * in a test is a second implementation of the query the app uses, and this one
 * is about a total being UNCHANGED — where the two disagreeing would look like
 * the code being right.
 */
async function spentOn(scope: Scope, accountId: string): Promise<number> {
  const row = (await scope.store.reports.accountTotals())
    .find((a) => a.accountId === accountId);
  return row?.total ?? 0;
}

/** The three columns the crypto import attaches, and the amount it must not touch. */
async function txById(scope: Scope, id: number) {
  const t = await scope.store.transactions.find(id);
  assert.ok(t, `transaction ${id} is gone`);
  return {
    securityId: t.securityId, quantity: t.quantity,
    pricePerShare: t.pricePerShare, amount: t.amount,
  };
}

/** Every position this scope holds, summed — the re-import assertions' subject. */
async function depot(scope: Scope) {
  const rows = await scope.store.holdings.list();
  return { n: rows.length, shares: rows.reduce((a, h) => a + (h.shares ?? 0), 0) };
}

/** The custody position this source wrote, or undefined. */
async function custodyHolding(scope: Scope) {
  const custody = (await scope.store.accounts.list())
    .find((a) => a.sourceKey?.startsWith(`${CRYPTO_SOURCE}-`));
  if (!custody) return undefined;
  return (await scope.store.holdings.list({ accountIds: [custody.id] }))[0];
}

test(`the crypto import answers, and it is the ${adapter} adapter answering`, () => {
  // A parity suite that ran twice on the same database would pass twice and
  // prove half as much; `store-parity.test.ts` says so at greater length.
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("THE MONEY IS NOT COUNTED TWICE — the debit already there is the one that is used", async () => {
  const { scope } = freshScope();
  const { accountId, txId } = await bankWithPurchase(scope);
  const before = await spentOn(scope, accountId);

  const r = await importCryptoTrades(scope, [BUY]);

  assert.equal(r.enriched, 1);
  assert.equal(r.created, 0, "a second debit was written for money already counted");
  assert.equal(await spentOn(scope, accountId), before, "the total spent moved");

  const t = await txById(scope, txId);
  assert.equal(t.securityId, "coin:BTC");
  assert.equal(t.quantity, 0.00456422);
  assert.equal(t.pricePerShare, 109000.00);
  assert.equal(t.amount, -500, "the gross debit was rewritten");
});

test("RE-IMPORTING THE SAME FILE CHANGES NOTHING", async () => {
  /* khipu-private#146'S IDEMPOTENCY CRITERION FOR THIS PATH, ON BOTH ADAPTERS. The coin
     position is DERIVED — summed from every crypto transaction there is —
     rather than accumulated, which is what makes a re-import unable to double
     it. The transaction the trade attaches to is matched by
     `reports.cryptoCandidates`, and the one it CREATES is keyed on
     `(account_id, external_id)` like every other import. */
  const { scope } = freshScope();
  const { accountId } = await bankWithPurchase(scope);
  await importCryptoTrades(scope, [BUY]);
  const afterFirst = await spentOn(scope, accountId);
  const holdingsFirst = await depot(scope);

  const second = await importCryptoTrades(scope, [BUY]);

  assert.equal(await spentOn(scope, accountId), afterFirst,
    "the second import moved the total spent");
  assert.deepEqual(await depot(scope), holdingsFirst, "the position doubled on a re-import");
  assert.equal(second.created, 0);

  /* AND A THIRD TIME, which is what catches a snapshot gone stale rather than
     absent: the SQLite adapter answers `inserted` by reading the key before the
     write, so a bug that read it once would still be right on the second run
     and wrong on the third. */
  const third = await importCryptoTrades(scope, [BUY]);
  assert.equal(third.created, 0);
  assert.deepEqual(await depot(scope), holdingsFirst);
});

test("A TRADE WITH NO MATCHING DEBIT IS STILL IMPORTED, on an account that is not cash", async () => {
  /* Crypto bought before the bank history starts must not be lost. It lands on
     the custody account, whose whole purpose is that its balance can never be
     added to net worth as cash — the coin's value is the holding. */
  const { scope } = freshScope();
  await scope.store.users.ensure({ name: "Crypto orphan" });
  const orphan: CryptoTrade = { ...BUY, date: "2019-01-02" };
  const r = await importCryptoTrades(scope, [orphan]);
  assert.equal(r.created, 1);
  assert.equal(r.enriched, 0);

  const row = (await scope.store.transactions.list()).find((t) => t.date === "2019-01-02");
  assert.ok(row, "the orphaned trade was not written at all");
  const account = await scope.store.accounts.find(row.accountId);
  assert.equal(account?.kind, "custody",
    "a created crypto debit landed somewhere its balance is counted as cash");
  assert.equal(row.securityId, "coin:BTC");
  assert.equal(row.amount, -500);
});

test("A CREATED PURCHASE IS FILED BY THE READER'S RULES", async () => {
  const { scope } = freshScope();
  await scope.store.users.ensure({ name: "Crypto rules" });
  const category = await scope.store.categories.create({
    name: "Crypto", slug: "crypto", bucket: "invest",
  });
  const rule = await scope.store.rules.create({
    pattern: "/^purchase of /i", categoryId: category.id,
  });

  await importCryptoTrades(scope, [BUY]);

  const [row] = await scope.store.transactions.list();
  assert.equal(row?.categoryId, category.id);
  assert.equal(row?.ruleId, rule.id, "the row does not say which rule filed it");
});

test("A RULE THAT MARKS INTERNAL REACHES A CREATED PURCHASE", async () => {
  const { scope } = freshScope();
  await scope.store.users.ensure({ name: "Crypto internal" });
  await scope.store.rules.create({ pattern: "/^purchase of /i", marksInternal: true });

  await importCryptoTrades(scope, [BUY]);

  const [row] = await scope.store.transactions.list();
  assert.equal(row?.isInternal, true);
  assert.equal(row?.internalReason, "rule");
});

test("A SPENDING RULE FOR ANY ACCOUNT DOES NOT REACH A CREATED PURCHASE", async () => {
  const { scope } = freshScope();
  await scope.store.users.ensure({ name: "Crypto guard" });
  const category = await scope.store.categories.create({
    name: "Shopping", slug: "shopping", bucket: "variable",
  });
  await scope.store.rules.create({ pattern: "/^purchase of /i", categoryId: category.id });

  await importCryptoTrades(scope, [BUY]);

  const [row] = await scope.store.transactions.list();
  assert.equal(row?.categoryId, null, "an asset purchase was filed as spending");
});

test("THE POSITION IS THE SUM OF THE TRADES, at cost and unpriced", async () => {
  /* At cost, with no market value, is exactly how an unpriced security already
     appears. A holding that invented a value here would be a number the app
     cannot defend.
   *
   * EVERY FIGURE IS ASSERTED AS A NUMBER BY THE COMPARISON ITSELF, which is
   * where a `double precision` arriving as a string would show: `Math.abs("500"
   * - 500)` is 0, but `shares` is read off a `sum` over `double precision` in
   * `coin-positions.sql` and ADR-0004 rejected `numeric` money columns
   * precisely because `pg` returns those as strings. The `typeof` below is the
   * assertion that would catch it rather than coerce past it. */
  const { scope } = freshScope();
  await bankWithPurchase(scope);
  await importCryptoTrades(scope, [BUY]);

  const h = await custodyHolding(scope);
  assert.ok(h, "no holding was written for a coin that was bought");
  assert.equal(h.isin, null, "a coin has no ISIN, and inventing one collides with a real security");
  assert.equal(h.symbolHint, "BTC");
  assert.equal(h.assetClass, "crypto");
  assert.equal(h.marketValue, null, "an unpriced coin must not claim a market value");
  assert.equal(typeof h.shares, "number", "a summed quantity arrived as a string");
  assert.equal(typeof h.value, "number", "a summed cost arrived as a string");
  assert.ok(Math.abs((h.shares as number) - 0.00456422) < 1e-12);
  // Cost is the GROSS, fee included — what actually left the account.
  assert.ok(Math.abs(h.value - 500) < 0.005, `cost was ${h.value}, not the gross 500`);
});

test("A COIN IS ONE SECURITY, keyed by its namespaced ticker and not by its case", async () => {
  /* `syncSecurities` reaches securities from two directions — the holdings, and
     the trade history for positions no longer held — and the second one
     uppercased what it found. An ISIN is uppercase by convention so that was
     right for every security that existed before; `coin:BTC` came back as
     `COIN:BTC` and became a SECOND row for the same coin. Two securities, two
     price resolutions, and a holding pointing at one of them.

     Also asserted: the key comes from `assetClass`, not from the identifier
     failing to look like an ISIN. That is what lets a coin be routed to the
     crypto price provider by what it is. */
  const { scope } = freshScope();
  await bankWithPurchase(scope);
  await importCryptoTrades(scope, [BUY]);
  await syncSecurities(scope);

  /* READ OFF THE SHARED STORE, WHICH IS WHAT `securities` IS. It carries no
     `user_id` — `src/domain/market.ts` argues why it must not — so this is a
     reading about the whole installation and the filter has to be the key
     rather than the reader. */
  const rows = (await globalScope().shared.securities.list())
    .filter((sec) => sec.id.toLowerCase() === "coin:btc");
  assert.deepEqual(rows.map((r) => r.id).sort(), ["coin:BTC"],
    "the coin was filed under more than one key, or under the wrong one");
});

test("A REFUSED ROW IS COUNTED AND SAYS WHY, and does not stop the others", async () => {
  const { scope } = freshScope();
  const { accountId } = await bankWithPurchase(scope);
  const before = await spentOn(scope, accountId);
  const r = await importCryptoTrades(scope, [{ ...BUY, kind: "SWAP" }, BUY]);

  assert.equal(r.read, 2);
  assert.equal(r.refused.length, 1);
  assert.match(r.refused[0]!.reason, /SWAP/);
  assert.equal(r.refused[0]!.row, 1, "the refusal must say which row of the file");
  assert.equal(r.enriched, 1, "one refusal stopped a good row importing");
  assert.equal(await spentOn(scope, accountId), before);
});

test("A DRY RUN WRITES NOTHING, which is what makes the preview a preview", async () => {
  /* The same load-bearing property `importer.test.ts` guards for the generic
     path: the preview runs the real import and rolls it back, so if the
     rollback stops working the preview silently becomes an import.
   *
   * AND IT IS THE PORT'S UNIT OF WORK ON BOTH ADAPTERS SINCE khipu-private#146. On Postgres
   * that is `BEGIN` on one checked-out client with the store bound to it; on
   * SQLite a manual `BEGIN` on the one shared connection. The assertion is the
   * same either way, which is the only reason this file can run twice. */
  const { scope } = freshScope();
  const { accountId, txId } = await bankWithPurchase(scope);
  const before = { spent: await spentOn(scope, accountId), tx: await txById(scope, txId) };
  const holdings = await depot(scope);

  const r = await importCryptoTrades(scope, [BUY], { dryRun: true });

  assert.equal(r.enriched, 1, "the dry run must still report what it would do");
  assert.equal(await spentOn(scope, accountId), before.spent);
  assert.deepEqual(await txById(scope, txId), before.tx,
    "the dry run enriched a transaction for real");
  assert.deepEqual(await depot(scope), holdings, "the dry run wrote a holding");
});

test("A PRICED COIN STAYS PRICED THROUGH A RE-IMPORT", async () => {
  /* The same delete-and-rewrite the generic importer had. Holdings here are a
     snapshot summed from every crypto transaction, so a re-import rebuilt the
     row from scratch and wrote `market_value` back to NULL — losing whatever
     the feed had computed, or worse, a figure the user had typed in.

     The value is carried at the stored price PER COIN, because a re-import can
     legitimately change the quantity and a total struck against a new one is
     the overstatement this is all here to avoid. */
  const { scope } = freshScope();
  await bankWithPurchase(scope);
  await importCryptoTrades(scope, [BUY]);

  const first = await custodyHolding(scope);
  assert.ok(first, "the fixture imported no position to price");
  const shares = first.shares;

  /* PRICED THROUGH `holdings.value`, WHICH IS THE METHOD `valueHoldings` USES.
     The hand-written UPDATE this replaced was unscoped — `WHERE user_id = ?`
     and nothing else — so it would have priced every position the scope held,
     and it could have written a combination of the three columns the sync never
     produces. A fixture that can reach a state the app cannot is a fixture that
     proves something about the fixture. */
  await scope.store.holdings.value(first.id, {
    marketValue: 1_000, marketValueAsOf: "2026-09-10", marketValueSource: "provider",
  });

  await importCryptoTrades(scope, [BUY]);

  const after = await custodyHolding(scope);
  assert.ok(after, "the re-import deleted the position rather than rebuilding it");
  assert.equal(after.shares, shares, "the quantity should not have moved");
  assert.equal(after.marketValue, 1_000, "a re-import wiped the price off a coin");
  assert.equal(after.marketValueSource, "provider");
  assert.notEqual(after.marketValue, after.value, "market value fell back to cost");
});

after(async () => {
  /* EVERY SCOPE THIS FILE MINTED, CLEARED. The store outlives the file — one
     `.tmp/test.db` for fifty files, one Postgres schema per run — so the
     accounts have to go or the next file counts them. Removing an account takes
     its transactions and holdings with it through `ON DELETE CASCADE`, declared
     once in each schema file. The `users` rows are left: their ids are unique
     to this run and there is deliberately no `users.remove` on the port. */
  for (const scope of scopes) {
    for (const account of await scope.store.accounts.list()) {
      await scope.store.accounts.remove(account.id);
    }
  }
});
