import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { globalScope, scopeFor, transact, type Scope } from "@/lib/scope";
import { analysePerformance, performanceKey } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   A WRITE TO THE READER'S OWN DATA MAKES THEIR SAVED PERFORMANCE STALE. #131.

   ADR-0043: a Precomputed result is current only while the counters it was
   built from are unchanged, and the storage adapter advances them in the same
   database transaction as the write — so no write path can forget. Each test
   here saves a result through `analysePerformance`, makes one kind of write
   through `scope.store`, and asks the port whether the saved result is still
   current: its stored counters against the same counters read now.

   The store-parity shape: `npm run test:unit` runs it on SQLite and
   `npm run test:pg` on Postgres.
--------------------------------------------------------------------------- */

const RUN = randomUUID().slice(0, 8);

type Fixture = { scope: Scope; accountId: string; security: string; tradeId: number };

async function readerWithATrade(): Promise<Fixture> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `own-writes-${randomUUID()}@example.invalid` });
  const security = `OWN-${RUN}-${randomUUID().slice(0, 6)}`;
  const symbol = `${security}.T`;
  const shared = globalScope().shared;
  await shared.securities.upsert({ id: security, isin: null, name: "Own-writes fund", assetClass: null });
  await shared.securities.resolve(security, {
    symbol, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2024-01-02",
  });
  await shared.prices.record(symbol, [
    { date: "2024-01-02", close: 100 },
    { date: "2024-03-01", close: 110 },
  ], "EUR");
  const { id: accountId } = await scope.store.accounts.create({
    sourceKey: `own-${security}`, name: "Broker", kind: "brokerage", currency: "EUR",
  });
  const trade = await scope.store.transactions.create({
    accountId, date: "2024-01-02", amount: -1_000, currency: "EUR",
    description: `Buy ${security}`, externalId: `${security}-buy`, securityId: security, quantity: 10,
  });
  return { scope, accountId, security, tradeId: trade.id };
}

/** Whether the result saved for this reader is still built from the counters as they stand. */
async function savedIsCurrent(scope: Scope): Promise<boolean> {
  const row = await scope.store.precomputed.read("performance", performanceKey({}));
  assert.ok(row, "no result was saved");
  const names = Object.keys(row.counters) as Parameters<typeof scope.store.precomputed.counters>[0];
  const now = await scope.store.precomputed.counters(names);
  return names.every((n) => now[n] === row.counters[n]);
}

/** Save today's result, check it is current, run the write, and report whether it still is. */
async function currentAfter(f: Fixture, write: (scope: Scope) => Promise<unknown>): Promise<boolean> {
  assert.ok(await analysePerformance(f.scope), "the fixture produced no performance");
  assert.equal(await savedIsCurrent(f.scope), true, "the result was stale before the write");
  await write(f.scope);
  return savedIsCurrent(f.scope);
}

test("A NEW TRADE MAKES THE SAVED RESULT STALE", async () => {
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.transactions.create({
    accountId: f.accountId, date: "2024-02-01", amount: -500, currency: "EUR",
    description: `Buy ${f.security}`, externalId: `${f.security}-buy-2`, securityId: f.security, quantity: 5,
  })), false);
});

test("AN IMPORTED TRADE MAKES THE SAVED RESULT STALE", async () => {
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.transactions.upsert({
    accountId: f.accountId, date: "2024-02-01", amount: 30, currency: "EUR",
    description: "Dividend from the own-writes fund", externalId: `${f.security}-div`,
  })), false);
});

test("FLAGGING A TRANSACTION INTERNAL MAKES THE SAVED RESULT STALE", async () => {
  /* Transfer detection rebuilds these flags, and income skips internal rows. */
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.transactions.reclassify(f.tradeId, {
    isInternal: true, internalReason: "netting",
  })), false);
});

test("REPLACING THE HOLDINGS MAKES THE SAVED RESULT STALE", async () => {
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.holdings.replaceAll([{
    accountId: f.accountId, name: "Own-writes fund", value: 1_100, shares: 10,
  }])), false);
});

test("RENAMING AN ACCOUNT MAKES THE SAVED RESULT STALE", async () => {
  /* Account names appear in the uncovered-position warning. */
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.accounts.update(f.accountId, { name: "Renamed" })), false);
});

test("CHANGING A SETTING MAKES THE SAVED RESULT STALE", async () => {
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.settings.set(
    "benchmark", JSON.stringify({ symbol: "IWDA.AS", label: "MSCI World" }),
  )), false);
});

test("CHANGING THE REPORTING CURRENCY MAKES THE SAVED RESULT STALE", async () => {
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.meta.save({ currency: "USD" })), false);
});

test("THE READER'S OWN SECURITY LABEL MAKES THE SAVED RESULT STALE", async () => {
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.securityLabels.record({
    securityId: f.security, name: "My name for it", assetClass: "etf",
  })), false);
});

test("THE READER'S OWN SYMBOL OVERRIDE MAKES THE SAVED RESULT STALE", async () => {
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.securityOverrides.set(
    f.security, `${f.security}.X`, "2024-06-01", "test",
  )), false);
});

test("A SYMBOL PINNED BY RESOLUTION MAKES THE SAVED RESULT STALE", async () => {
  /* `pin` is resolution steering this reader's listing, not the reader's hand —
     but it changes which closes value their position all the same. */
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => s.store.securityOverrides.pin(
    f.security, `${f.security}.P`, "2024-06-01", "test",
  )), false);
});

test("CLEARING THE READER'S OWN SYMBOL MAKES THE SAVED RESULT STALE", async () => {
  const f = await readerWithATrade();
  await f.scope.store.securityOverrides.set(f.security, `${f.security}.X`, "2024-06-01", "test");
  assert.equal(await currentAfter(f, (s) => s.store.securityOverrides.clear(f.security)), false);
});

test("A ROLLED-BACK WRITE LEAVES THE SAVED RESULT CURRENT", async () => {
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, (s) => assert.rejects(transact(s, async (tx) => {
    await tx.store.transactions.create({
      accountId: f.accountId, date: "2024-02-01", amount: -500, currency: "EUR",
      description: `Buy ${f.security}`, externalId: `${f.security}-rolled-back`,
      securityId: f.security, quantity: 5,
    });
    await tx.store.holdings.replaceAll([]);
    throw new Error("unwind");
  }), /unwind/)), true);
});

test("ANOTHER READER'S WRITE LEAVES THIS READER'S SAVED RESULT CURRENT", async () => {
  const f = await readerWithATrade();
  const other = await readerWithATrade();
  assert.equal(await currentAfter(f, () => Promise.all([
    other.scope.store.transactions.reclassify(other.tradeId, { isInternal: true, internalReason: "netting" }),
    other.scope.store.accounts.update(other.accountId, { name: "Theirs" }),
    other.scope.store.holdings.replaceAll([]),
    other.scope.store.settings.set("benchmark", "{}"),
    other.scope.store.securityLabels.record({ securityId: other.security, name: "Theirs", assetClass: null }),
  ])), true);
});

/* ---------------------------------------------------------------------------
   A WRITE THAT CHANGES NOTHING LEAVES THE SAVED RESULT CURRENT. Review of #129.

   An import re-files every row it reads, and most of them are already there
   exactly as read. Advancing on each made every sync — even one that found
   nothing new — discard the reader's saved performance. Each test writes the
   same thing twice; only the second, identical write is measured.
--------------------------------------------------------------------------- */

test("RE-IMPORTING AN UNCHANGED TRANSACTION LEAVES THE SAVED RESULT CURRENT", async () => {
  const f = await readerWithATrade();
  const row = {
    accountId: f.accountId, date: "2024-02-01", amount: 30, currency: "EUR",
    description: "Dividend from the own-writes fund", externalId: `${f.security}-div-again`,
  };
  await f.scope.store.transactions.upsert(row);
  assert.equal(await currentAfter(f, async (s) => {
    const again = await s.store.transactions.upsert(row);
    assert.equal(again.inserted, false);
    assert.equal(again.transaction.externalId, row.externalId, "a no-op upsert must still return the row");
  }), true);
});

test("RE-IMPORTING A CHANGED TRANSACTION STILL MAKES IT STALE", async () => {
  const f = await readerWithATrade();
  const row = {
    accountId: f.accountId, date: "2024-02-01", amount: 30, currency: "EUR",
    description: "Dividend from the own-writes fund", externalId: `${f.security}-div-moved`,
  };
  await f.scope.store.transactions.upsert(row);
  assert.equal(await currentAfter(f, (s) => s.store.transactions.upsert({ ...row, amount: 31 })), false);
});

test("A RE-IMPORT THAT FILLS IN WHERE OR IN WHAT A PAYMENT WAS MADE MAKES IT STALE, once", async () => {
  /* #150, #151. Performance reads neither fact, so this over-invalidates on
     purpose: the counter is the table's, and a list of columns performance does
     not read is one a new read would silently outgrow. The second import of the
     same facts changes nothing and must cost nothing. */
  const f = await readerWithATrade();
  const row = {
    accountId: f.accountId, date: "2024-02-01", amount: -30, currency: "EUR",
    description: "Card payment abroad", externalId: `${f.security}-abroad`,
  };
  await f.scope.store.transactions.upsert(row);

  const located = { ...row, country: "US" };
  assert.equal(await currentAfter(f, (s) => s.store.transactions.upsert(located)), false);
  assert.equal(await currentAfter(f, (s) => s.store.transactions.upsert(located)), true);

  const stated = { ...located, originalAmount: -33.5, originalCurrency: "USD" };
  assert.equal(await currentAfter(f, (s) => s.store.transactions.upsert(stated)), false);
  assert.equal(await currentAfter(f, async (s) => {
    const { transaction } = await s.store.transactions.upsert(stated);
    assert.equal(transaction.country, "US");
    assert.equal(transaction.originalAmount, -33.5, "a no-op upsert must still return the stored facts");
  }), true);
});

test("FREEZING A WRAPPED YEAR LEAVES THE SAVED RESULT CURRENT", async () => {
  /* #152. A snapshot is a copy of the reader's figures, and performance never
     reads it back, so storing one moves no input. */
  const f = await readerWithATrade();
  assert.equal(await currentAfter(f, async (s) => {
    assert.equal(await s.store.wrapped.insert({
      year: 2026, cutoff: "12-22", generatedAt: 0, factsVersion: 1, designVersion: "2026",
      benchmarks: {}, inputsHash: "none", facts: {}, syncFailures: [],
    }), true);
  }), true);
});

test("RE-FILING AN UNCHANGED ACCOUNT LEAVES THE SAVED RESULT CURRENT", async () => {
  const f = await readerWithATrade();
  const account = { name: "Broker", kind: "brokerage", currency: "EUR" } as const;
  await f.scope.store.accounts.upsertBySourceKey(`own-refiled-${f.security}`, account);
  assert.equal(await currentAfter(f, async (s) => {
    const row = await s.store.accounts.upsertBySourceKey(`own-refiled-${f.security}`, account);
    assert.equal(row.name, "Broker", "a no-op upsert must still return the row");
  }), true);
});

test("RE-FILING A CHANGED ACCOUNT STILL MAKES IT STALE", async () => {
  const f = await readerWithATrade();
  const account = { name: "Broker", kind: "brokerage", currency: "EUR" } as const;
  await f.scope.store.accounts.upsertBySourceKey(`own-renamed-${f.security}`, account);
  assert.equal(await currentAfter(f, (s) =>
    s.store.accounts.upsertBySourceKey(`own-renamed-${f.security}`, { ...account, name: "Renamed" })), false);
});

test("RE-RECORDING AN UNCHANGED SECURITY LABEL LEAVES THE SAVED RESULT CURRENT", async () => {
  const f = await readerWithATrade();
  const label = { securityId: f.security, name: "My name for it", assetClass: "etf" };
  await f.scope.store.securityLabels.record(label);
  assert.equal(await currentAfter(f, (s) => s.store.securityLabels.record(label)), true);
  /* A null class keeps the stored one, so it changes nothing either. */
  assert.equal(await currentAfter(f, (s) => s.store.securityLabels.record({ ...label, assetClass: null })), true);
});

test("RE-VALUING A HOLDING AT THE SAME FIGURE LEAVES THE SAVED RESULT CURRENT", async () => {
  const f = await readerWithATrade();
  await f.scope.store.holdings.replaceAll([{
    accountId: f.accountId, name: "Own-writes fund", value: 1_000, shares: 10,
  }]);
  const [holding] = await f.scope.store.holdings.list();
  assert.ok(holding);
  const valuation = { marketValue: 1_100, marketValueAsOf: "2024-03-01", marketValueSource: "test" };
  await f.scope.store.holdings.value(holding.id, valuation);
  assert.equal(await currentAfter(f, (s) => s.store.holdings.value(holding.id, valuation)), true);
  assert.equal(await currentAfter(f, (s) =>
    s.store.holdings.value(holding.id, { ...valuation, marketValue: 1_200 })), false);
});

test("VALUING ONE HOLDING CHANGES NO OTHER, THE READER'S OWN OR ANYBODY ELSE'S", async () => {
  /* The "only when something differs" terms are joined with `or`, inside an `and`
     with the owner and the id. Unbracketed, every term after the first stood
     alone: one valuation landed on every holding of every reader. The test above
     has a single holding and could not see it. */
  const [mine, theirs] = [await readerWithATrade(), await readerWithATrade()];
  await mine.scope.store.holdings.replaceAll([
    { accountId: mine.accountId, name: "Valued", value: 1_000, shares: 10 },
    { accountId: mine.accountId, name: "Untouched", value: 2_000, shares: 20 },
  ]);
  await theirs.scope.store.holdings.replaceAll([
    { accountId: theirs.accountId, name: "Somebody else's", value: 3_000, shares: 30 },
  ]);
  const read = async (f: Fixture) => (await f.scope.store.holdings.list())
    .map((h) => [h.name, h.marketValue ?? null] as const).sort();
  const valued = (await mine.scope.store.holdings.list()).find((h) => h.name === "Valued")!;

  await mine.scope.store.holdings.value(valued.id, {
    marketValue: 1_100, marketValueAsOf: "2024-03-01", marketValueSource: "test",
  });

  assert.deepEqual(await read(mine), [["Untouched", null], ["Valued", 1_100]]);
  assert.deepEqual(await read(theirs), [["Somebody else's", null]]);
});
