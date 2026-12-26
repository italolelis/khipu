import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import { rebuildInternalFlags } from "@/services/transactions";
import {
  createRule, deleteRule, getRuleDrift, listRules, reapplyRules, updateRule, validateRulePattern,
} from "@/services/rules";

/* ---------------------------------------------------------------------------
   RULES THROUGH THEIR SERVICE: each write is one audit row; a dry run says what
   would move and moves nothing; another user's ids are not found.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `rules-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-02", amount: -5, description: "COFFEE SHOP", externalId: "t1",
  });
  return { scope, ctx: sessionContext(scope), account };
}

async function category(scope: ReturnType<typeof scopeFor>, name: string) {
  return scope.store.categories.create({ name, slug: name.toLowerCase(), bucket: "variable" });
}

test("A RULE'S WRITES REFILE HISTORY AND EACH LEAVES ONE AUDIT ROW", async () => {
  const { scope, ctx } = await fresh();
  const cat = await category(scope, "Coffee");
  const made = await createRule(ctx, { pattern: "coffee", categoryId: cat.id, priority: 10, marksInternal: false });
  assert.equal(made.recategorised, 1);
  const [tx] = await scope.store.transactions.list();
  assert.equal(tx.categoryId, cat.id);

  const moved = await updateRule(ctx, { id: made.rule.id, patch: { priority: 5 } });
  assert.equal(moved.rule.priority, 5);
  assert.equal(moved.rule.pattern, "coffee", "a member left out is unchanged");

  const gone = await deleteRule(ctx, { id: made.rule.id });
  assert.equal(gone.impact.transactions, 1);
  assert.equal(gone.recategorised, 1);

  const rows = (await scope.store.audit.list(10)).reverse();
  assert.deepEqual(rows.map((r) => [r.actor, r.operation, r.target]), [
    ["SESSION", "createRule", `rule:${made.rule.id}`],
    ["SESSION", "updateRule", `rule:${made.rule.id}`],
    ["SESSION", "deleteRule", `rule:${made.rule.id}`],
  ]);
});

test("THE DELETE PREVIEW IS THE REAL DELETE, UNDONE", async () => {
  const { scope, ctx } = await fresh();
  const cat = await category(scope, "Coffee");
  const made = await createRule(ctx, { pattern: "coffee", categoryId: cat.id, priority: 10, marksInternal: false });
  const preview = await deleteRule(ctx, { id: made.rule.id }, { dryRun: true });
  assert.equal(preview.impact.category, "Coffee");
  assert.equal(preview.impact.transactions, 1);
  assert.ok(await scope.store.rules.find(made.rule.id), "the rule survived its own preview");
  assert.equal((await scope.store.transactions.list())[0].categoryId, cat.id);
  assert.deepEqual((await scope.store.audit.list(10)).map((r) => r.operation), ["createRule"]);
});

test("RE-APPLYING TO HISTORY: A DRY RUN COUNTS AND CHANGES NOTHING", async () => {
  const { scope, ctx } = await fresh();
  const cat = await category(scope, "Coffee");
  // Written below the Service, so history is out of step with the ruleset.
  await scope.store.rules.create({ pattern: "coffee", categoryId: cat.id, priority: 10 });
  assert.equal((await getRuleDrift(ctx, undefined)).drift, 1);

  const dry = await reapplyRules(ctx, undefined, { dryRun: true });
  assert.equal(dry.recategorised, 1);
  assert.equal((await scope.store.transactions.list())[0].categoryId, null);
  assert.equal((await getRuleDrift(ctx, undefined)).drift, 1);

  assert.equal((await reapplyRules(ctx, undefined)).recategorised, 1);
  assert.equal((await getRuleDrift(ctx, undefined)).drift, 0);
  assert.deepEqual((await scope.store.audit.list(10)).map((r) => r.operation), ["reapplyRules"]);
});

test("REFUSALS: A BAD PATTERN, A BAD MATCH FIELD; NEITHER LEAVES A ROW", async () => {
  const { scope, ctx } = await fresh();
  await assert.rejects(createRule(ctx, { pattern: "/(/", categoryId: null, priority: 1, marksInternal: true }), OperationRefused);
  await assert.rejects(
    createRule(ctx, { pattern: "x", categoryId: null, priority: 1, marksInternal: true, matchField: "nonsense" }),
    OperationRefused,
  );
  assert.equal((await scope.store.rules.list()).length, 0);
  assert.equal((await scope.store.audit.list(10)).length, 0);
  assert.equal((await validateRulePattern(ctx, { pattern: "/(/" })).ok, false);
  assert.equal((await validateRulePattern(ctx, { pattern: "ok" })).ok, true);
});

test("ANOTHER USER'S RULE, CATEGORY AND ACCOUNT ARE NOT FOUND", async () => {
  const a = await fresh();
  const b = await fresh();
  const theirs = await category(b.scope, "Theirs");
  const rule = await b.scope.store.rules.create({ pattern: "x", categoryId: theirs.id, priority: 1 });

  await assert.rejects(updateRule(a.ctx, { id: rule.id, patch: { priority: 2 } }), OperationNotFound);
  await assert.rejects(deleteRule(a.ctx, { id: rule.id }), OperationNotFound);
  await assert.rejects(
    createRule(a.ctx, { pattern: "x", categoryId: theirs.id, priority: 1, marksInternal: false }), OperationNotFound,
  );
  await assert.rejects(
    createRule(a.ctx, { pattern: "x", categoryId: null, priority: 1, marksInternal: true, accountId: b.account.id }),
    OperationNotFound,
  );
  assert.deepEqual(await listRules(a.ctx, undefined), []);
  assert.equal((await listRules(b.ctx, undefined)).length, 1);
});

/* A SETTLED TRANSFER SURVIVES EVERY SWEEP THE SERVICE RUNS. There used to be two
   sweeps; this Service ran the one without the `transferPeerAccountId` guard, so
   re-applying un-settled a netted transfer and moved it out of its Bucket. */
test("A SETTLED TRANSFER ROW SURVIVES reapplyRules AND createRule", async () => {
  const { scope, ctx, account } = await fresh();
  const invest = await category(scope, "Investing");
  /* THE PAIR IS REAL, with its partner row, because netting is rebuilt from the
     rows on every run (ADR-0029): a peer with no partner behind it is not a
     settled transfer any more, it is a leftover, and the rebuild drops it. */
  const peer = await scope.store.accounts.create({
    name: "Broker cash", sourceKey: `manual-peer-${scope.userId}`, institution: "traderepublic", kind: "brokerage", currency: "EUR",
  });
  await scope.store.transactions.create({
    accountId: peer.id, date: "2026-01-03", amount: 1500, description: "Deposit", externalId: "settled-in",
  });
  await scope.store.rules.create({ pattern: "/^trade\\b/i", matchField: "description", marksInternal: true, priority: 1 });
  await scope.store.rules.create({ pattern: "trade republic", categoryId: invest.id, priority: 10 });
  const row = await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-03", amount: -1500, description: "Trade Republic a67c",
    externalId: "settled", isInternal: false, categoryId: invest.id, transferPeerAccountId: peer.id,
  });
  const still = async () => (await scope.store.transactions.find(row.id))!;

  await reapplyRules(ctx, undefined);
  assert.deepEqual([(await still()).isInternal, (await still()).categoryId], [false, invest.id]);

  const other = await category(scope, "Coffee");
  await createRule(ctx, { pattern: "coffee", categoryId: other.id, priority: 20, marksInternal: false });
  assert.deepEqual([(await still()).isInternal, (await still()).categoryId], [false, invest.id]);
});

/* ---------------------------------------------------------------------------
   PRECEDENCE (ADR-0031, khipu-private#416): a Category set by hand, then reader Rules, then
   model Rules, then priority within each. Priority never lets a model Rule past
   a reader's.
--------------------------------------------------------------------------- */

test("A READER RULE BEATS A MODEL RULE ON THE SAME TRANSACTION, WHATEVER THE PRIORITY", async () => {
  const { scope, ctx } = await fresh();
  const mine = await category(scope, "Mine");
  const theirs = await category(scope, "Theirs");
  await createRule(ctx, {
    pattern: "coffee", categoryId: theirs.id, priority: 1, marksInternal: false, author: "model", confirmed: false,
  });
  const reader = await createRule(ctx, { pattern: "coffee", categoryId: mine.id, priority: 90, marksInternal: false });
  assert.equal(reader.rule.author, "reader");
  assert.equal(reader.rule.confirmed, true);
  const [tx] = await scope.store.transactions.list();
  assert.equal(tx.categoryId, mine.id);
});

test("PRIORITY STILL ORDERS RULES OF THE SAME AUTHOR", async () => {
  const { scope, ctx } = await fresh();
  const a = await category(scope, "A");
  const b = await category(scope, "B");
  await createRule(ctx, { pattern: "coffee", categoryId: a.id, priority: 50, marksInternal: false, author: "model", confirmed: false });
  await createRule(ctx, { pattern: "coffee", categoryId: b.id, priority: 10, marksInternal: false, author: "model", confirmed: false });
  const [tx] = await scope.store.transactions.list();
  assert.equal(tx.categoryId, b.id);
});

test("A CATEGORY SET BY HAND BEATS A READER RULE AND A MODEL RULE", async () => {
  const { scope, ctx, account } = await fresh();
  const hand = await category(scope, "Hand");
  const other = await category(scope, "Other");
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-01-03", amount: -7, description: "COFFEE BAR", externalId: "t2",
    categoryId: hand.id, manualCategory: true,
  });
  await createRule(ctx, { pattern: "coffee", categoryId: other.id, priority: 1, marksInternal: false });
  await createRule(ctx, { pattern: "coffee", categoryId: other.id, priority: 1, marksInternal: false, author: "model", confirmed: false });
  const tx = (await scope.store.transactions.list()).find((t) => t.externalId === "t2")!;
  assert.equal(tx.categoryId, hand.id);
});

test("UPDATING A RULE KEEPS ITS AUTHOR", async () => {
  const { scope, ctx } = await fresh();
  const cat = await category(scope, "C");
  const made = await createRule(ctx, { pattern: "coffee", categoryId: cat.id, priority: 10, marksInternal: false, author: "model", confirmed: false });
  const moved = await updateRule(ctx, { id: made.rule.id, patch: { priority: 5 } });
  assert.equal(moved.rule.author, "model");
  assert.equal(moved.rule.confirmed, false);
});

/* ---------------------------------------------------------------------------
   A MARKING RULE REACHES HISTORY IN BOTH DIRECTIONS (#40). Only the importer set
   a Rule's flag, so a new one reported rows "re-filed" that still counted as
   income until their account was imported again.
--------------------------------------------------------------------------- */

const marking = { pattern: "payout", categoryId: null, priority: 10, marksInternal: true };

async function receipts() {
  const world = await fresh();
  for (const n of [1, 2, 3]) {
    await world.scope.store.transactions.create({
      accountId: world.account.id, date: `2026-02-0${n}`, amount: 100 * n, description: `PAYOUT ${n}`,
      externalId: `p${n}`,
    });
  }
  const flags = async () => (await world.scope.store.transactions.list())
    .filter((t) => t.description.startsWith("PAYOUT"))
    .map((t) => [t.isInternal, t.internalReason]);
  return { ...world, flags };
}

const unflagged = Array(3).fill([false, null]);
const ruleFlagged = Array(3).fill([true, "rule"]);

test("A NEW MARKING RULE FLAGS THE HISTORY IT MATCHES, AND ITS DRY RUN ONLY COUNTS", async () => {
  const { ctx, account, flags } = await receipts();
  const scoped = { ...marking, accountId: account.id };

  assert.equal((await createRule(ctx, scoped, { dryRun: true })).recategorised, 3);
  assert.deepEqual(await flags(), unflagged);

  assert.equal((await createRule(ctx, scoped)).recategorised, 3);
  assert.deepEqual(await flags(), ruleFlagged);
});

test("A MANUAL FLAG AND A HAND-SET CATEGORY ARE UNTOUCHED BY A MARKING RULE", async () => {
  const { scope, ctx, flags } = await receipts();
  const income = await category(scope, "Salary");
  const [manual, hand] = (await scope.store.transactions.list()).filter((t) => t.amount > 0);
  await scope.store.transactions.reclassify(manual.id, { isInternal: true, internalReason: "manual" });
  await scope.store.transactions.reclassify(hand.id, { categoryId: income.id, manualCategory: true });

  assert.equal((await createRule(ctx, marking)).recategorised, 1);
  assert.deepEqual(await flags(), [[true, "manual"], [false, null], [true, "rule"]]);
  assert.equal((await scope.store.transactions.find(hand.id))!.categoryId, income.id);
});

test("EDITING OR DELETING A MARKING RULE UNFLAGS WHAT IT NO LONGER WINS ON, AND COUNTS IT", async () => {
  const { ctx, flags } = await receipts();
  const { rule } = await createRule(ctx, marking);

  assert.equal((await updateRule(ctx, { id: rule.id, patch: { pattern: "payout 1" } })).recategorised, 2);
  assert.deepEqual((await flags()).map(([internal]) => internal), [false, false, true]);

  assert.equal((await deleteRule(ctx, { id: rule.id })).recategorised, 1);
  assert.deepEqual(await flags(), unflagged);
});

test("HISTORY A MARKING RULE NEVER FLAGGED IS DRIFT, AND RE-APPLYING SETTLES IT", async () => {
  const { scope, ctx, flags } = await receipts();
  await scope.store.rules.create(marking);

  assert.equal((await getRuleDrift(ctx, undefined)).drift, 3);
  assert.equal((await reapplyRules(ctx, undefined)).recategorised, 3);
  assert.deepEqual(await flags(), ruleFlagged);
  assert.equal((await getRuleDrift(ctx, undefined)).drift, 0);
});

/* The row was already internal, so nothing the reader sees moves; but left as
   `own_name` the flag would go with the next change of name, Rule or not. */
test("A MARKING RULE TAKES OVER AN OWN-NAME GUESS WITHOUT COUNTING IT", async () => {
  const { scope, ctx, account } = await fresh();
  const row = await scope.store.transactions.create({
    accountId: account.id, date: "2026-02-01", amount: 100, description: "PAYOUT", externalId: "own",
    isInternal: true, internalReason: "own_name",
  });

  assert.equal((await createRule(ctx, marking)).recategorised, 0);
  assert.equal((await scope.store.transactions.find(row.id))!.internalReason, "rule");
});

test("THE NEW FLAG CORROBORATES A PAIR IN THE SAME SAVE", async () => {
  const { scope, ctx, account, flags } = await receipts();
  const other = await scope.store.accounts.create({
    name: "Other", sourceKey: `manual-other-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  const out = await scope.store.transactions.create({
    accountId: other.id, date: "2026-02-01", amount: -100, description: "Standing order", externalId: "out",
  });

  await createRule(ctx, { ...marking, accountId: account.id });
  assert.deepEqual(await flags(), ruleFlagged);
  const paired = (await scope.store.transactions.find(out.id))!;
  assert.deepEqual([paired.isInternal, paired.internalReason, paired.transferPeerAccountId], [true, "netting", account.id]);

  // A paired row is not asked about marking rules again; that must not read as "no longer wins".
  assert.equal((await reapplyRules(ctx, undefined)).recategorised, 0);
  assert.deepEqual(await flags(), ruleFlagged);
});

test("A MARKING RULE LEAVES A ROW ALONE WHERE A CATEGORISING RULE WINS, OR ON ANOTHER ACCOUNT", async () => {
  const { scope, ctx, account, flags } = await receipts();
  const other = await scope.store.accounts.create({
    name: "Other", sourceKey: `manual-other-${scope.userId}`, institution: null, kind: "checking", currency: "EUR",
  });
  const elsewhere = await scope.store.transactions.create({
    accountId: other.id, date: "2026-03-01", amount: 7, description: "Unrelated payout", externalId: "elsewhere",
  });

  await createRule(ctx, { ...marking, accountId: account.id });
  assert.equal((await scope.store.transactions.find(elsewhere.id))!.isInternal, false);

  const cat = await category(scope, "Salary");
  const won = await createRule(ctx, {
    pattern: "payout", accountId: account.id, categoryId: cat.id, priority: 1, marksInternal: false,
  });
  assert.equal(won.recategorised, 3);
  assert.deepEqual(await flags(), unflagged);
});

/* A -100 on one account and B +100 on another: nothing but a Rule's flag says they are one movement. */
async function pair(kind = "checking") {
  const world = await fresh();
  const { scope } = world;
  const other = await scope.store.accounts.create({
    name: "Other", sourceKey: `manual-other-${scope.userId}`, institution: null, kind, currency: "EUR",
  });
  const row = (accountId: string, amount: number, description: string) => scope.store.transactions.create({
    accountId, date: "2026-02-01", amount, description, externalId: description,
  });
  const legs = [await row(world.account.id, -100, "Standing order"), await row(other.id, 100, "Credit")];
  const flags = () => Promise.all(legs.map(async ({ id }) => {
    const t = (await scope.store.transactions.find(id))!;
    return [t.isInternal, t.internalReason];
  }));
  return { ...world, flags };
}

const standing = { ...marking, pattern: "standing" };
const netted = [[true, "rule"], [true, "netting"]];

test("EVERY SWEEP NETS WHAT IT FLAGS: A NEW RULE AND THE UPGRADE TOO", async () => {
  /* This sweep was `acceptRuleProposals` until #178 removed it; a Rule written through
     `createRule` runs the same sweep and is the path every writer has now. */
  const accepted = await pair();
  await accepted.scope.store.rules.create(standing);
  const coffee = await accepted.scope.store.categories.create({ name: "Coffee", slug: "coffee", bucket: "variable" });
  await createRule(accepted.ctx, { pattern: "coffee", categoryId: coffee.id, priority: 50, marksInternal: false });
  assert.deepEqual(await accepted.flags(), netted);

  const upgraded = await pair();
  await upgraded.scope.store.rules.create(standing);
  await rebuildInternalFlags(upgraded.ctx, undefined);
  assert.deepEqual(await upgraded.flags(), netted);
  assert.deepEqual(
    await rebuildInternalFlags(upgraded.ctx, undefined),
    { attributed: 0, cleared: 0, renetted: 0, recategorised: 0 },
  );
});

test("DELETING THE RULE A PAIR STANDS ON COUNTS BOTH LEGS", async () => {
  const { ctx, flags } = await pair();
  const { rule } = await createRule(ctx, standing);

  assert.equal((await deleteRule(ctx, { id: rule.id }, { dryRun: true })).recategorised, 2);
  assert.deepEqual(await flags(), netted);

  assert.equal((await deleteRule(ctx, { id: rule.id })).recategorised, 2);
  assert.deepEqual(await flags(), [[false, null], [false, null]]);
});

test("AN EDIT THAT MOVES THE RULE TO THE OTHER LEG OF A PAIR FLAGS THAT LEG", async () => {
  const { ctx, flags } = await pair();
  const { rule } = await createRule(ctx, standing);

  const edited = await updateRule(ctx, { id: rule.id, patch: { pattern: "credit" } });
  assert.equal(edited.recategorised, 0, "both legs were internal and still are");
  assert.deepEqual(await flags(), [[true, "netting"], [true, "rule"]]);
  assert.equal((await getRuleDrift(ctx, undefined)).drift, 0);
});

test("AN OUTFLOW INTO A BROKER STAYS COUNTABLE AND IS NOT COUNTED AS MOVED", async () => {
  const { ctx, flags } = await pair("brokerage");
  const made = await createRule(ctx, { ...marking, pattern: "/standing|credit/" });
  assert.equal(made.recategorised, 1);
  assert.deepEqual((await flags()).map(([internal]) => internal), [false, true]);
});

test("RE-APPLYING IS AUDITED EVEN WHEN ONLY THE AUTHOR OF A FLAG CHANGES", async () => {
  const { scope, ctx, account } = await fresh();
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-02-01", amount: 100, description: "PAYOUT", externalId: "own",
    isInternal: true, internalReason: "own_name",
  });
  await scope.store.rules.create(marking);

  assert.equal((await reapplyRules(ctx, undefined)).recategorised, 0);
  assert.deepEqual((await scope.store.audit.list(10)).map((r) => r.operation), ["reapplyRules"]);
});
