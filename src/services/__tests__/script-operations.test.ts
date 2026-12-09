import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { OperationRefused, systemContext } from "@/services/operation";
import { addRuleByCategoryName, seedStarterRules } from "@/services/rules";
import { applyTransferNetting, reviewTransfers } from "@/services/transactions";
import { getFinanceData } from "@/db/queries";
import { seedFromDashboardFile } from "@/services/imports";
import { ingestFetched, listSourceAdapters, pullSourceNow } from "@/services/sources";

/* ---------------------------------------------------------------------------
   THE OPERATIONS THE COMMAND-LINE SCRIPTS GO THROUGH (khipu-private#258). The point is the
   audit trail: a script's write is a write like any other, named SYSTEM, and a
   refusal leaves no row. The behaviour under each is covered where it lives
   (rules, transfers, the importer); this pins what moving the scripts added.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `scripts-${scope.userId}@example.invalid` });
  return { scope, ctx: systemContext(scope) };
}

const actors = async (scope: ReturnType<typeof scopeFor>) =>
  (await scope.store.audit.list(10)).reverse().map((r) => [r.actor, r.operation]);

test("THE STARTER RULES ARE INSTALLED ONCE AND AUDITED AS SYSTEM", async () => {
  const { scope, ctx } = await fresh();
  const first = await seedStarterRules(ctx);
  assert.ok(first.added > 0);
  const second = await seedStarterRules(ctx);
  assert.equal(second.added, 0);
  assert.equal(second.alreadyPresent, first.added);
  // The second run changed nothing, and the log must not say it did.
  assert.deepEqual(await actors(scope), [["SYSTEM", "seedStarterRules"]]);
});

test("A RULE BY CATEGORY NAME FINDS OR CREATES THE CATEGORY, AND DOES NOT REFILE HISTORY", async () => {
  const { scope, ctx } = await fresh();
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `m-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-02", amount: -5, description: "COFFEE SHOP", externalId: "t1",
  });
  await addRuleByCategoryName(ctx, { pattern: "coffee", category: "Coffee", bucket: "variable" });
  assert.equal((await scope.store.rules.list()).length, 1);
  assert.equal((await scope.store.transactions.list())[0].categoryId, null, "history waits for reapplyRules");
  assert.deepEqual(await actors(scope), [["SYSTEM", "addRuleByCategoryName"]]);
});

test("A MALFORMED SEED FILE IS A REFUSAL THAT LEAVES NO ROW", async () => {
  const { scope, ctx } = await fresh();
  await assert.rejects(seedFromDashboardFile(ctx, { raw: { meta: 3 }, fileName: "x.json" }), OperationRefused);
  assert.deepEqual(await actors(scope), []);
});

test("A SEED FILE IS CARRIED OVER, TWICE, WITHOUT DUPLICATING", async () => {
  const { scope, ctx } = await fresh();
  const raw = {
    meta: { currency: "EUR" },
    accounts: [{ id: "a1", name: "Main", institution: "Test Bank", kind: "checking", currency: "EUR", balance: 10, asOf: "2026-01" }],
  };
  const out = await seedFromDashboardFile(ctx, { raw, fileName: "x.json" });
  assert.equal(out.counts.accounts, 1);
  await seedFromDashboardFile(ctx, { raw, fileName: "x.json" });
  assert.equal((await scope.store.accounts.list()).length, 1);
  assert.deepEqual((await actors(scope)).map((a) => a[0]), ["SYSTEM", "SYSTEM"]);
});

test("A SEEDED ONE-OFF READS BACK UNDER ITS OWN MONTH", async () => {
  const { scope, ctx } = await fresh();
  const month = (id: string) => ({
    id, label: id, netIncome: 100, lines: [{ category: "Housing", bucket: "fixed", amount: 10 }],
  });
  const raw = {
    meta: { currency: "EUR" },
    periods: [month("2026-02"), month("2026-03")],
    oneOffs: [{ label: "New boiler", amount: 4200, periodId: "2026-03" }],
  };
  await seedFromDashboardFile(ctx, { raw, fileName: "x.json" });
  // The month key, which is what the Cashflow view compares, not the row's UUID.
  assert.deepEqual((await getFinanceData(scope)).oneOffs.map((o) => o.periodId), ["2026-03"]);
});

test("A ONE-OFF NAMING A MONTH WITH NO PERIOD IS REFUSED, NOT SHOWN UNDER EVERY MONTH", async () => {
  const { scope, ctx } = await fresh();
  const raw = { meta: { currency: "EUR" }, oneOffs: [{ label: "New boiler", amount: 4200, periodId: "2026-03" }] };
  await assert.rejects(seedFromDashboardFile(ctx, { raw, fileName: "x.json" }), OperationRefused);
  assert.deepEqual((await getFinanceData(scope)).oneOffs, []);
});

test("TRANSFER NETTING READS WITHOUT A ROW AND APPLIES WITH ONE", async () => {
  const { scope, ctx } = await fresh();
  const review = await reviewTransfers(ctx);
  assert.deepEqual(review.orphans, []);
  assert.equal((await scope.store.audit.list(10)).length, 0, "a read leaves nothing");
  const done = await applyTransferNetting(ctx);
  assert.equal(done.changed, 0);
  // Nothing changed, so no audit row: an empty pass is a write that did not happen.
  assert.equal((await scope.store.audit.list(10)).length, 0);
});

test("A NETTING PASS THAT ONLY ADDS A RULE'S FLAG IS STILL AUDITED", async () => {
  const { scope, ctx } = await fresh();
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-02-01", amount: 100, description: "PAYOUT", externalId: "payout",
  });
  // Saved below the Service, so the flag is still owed when netting runs.
  await scope.store.rules.create({ pattern: "payout", categoryId: null, priority: 10, marksInternal: true });

  await applyTransferNetting(ctx);
  assert.deepEqual(await actors(scope), [["SYSTEM", "applyTransferNetting"]]);
});

test("A PULL OF A SOURCE THAT IS NOT CONNECTED IS A REFUSAL, AND LISTING ADAPTERS NEEDS NO CONNECTION", async () => {
  const { scope, ctx } = await fresh();
  const adapters = await listSourceAdapters(ctx);
  assert.ok(adapters.length > 0);
  const api = adapters.find((a) => a.kind === "api")!;
  await assert.rejects(pullSourceNow(ctx, { sourceId: api.id }), OperationRefused);
  await assert.rejects(pullSourceNow(ctx, { sourceId: "no-such-source" }), OperationRefused);
  assert.equal((await scope.store.audit.list(10)).length, 0);
});

test("FILING A FETCHED RESULT IS ONE AUDITED WRITE", async () => {
  const { scope, ctx } = await fresh();
  const api = (await listSourceAdapters(ctx)).find((a) => a.kind === "api")!;
  const sum = await ingestFetched(ctx, {
    sourceId: api.id, result: { accounts: [], transactions: [], holdings: [], warnings: [] },
  });
  assert.equal(sum.inserted, 0);
  assert.deepEqual(await actors(scope), [["SYSTEM", "ingestFetched"]]);
});
