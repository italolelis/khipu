import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { scopeFor, transact, type Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   TWO HELD TRANSACTIONS NEVER DEADLOCK ON A READER'S INPUT COUNTERS. #129.

   ADR-0043: a write advances the reader's counters in its own transaction. On
   Postgres an advanced counter is a row lock held until COMMIT, so a held unit
   of work that advanced one counter per write call took them in the order its
   writes ran. An import writes transactions and then holdings; a price sync
   values holdings and then may write transactions. Two such units for one
   reader each held the counter the other wanted next, and Postgres aborted one
   (40P01) — a failed import or sync with nothing wrong in its data.

   The fix this pins: inside a transaction a write only RECORDS the counters it
   touched, and they are advanced once, in one global order, as the last
   statement before COMMIT. Two units then contend on counters only at commit,
   in the same order, and one simply waits for the other.

   Store-parity shape. On SQLite a port transaction is exclusive
   (`docs/agents/postgres.md`), so the second unit waits for the first and the
   interleaving cannot arise; the test passes there trivially, which is why the
   "other side has written" wait below is bounded rather than a hard barrier —
   a barrier would hang the serialised adapter.
--------------------------------------------------------------------------- */

/** Resolves when `flag.set` is called, or after `ms` — whichever comes first. */
function signal(): { set: () => void; wait: (ms: number) => Promise<void> } {
  let release!: () => void;
  const fired = new Promise<void>((resolve) => { release = resolve; });
  return {
    set: () => release(),
    wait: (ms) => Promise.race([fired, new Promise<void>((resolve) => setTimeout(resolve, ms))]),
  };
}

async function readerWithAnAccount(): Promise<{ scope: Scope; accountId: string }> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `counter-order-${randomUUID()}@example.invalid` });
  const { id: accountId } = await scope.store.accounts.create({
    sourceKey: `order-${randomUUID()}`, name: "Broker", kind: "brokerage", currency: "EUR",
  });
  return { scope, accountId };
}

test("AN IMPORT AND A SYNC TAKING COUNTERS IN OPPOSITE ORDERS BOTH COMMIT", async () => {
  const { scope, accountId } = await readerWithAnAccount();
  const before = await scope.store.precomputed.counters(["transactions", "holdings"]);
  const importWrote = signal();
  const syncWrote = signal();
  const trade = (tag: string) => ({
    accountId, date: "2024-02-01", amount: -100, currency: "EUR",
    description: `Trade ${tag}`, externalId: `order-${tag}-${randomUUID()}`,
  });
  const holding = (name: string) => ({
    accountId, name, isin: null, shares: 1, value: 100,
  });

  // The importer's order: transactions, then holdings.
  const importing = transact(scope, async (tx) => {
    await tx.store.transactions.create(trade("import"));
    importWrote.set();
    await syncWrote.wait(500);
    await tx.store.holdings.replace([accountId], [holding("Imported fund")]);
  });
  // The sync's order: holdings, then transactions.
  const syncing = transact(scope, async (tx) => {
    await importWrote.wait(500);
    await tx.store.holdings.replace([], [holding("Synced fund")]);
    syncWrote.set();
    await tx.store.transactions.create(trade("sync"));
  });

  const settled = await Promise.allSettled([importing, syncing]);
  for (const outcome of settled) {
    assert.equal(outcome.status, "fulfilled",
      outcome.status === "rejected" ? `a unit failed: ${String(outcome.reason)}` : "");
  }
  const after = await scope.store.precomputed.counters(["transactions", "holdings"]);
  assert.equal(after.transactions, before.transactions + 2, "each committed unit advances transactions once");
  assert.equal(after.holdings, before.holdings + 2, "each committed unit advances holdings once");
});

test("A ROLLED-BACK UNIT ADVANCES NO COUNTER", async () => {
  const { scope, accountId } = await readerWithAnAccount();
  const before = await scope.store.precomputed.counters(["transactions", "holdings"]);
  await assert.rejects(transact(scope, async (tx) => {
    await tx.store.transactions.create({
      accountId, date: "2024-02-01", amount: -1, currency: "EUR",
      description: "Rolled back", externalId: `rollback-${randomUUID()}`,
    });
    throw new Error("unwind");
  }), /unwind/);
  assert.deepEqual(await scope.store.precomputed.counters(["transactions", "holdings"]), before);
});

test("A SAVEPOINT THAT ROLLS BACK ADVANCES NOTHING; THE ENCLOSING UNIT STILL DOES", async () => {
  const { scope, accountId } = await readerWithAnAccount();
  const before = await scope.store.precomputed.counters(["transactions", "holdings"]);
  await transact(scope, async (tx) => {
    await assert.rejects(transact(tx, async (inner) => {
      await inner.store.holdings.replace([], [{
        accountId, name: "Undone", isin: null, shares: 1, value: 1,
      }]);
      throw new Error("inner");
    }), /inner/);
    await tx.store.transactions.create({
      accountId, date: "2024-02-01", amount: -1, currency: "EUR",
      description: "Kept", externalId: `kept-${randomUUID()}`,
    });
  });
  const after = await scope.store.precomputed.counters(["transactions", "holdings"]);
  assert.equal(after.transactions, before.transactions + 1);
  assert.equal(after.holdings, before.holdings, "the rolled-back savepoint's holdings write counted");
});

test("A WRITE INSIDE A HELD UNIT OPENS NO SAVEPOINT OF ITS OWN", async (t) => {
  /* It did, to pair the write with a counter it no longer advances there: two more
     round trips for every row, and a Postgres import half as slow again. Nothing
     about the stored rows showed it. SQLite sends nothing through `pg`, so this
     passes there trivially. */
  const { scope, accountId } = await readerWithAnAccount();
  const query = t.mock.method(pg.Client.prototype, "query");
  await transact(scope, async (tx) => {
    for (const n of [1, 2, 3]) {
      await tx.store.transactions.upsert({
        accountId, date: "2024-02-01", amount: -n, currency: "EUR",
        description: "Imported", externalId: `row-${n}`,
      });
    }
  });
  const sent = query.mock.calls.map((c) => {
    const first: unknown = c.arguments[0];
    return typeof first === "string" ? first : (first as { text?: string }).text ?? "";
  });
  assert.equal(sent.filter((q) => /savepoint/i.test(q)).length, 0);
});
