import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { OperationRefused, sessionContext } from "@/services/operation";
import {
  createAccount, deleteAccount, getAccountsOverview, updateAccount,
} from "@/services/accounts";

/* ---------------------------------------------------------------------------
   MANUAL ACCOUNTS THROUGH THEIR SERVICE: each write is one audit row naming
   SESSION, and the delete preview is the real delete, undone.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `acc-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

test("CREATING, EDITING AND DELETING AN ACCOUNT WRITE ONE SESSION AUDIT ROW EACH", async () => {
  const { scope, ctx } = await fresh();
  const { id } = await createAccount(ctx, { name: "Wallet", kind: "cash", currency: "EUR" });
  await updateAccount(ctx, { id, patch: { name: "Purse" } });
  await deleteAccount(ctx, { id, expectTransactions: 0 });

  const rows = (await scope.store.audit.list(10)).reverse();
  assert.deepEqual(rows.map((r) => [r.actor, r.operation, r.target]), [
    ["SESSION", "createAccount", `account:${id}`],
    ["SESSION", "updateAccount", `account:${id}`],
    ["SESSION", "deleteAccount", `account:${id}`],
  ]);
  assert.equal((await scope.store.accounts.list()).length, 0);
});

test("THE DELETE PREVIEW IS A DRY RUN OF THE REAL DELETE: IT NAMES THE IMPACT AND CHANGES NOTHING", async () => {
  const { scope, ctx } = await fresh();
  const { id } = await createAccount(ctx, { name: "Wallet", kind: "cash", currency: "EUR" });
  await scope.store.transactions.create({
    accountId: id, date: "2026-01-02", amount: -5, description: "coffee", externalId: "t1",
  });

  const preview = await deleteAccount(ctx, { id }, { dryRun: true });
  assert.equal(preview.impact.name, "Wallet");
  assert.equal(preview.impact.transactions, 1);
  assert.equal(preview.impact.origin, "manual");

  assert.ok(await scope.store.accounts.find(id), "the account survived its own preview");
  assert.equal((await scope.store.reports.accountCounts(id)).transactions, 1);
  const audited = (await scope.store.audit.list(10)).map((r) => r.operation);
  assert.deepEqual(audited, ["createAccount"], "a preview leaves no audit row");

  // The commit refuses a count that has moved since the preview.
  await assert.rejects(deleteAccount(ctx, { id, expectTransactions: 0 }), /now has 1 transactions/);
  assert.ok(await scope.store.accounts.find(id));
});

test("THE FRAME'S NARROW READ: ONE ROW PER ACCOUNT, WITH ITS NEWEST DAY AND NOTHING ELSE (#113 review)", async () => {
  /* `getFrame` runs on every route and needs a Source's latest day, not the five aggregates
     `accountOverview` computes per account. This is the read it was given instead, and it is
     scoped: another reader's accounts are not in it. */
  const { scope, ctx } = await fresh();
  const other = await fresh();
  const dated = await scope.store.accounts.create({
    name: "Dated", sourceKey: "src-a", institution: "ing", kind: "checking", currency: "EUR",
  });
  const empty = await createAccount(ctx, { name: "Empty", kind: "cash", currency: "EUR" });
  for (const [i, date] of ["2026-03-01", "2026-05-09", "2026-04-02"].entries()) {
    await scope.store.transactions.create({
      accountId: dated.id, date, amount: -5, description: "coffee", externalId: `na-${i}`,
    });
  }
  await other.scope.store.accounts.create({ name: "Theirs", kind: "cash", currency: "EUR" });

  const rows = await scope.store.reports.accountActivity();
  assert.equal(rows.length, 2, "this reader's two accounts, not the other's");
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.deepEqual(
    { ...byId.get(dated.id) },
    { id: dated.id, name: "Dated", institution: "ing", sourceKey: "src-a", lastActivity: "2026-05-09" },
  );
  assert.equal(byId.get(empty.id)?.lastActivity, null, "an account with no rows has no day, not an invented one");
});

test("A REFUSED WRITE LEAVES NO AUDIT ROW", async () => {
  const { scope, ctx } = await fresh();
  await assert.rejects(createAccount(ctx, { name: "  ", kind: "cash", currency: "EUR" }), OperationRefused);
  await assert.rejects(createAccount(ctx, { name: "X", kind: "nonsense", currency: "EUR" }), /Unknown account kind/);
  await assert.rejects(deleteAccount(ctx, { id: randomUUID() }), /No such account/);
  assert.equal((await scope.store.audit.list(10)).length, 0);
});

test("AN EDIT THAT CHANGES NOTHING IS NOT A WRITE, SO IT IS NOT AUDITED", async () => {
  const { scope, ctx } = await fresh();
  const { id } = await createAccount(ctx, { name: "Wallet", kind: "cash", currency: "EUR" });
  const out = await updateAccount(ctx, { id, patch: {} });
  assert.equal(out.changed, false);
  assert.equal((await scope.store.audit.list(10)).length, 1);
});

test("THE OVERVIEW READ RETURNS THE ROWS, THE CURRENCIES AND THE REPORTING CURRENCY", async () => {
  const { ctx } = await fresh();
  await createAccount(ctx, { name: "Wallet", kind: "cash", currency: "EUR" });
  const page = await getAccountsOverview(ctx, undefined);
  assert.deepEqual(page.accounts.map((a) => a.name), ["Wallet"]);
  assert.equal(typeof page.baseCurrency, "string");
});
