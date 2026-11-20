import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import type { NewAccount, NewTransaction } from "@/domain/store";

/* ---------------------------------------------------------------------------
   The read behind Goal Pace: which rows reach `planGoals` at all.

   THE ARITHMETIC IS `goals-pace.test.ts`; THIS FILE IS ABOUT WHAT THE QUERY LETS
   THROUGH. The failures are the quiet ones: an `is_internal = 0` filter that
   drops salary paid straight into savings, a window that includes the day it
   starts, a user's credits leaking into another's Goal, a currency with no rate
   added at par. Each is a plausible number on screen.

   THROUGH `Scope`, SO IT RUNS ON BOTH ADAPTERS under `npm run test:pg`.
--------------------------------------------------------------------------- */

let seq = 0;

async function fresh() {
  const id = `pac7${String(seq++).padStart(4, "0")}-1234-4234-8234-dddddddddddd`;
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email: `${id}@example.invalid` });
  const account = async (over: Partial<NewAccount> = {}) =>
    (await scope.store.accounts.create({
      sourceKey: `k-${seq++}`, name: `acct-${seq}`, kind: "savings", currency: "EUR", ...over,
    })).id;
  const move = (accountId: string, date: string, amount: number, over: Partial<NewTransaction> = {}) =>
    scope.store.transactions.create({
      accountId, date, amount, currency: "EUR", description: "x", externalId: `pac-${seq++}`, ...over,
    });
  return { scope, account, move };
}

const read = (s: Awaited<ReturnType<typeof fresh>>["scope"], ids: string[]) =>
  s.store.reports.fundingCredits(ids, "2026-02-24", "2026-08-24", "EUR");

test("every credit arrives, internal or not, and carries who paid", async () => {
  const { scope, account, move } = await fresh();
  const own = await account({ kind: "checking" });
  const sav = await account();

  await move(sav, "2026-06-01", 1_200, { counterparty: "ACME GmbH", description: "salary" });
  await move(sav, "2026-06-02", 300, {
    isInternal: true, transferPeerAccountId: own, description: "to savings",
  });

  const rows = await read(scope, [sav]);

  assert.equal(rows.length, 2, "salary paid straight to savings, or an internal transfer, was dropped");
  assert.deepEqual(rows.map((r) => [r.amount, r.baseAmount, r.counterparty, r.peerAccountId]), [
    [1_200, 1_200, "ACME GmbH", null],
    [300, 300, null, own],
  ]);
  assert.equal(typeof rows[0]!.amount, "number", "a number came back as something else");
});

test("only credits, only these accounts, only this window — (from, to]", async () => {
  const { scope, account, move } = await fresh();
  const sav = await account();
  const other = await account();

  await move(sav, "2026-02-24", 111);   // the day the window starts: outside
  await move(sav, "2026-02-25", 222);   // first day inside
  await move(sav, "2026-08-24", 333);   // today: inside
  await move(sav, "2026-08-25", 444);   // tomorrow: outside
  await move(sav, "2026-05-01", -500);  // money leaving is not arriving
  await move(other, "2026-05-01", 999); // not a Funding source

  const rows = await read(scope, [sav]);

  assert.deepEqual(rows.map((r) => r.amount), [222, 333]);
});

test("a credit in a currency with no rate comes back unconverted, never at par", async () => {
  const { scope, account, move } = await fresh();
  const sav = await account({ currency: "XYZ" });

  await move(sav, "2026-06-01", 5_000, { currency: "XYZ" });

  const [row] = await read(scope, [sav]);

  assert.equal(row!.amount, 5_000);
  assert.equal(row!.baseAmount, null);
});

test("another reader's credits never appear, even when their account id is asked for", async () => {
  const a = await fresh();
  const b = await fresh();
  const theirs = await b.account();
  await b.move(theirs, "2026-06-01", 777);

  assert.deepEqual(await read(a.scope, [theirs]), []);
});

test("an empty account set reads nothing rather than everything", async () => {
  const { scope, account, move } = await fresh();
  await move(await account(), "2026-06-01", 50);

  assert.deepEqual(await read(scope, []), []);
});

test("the first transaction of any kind per account, and none for an account with none", async () => {
  const { scope, account, move } = await fresh();
  const a = await account();
  const b = await account();
  const empty = await account();

  await move(a, "2026-03-10", -50);    // a debit began this history
  await move(a, "2026-02-20", 100);
  await move(a, "2026-06-01", 700);
  await move(b, "2026-07-04", 5);

  const rows = await scope.store.reports.firstTransactions([a, b, empty]);

  assert.deepEqual(
    [...rows].sort((x, y) => x.accountId.localeCompare(y.accountId)),
    [{ accountId: a, date: "2026-02-20" }, { accountId: b, date: "2026-07-04" }]
      .sort((x, y) => x.accountId.localeCompare(y.accountId)),
  );
  assert.deepEqual(await scope.store.reports.firstTransactions([]), []);
});
