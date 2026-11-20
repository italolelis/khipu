import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import {
  confirmSubscriptionProposals, confirmTerms, applyTerms, createSubscription, deleteSubscription,
  dismissSubscriptionProposals, draftCancellation, endSubscription, getSubscription,
  getSubscriptionCharges, getSubscriptionProposals, getSubscriptions, getUnattachedSubscriptionCharges,
  linkSubscriptionCharge, rematchSubscriptions, reviveSubscription, setSubscriptionKind,
  unlinkSubscriptionCharge, updateSubscription,
} from "@/services/subscriptions";

/* ---------------------------------------------------------------------------
   SUBSCRIPTIONS THROUGH THEIR SERVICE (khipu-private#253): every write is one audit row
   naming its Actor, a refusal leaves none, a dry run is the real write undone,
   and another user's ids are indistinguishable from ids that do not exist.

   The detected series is built from real rows through `scope.store`, never a
   stub of the detector, so "what the history proposes" is what the page shows.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `sub-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

/** `n` months before today, on the 5th, so a series ends recently enough to read as live. */
const monthsAgo = (n: number): string => {
  const d = new Date();
  d.setUTCDate(5);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d.toISOString().slice(0, 10);
};

/** Six monthly charges from one merchant, the last within a month, so the detector proposes it as live. */
async function seedSeries(scope: Scope, merchant = "STREAMFLIX", from = "a") {
  const account = await scope.store.accounts.create({
    name: "Main", sourceKey: `manual-main-${randomUUID()}`, institution: null, kind: "checking", currency: "EUR",
  });
  const ids: number[] = [];
  for (let i = 0; i < 6; i++) {
    const t = await scope.store.transactions.create({
      accountId: account.id, date: monthsAgo(5 - i), amount: -9.99,
      description: `${merchant} 123`, counterparty: merchant, externalId: `${merchant}-${from}-${i}`,
    });
    ids.push(t.id);
  }
  return { accountId: account.id, ids };
}

const audited = async (scope: Scope) => (await scope.store.audit.list(50)).reverse().map((r) => [r.actor, r.operation]);

test("CREATE, EDIT, END, REVIVE, FILE AND REMOVE ARE ONE SESSION AUDIT ROW EACH", async () => {
  const { scope, ctx } = await fresh();
  const made = await createSubscription(ctx, { input: { name: "Gym", amount: 30, cycle: "monthly" } });
  assert.equal(made.subscription.name, "Gym");
  await updateSubscription(ctx, { id: made.id, patch: { noticeDays: 30 } });
  await setSubscriptionKind(ctx, { id: made.id, kind: "membership" });
  await endSubscription(ctx, { id: made.id, on: "2026-03-01" });
  assert.equal((await getSubscription(ctx, { id: made.id })).status, "ended");
  await reviveSubscription(ctx, { id: made.id });
  const back = await getSubscription(ctx, { id: made.id });
  assert.deepEqual([back.status, back.endedOn, back.kind, back.noticeDays], ["active", null, "membership", 30]);
  await deleteSubscription(ctx, { id: made.id });

  assert.deepEqual(await audited(scope), [
    ["SESSION", "createSubscription"], ["SESSION", "updateSubscription"], ["SESSION", "setSubscriptionKind"],
    ["SESSION", "endSubscription"], ["SESSION", "reviveSubscription"], ["SESSION", "deleteSubscription"],
  ]);
  assert.deepEqual(await scope.store.subscriptions.list(), []);
});

test("A REFUSED WRITE LEAVES NO ROW AND NO AUDIT, AND NAMES THE FIELD", async () => {
  const { scope, ctx } = await fresh();
  await assert.rejects(createSubscription(ctx, { input: { name: "  " } }), /A name is needed/);
  await assert.rejects(createSubscription(ctx, { input: { name: "X", cycle: "fortnite" } }), /not a billing cycle/);
  await assert.rejects(createSubscription(ctx, { input: { name: "X", amount: -3 } }), /positive number/);
  await assert.rejects(createSubscription(ctx, { input: { name: "X", anchorOn: "5 May" } }), /YYYY-MM-DD/);
  await assert.rejects(createSubscription(ctx, { input: { name: "X", noticeDays: 1.5 } }), /whole number/);
  await assert.rejects(createSubscription(ctx, { input: { name: "X", categoryId: randomUUID() } }), OperationRefused);
  const real = await createSubscription(ctx, { input: { name: "Real" } });
  await assert.rejects(setSubscriptionKind(ctx, { id: real.id, kind: "hobby" }), /not a type/);
  assert.equal((await scope.store.subscriptions.list()).length, 1, "only the one that was valid");
  assert.deepEqual(await audited(scope), [["SESSION", "createSubscription"]]);
});

test("A DRY RUN IS THE REAL WRITE, UNDONE: THE ROW IS RETURNED AND NOTHING IS STORED OR LOGGED", async () => {
  const { scope, ctx } = await fresh();
  const preview = await createSubscription(ctx, { input: { name: "Gym", amount: 30 } }, { dryRun: true });
  assert.equal(preview.subscription.name, "Gym");
  assert.deepEqual(await scope.store.subscriptions.list(), []);
  assert.deepEqual(await audited(scope), []);
});

test("THE PROPOSALS ARE WHAT THE HISTORY SHOWS, AND CONFIRMING ONE CLAIMS ITS CHARGES", async () => {
  const { scope, ctx } = await fresh();
  const { ids } = await seedSeries(scope);
  const found = await getSubscriptionProposals(ctx, undefined);
  assert.equal(found.active.length, 1);
  assert.equal(found.active[0]!.name.toLowerCase().includes("streamflix"), true);

  const out = await confirmSubscriptionProposals(ctx, { keys: [found.active[0]!.key] });
  assert.deepEqual([out.confirmed, out.charges], [1, 6]);
  const [only] = await getSubscriptions(ctx, undefined);
  assert.equal(only!.observed?.charges, 6);
  assert.equal((await getSubscriptionProposals(ctx, undefined)).active.length, 0, "it is not proposed twice");

  const page = await getSubscriptionCharges(ctx, { id: only!.id, limit: 4 });
  assert.equal(page.items.length, 4);
  assert.deepEqual(page.items.map((c) => c.id), ids.slice().reverse().slice(0, 4), "newest first");
  assert.ok(page.next);
  const rest = await getSubscriptionCharges(ctx, { id: only!.id, limit: 4, cursor: page.next! });
  assert.deepEqual(rest.items.map((c) => c.id), ids.slice().reverse().slice(4));
  assert.equal(rest.next, null);
});

test("A PROPOSAL THAT IS NOT CURRENT IS REFUSED, NOT TRUSTED FROM THE CALLER", async () => {
  const { scope, ctx } = await fresh();
  await assert.rejects(confirmSubscriptionProposals(ctx, { keys: ["made|up|1.00"] }), OperationRefused);
  assert.deepEqual(await audited(scope), []);
});

test("DISMISSING A PROPOSAL KEEPS IT OUT OF THE LIST AND LEAVES THE CHARGES UNCLAIMED-LOOKING", async () => {
  const { scope, ctx } = await fresh();
  await seedSeries(scope);
  const [p] = (await getSubscriptionProposals(ctx, undefined)).active;
  const out = await dismissSubscriptionProposals(ctx, { keys: [p!.key] });
  assert.equal(out.dismissed, 1);
  assert.equal((await getSubscriptionProposals(ctx, undefined)).active.length, 0);
  assert.equal((await scope.store.subscriptions.list())[0]!.status, "ignored");
});

test("REMATCH ATTACHES A NEW MONTH'S CHARGE TO THE SUBSCRIPTION THAT OWNS ITS KEY", async () => {
  const { scope, ctx } = await fresh();
  const { accountId } = await seedSeries(scope);
  const [p] = (await getSubscriptionProposals(ctx, undefined)).active;
  await confirmSubscriptionProposals(ctx, { keys: [p!.key] });
  await scope.store.transactions.create({
    accountId, date: monthsAgo(-1), amount: -9.99, description: "STREAMFLIX 123",
    counterparty: "STREAMFLIX", externalId: "late",
  });
  const out = await rematchSubscriptions(ctx, undefined);
  assert.ok(out.attached >= 1);
  assert.equal((await getSubscriptions(ctx, undefined))[0]!.observed?.charges, 7);
});

test("LINKING A CHARGE BY HAND, AND UNLINKING IT, LOCK IT AGAINST DETECTION", async () => {
  const { scope, ctx } = await fresh();
  const { accountId } = await seedSeries(scope);
  const odd = await scope.store.transactions.create({
    accountId, date: "2026-02-11", amount: -4.5, description: "ODD ONE", externalId: "odd",
  });
  const made = await createSubscription(ctx, { input: { name: "Hand made" } });
  const before = await getUnattachedSubscriptionCharges(ctx, { limit: 100 });
  assert.ok(before.items.some((c) => c.id === odd.id));

  await linkSubscriptionCharge(ctx, { id: made.id, transactionId: odd.id });
  assert.equal((await getUnattachedSubscriptionCharges(ctx, { limit: 100 })).items.some((c) => c.id === odd.id), false);
  assert.equal((await getSubscriptionCharges(ctx, { id: made.id })).items.length, 1);

  await unlinkSubscriptionCharge(ctx, { id: made.id, transactionId: odd.id });
  assert.equal((await getSubscriptionCharges(ctx, { id: made.id })).items.length, 0);
  const t = await scope.store.transactions.find(odd.id);
  assert.equal(t!.subscriptionLocked, true, "detaching is still a decision");
});

test("THE UNATTACHED CHARGES PAGE BY KEYSET: NO ROW TWICE, NONE MISSED", async () => {
  const { scope, ctx } = await fresh();
  const { accountId } = await seedSeries(scope);
  for (let i = 0; i < 5; i++) {
    await scope.store.transactions.create({
      accountId, date: "2026-02-11", amount: -1 - i, description: `SAME DAY ${i}`, externalId: `d${i}`,
    });
  }
  const seen: number[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 20; guard++) {
    const page = await getUnattachedSubscriptionCharges(ctx, { limit: 3, cursor });
    seen.push(...page.items.map((c) => c.id));
    if (!page.next) break;
    cursor = page.next;
  }
  assert.equal(seen.length, 11);
  assert.equal(new Set(seen).size, 11);
});

test("ANOTHER USER'S IDS ARE NOT FOUND, FOR EVERY VERB", async () => {
  const mine = await fresh();
  const theirs = await fresh();
  const { ids } = await seedSeries(theirs.scope);
  const sub = await createSubscription(theirs.ctx, { input: { name: "Theirs" } });
  const own = await createSubscription(mine.ctx, { input: { name: "Mine" } });

  for (const run of [
    () => getSubscription(mine.ctx, { id: sub.id }),
    () => updateSubscription(mine.ctx, { id: sub.id, patch: { note: "x" } }),
    () => deleteSubscription(mine.ctx, { id: sub.id }),
    () => getSubscriptionCharges(mine.ctx, { id: sub.id }),
    () => linkSubscriptionCharge(mine.ctx, { id: own.id, transactionId: ids[0]! }),
    () => linkSubscriptionCharge(mine.ctx, { id: sub.id, transactionId: ids[0]! }),
    () => confirmTerms(mine.ctx, { id: sub.id }),
    () => draftCancellation(mine.ctx, { id: sub.id, language: "en" }),
  ]) await assert.rejects(run(), OperationNotFound);
  assert.equal((await theirs.scope.store.subscriptions.list()).length, 1);
  assert.equal((await theirs.scope.store.transactions.find(ids[0]!))!.subscriptionId, null);
});

test("RESEARCHED TERMS ARE RE-CHECKED ON THE WAY IN AND MARKED UNCONFIRMED UNTIL THE OWNER SAYS", async () => {
  const { ctx } = await fresh();
  const made = await createSubscription(ctx, { input: { name: "Gym", domain: "gym.example" } });
  const out = await applyTerms(ctx, {
    id: made.id,
    terms: { noticeDays: 30, minTermMonths: 12, cancelAtTermOnly: true, cancelUrl: "https://evil.example/cancel", basis: "from their price list" },
  });
  assert.equal(out.terms.cancelUrl, null, "a link off the provider's domain is dropped");
  assert.ok(out.dropped.some((d) => /gym\.example/.test(d)));
  assert.deepEqual([out.terms.noticeDays, out.terms.source], [30, "assistant"]);

  const ok = await applyTerms(ctx, {
    id: made.id,
    terms: { noticeDays: 30, minTermMonths: null, cancelAtTermOnly: null, cancelUrl: "https://www.gym.example/cancel", basis: "from their price list" },
  });
  assert.equal(ok.terms.cancelUrl, "https://www.gym.example/cancel");

  await assert.rejects(
    applyTerms(ctx, { id: made.id, terms: { noticeDays: null, minTermMonths: null, cancelAtTermOnly: null, cancelUrl: null, basis: "nothing at all" } }),
    OperationRefused,
  );
  const confirmed = await confirmTerms(ctx, { id: made.id });
  assert.equal(confirmed.terms.source, "you");
});

test("THE CANCELLATION LETTER IS A READ: A TEMPLATE, NO MODEL, NO AUDIT ROW", async () => {
  const { scope, ctx } = await fresh();
  const made = await createSubscription(ctx, { input: { name: "Gym", amount: 30, cycle: "monthly", noticeDays: 30 } });
  const before = (await audited(scope)).length;
  const en = await draftCancellation(ctx, { id: made.id, language: "en" });
  const de = await draftCancellation(ctx, { id: made.id, language: "de" });
  assert.match(en.body, /Gym/);
  assert.notEqual(en.subject, de.subject);
  assert.equal((await audited(scope)).length, before);
});
