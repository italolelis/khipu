import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { netTransfers } from "@/lib/transfers";
import { changeName } from "@/services/account";
import { createRule, deleteRule } from "@/services/rules";
import { sessionContext } from "@/services/operation";
import type { InternalReason } from "@/domain/transactions";

/* ---------------------------------------------------------------------------
   ADR-0029: NETTING AND OWN-NAME FLAGGING ARE REBUILT IN FULL ON EVERY RUN.

   Each run throws away every `netting` and `own_name` flag and derives them again
   from the current rows, rules and owner's name, so a flag cannot outlive its
   reason. `manual`, `adapter` and `rule` flags have an author the rebuild is not,
   and none of them may be lost — including by a pair that happens to run over them.

   Every control sits beside the case it guards: a rebuild that cleared nothing
   would pass "never clears X", and one that cleared everything would pass "clears
   a stale flag". Names and amounts are invented.
--------------------------------------------------------------------------- */

async function world(name = "Ada Byron Lovelace") {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `r-${randomUUID()}@example.invalid`, name });
  let seq = 0;
  const account = async (label: string, institution: string, kind = "checking") =>
    (await scope.store.accounts.create({
      sourceKey: `r-${label}-${randomUUID()}`, name: label, institution, kind,
    })).id;
  const row = async (accountId: string, date: string, amount: number, counterparty: string, opts: {
    description?: string; internal?: boolean; reason?: InternalReason | null;
    categoryId?: string | null; ruleId?: number | null; peer?: string | null;
  } = {}) => {
    const id = (await scope.store.transactions.create({
      accountId, date, amount, currency: "EUR",
      description: opts.description ?? counterparty, counterparty, externalId: `r-${seq++}`,
      isInternal: opts.internal ?? false, internalReason: opts.reason ?? null,
      categoryId: opts.categoryId ?? null, ruleId: opts.ruleId ?? null,
    })).id;
    if (opts.peer) await scope.store.transactions.reclassify(id, { transferPeerAccountId: opts.peer });
    return id;
  };
  const get = async (id: number) => (await scope.store.transactions.find(id))!;
  const flags = async (id: number) => {
    const t = await get(id);
    return [t.isInternal, t.internalReason, t.transferPeerAccountId] as const;
  };
  const snapshot = async () =>
    (await scope.store.transactions.list())
      .map((t) => [t.id, t.isInternal, t.internalReason, t.transferPeerAccountId, t.categoryId] as const)
      .sort((a, b) => a[0] - b[0]);
  return { scope, account, row, get, flags, snapshot };
}

test("A NAME CHANGE UNFLAGS AN OWN-NAME LEG THAT NO LONGER MATCHES", async () => {
  const { scope, account, row, flags } = await world("Ana Costa Lima");
  const bank = await account("Current", "bunq");
  const stale = await row(bank, "2026-02-03", -250, "Costa Lima");
  // Control: a leg that matches the corrected name as well as the old one.
  const kept = await row(bank, "2026-02-04", -90, "Ana Lima");

  await netTransfers(scope);
  assert.deepEqual(await flags(stale), [true, "own_name", null]);
  assert.deepEqual(await flags(kept), [true, "own_name", null]);

  // No Auth0 in a test: `sub: null` keeps the call local.
  await changeName(sessionContext(scope), { sub: null, name: "Ana Lima" });

  assert.deepEqual(await flags(stale), [false, null, null],
    "the leg stayed out of every figure after the name that justified it was corrected");
  assert.deepEqual(await flags(kept), [true, "own_name", null]);
});

test("A STALE NETTING PAIR THE CURRENT GUARDS REFUSE IS UNFLAGGED, AND ITS PEER CLEARED", async () => {
  const { scope, account, row, flags } = await world();
  const current = await account("Current", "bunq"), shop = await account("Shop card", "amex", "credit");
  // Equal and opposite, nothing corroborating it: what an earlier, looser rule paired.
  const out = await row(current, "2026-03-02", -120.00, "Beispiel Versicherung AG", {
    internal: true, reason: "netting", peer: shop,
  });
  const inn = await row(shop, "2026-03-03", 120.00, "Beispiel Versicherung AG refund", {
    internal: true, reason: "netting", peer: current,
  });

  const result = await netTransfers(scope);
  assert.deepEqual(await flags(out), [false, null, null]);
  assert.deepEqual(await flags(inn), [false, null, null]);
  assert.equal(result.cleared, 2);
  assert.equal(result.changed, 0);
});

test("A RULE THAT FILES THE LEG INTO A CATEGORY BEATS THE OWN-NAME GUESS", async () => {
  /* A sole trader's business account carries the owner's name. Their one action is a
     Rule scoped to the business's counterparty with an income Category. */
  const { scope, account, row, get, flags } = await world("Ada Byron Lovelace");
  const bank = await account("Current", "bunq");
  const income = (await scope.store.categories.create({
    name: "Business income", slug: "business-income", bucket: "income", sortOrder: 1,
  })).id;
  const rule = await scope.store.rules.create({
    pattern: "Ada Lovelace", matchField: "counterparty", categoryId: income, priority: 10,
  });
  // As the importer would have written it: filed by the rule.
  const paid = await row(bank, "2026-03-02", 3000, "Ada Lovelace", { categoryId: income, ruleId: rule.id });
  // Control: the same name, no Rule asked for it. A gap.
  const ownTop = await row(bank, "2026-03-03", -400, "Byron Lovelace");

  const result = await netTransfers(scope);
  assert.deepEqual(await flags(paid), [false, null, null]);
  assert.equal((await get(paid)).categoryId, income);
  assert.deepEqual(await flags(ownTop), [true, "own_name", null]);
  assert.equal(result.ownName, 1);

  // The Rule outranks a flag an earlier run set before the Rule existed: the next run
  // unflags the leg AND files it, so it comes back as income and not as "Uncategorised".
  const late = await row(bank, "2026-04-02", 3000, "Ada Lovelace");
  await scope.store.rules.update(rule.id, {
    pattern: "Ada Lovelace", matchField: "counterparty", categoryId: income, priority: 10,
    marksInternal: false, accountId: null,
  });
  await scope.store.transactions.reclassify(late, { isInternal: true, internalReason: "own_name", categoryId: null });
  await netTransfers(scope);
  assert.deepEqual(await flags(late), [false, null, null]);
  assert.equal((await get(late)).categoryId, income, "the unflagged leg came back uncategorised");
});

test("THE REBUILD IS IDEMPOTENT: A SECOND RUN WRITES NOTHING", async () => {
  const { scope, account, row, snapshot } = await world();
  const current = await account("Current", "bunq"), savings = await account("Savings", "ing");
  const brk = await account("Depot cash", "traderepublic", "brokerage");
  await row(current, "2026-05-02", -900, "Ada Lovelace");
  await row(savings, "2026-05-02", 900, "Ada Lovelace");
  await row(current, "2026-05-09", -1500, "Trade Republic");
  await row(brk, "2026-05-09", 1500, "Trade Republic top up");
  await row(current, "2026-05-10", -60, "Byron Lovelace");

  const first = await netTransfers(scope);
  assert.ok(first.changed >= 2 && first.ownName === 1);
  const after = await snapshot();
  const second = await netTransfers(scope);
  assert.deepEqual([second.changed, second.ownName, second.cleared], [0, 0, 0]);
  assert.deepEqual(await snapshot(), after);
});

test("MANUAL, ADAPTER AND RULE FLAGS SURVIVE THE REBUILD", async () => {
  const { scope, account, row, flags } = await world();
  const bank = await account("Current", "bunq");
  const manual = await row(bank, "2026-06-02", -70, "Somewhere Else Ltd", { internal: true, reason: "manual" });
  const adapter = await row(bank, "2026-06-03", -71, "Round-up", { internal: true, reason: "adapter" });
  // A `rule` flag survives while a Rule still makes it (the next test is the case where none does).
  await createRule(sessionContext(scope), {
    pattern: "Sweep", matchField: "counterparty only", categoryId: null, priority: 10,
    marksInternal: true, accountId: null,
  });
  const rule = await row(bank, "2026-06-04", -72, "Sweep", { internal: true, reason: "rule" });
  // Control: the two flags the rebuild owns ARE cleared when nothing derives them.
  const netting = await row(bank, "2026-06-05", -73, "Anywhere", { internal: true, reason: "netting" });
  const ownName = await row(bank, "2026-06-06", -74, "Nobody Particular", { internal: true, reason: "own_name" });

  await netTransfers(scope);
  assert.deepEqual(await flags(manual), [true, "manual", null]);
  assert.deepEqual(await flags(adapter), [true, "adapter", null]);
  assert.deepEqual(await flags(rule), [true, "rule", null]);
  assert.deepEqual(await flags(netting), [false, null, null]);
  assert.deepEqual(await flags(ownName), [false, null, null]);
});

test("A RULE FLAG GOES WITH ITS RULE: deleting the Rule unflags the rows it marked", async () => {
  const { scope, account, row, flags } = await world();
  const bank = await account("Current", "bunq");
  const ctx = sessionContext(scope);
  const { rule } = await createRule(ctx, {
    pattern: "Too Broad", matchField: "counterparty only", categoryId: null, priority: 10,
    marksInternal: true, accountId: null,
  });
  const marked = await row(bank, "2026-06-04", -72, "Too Broad Ltd", { internal: true, reason: "rule" });
  // Control: a manual flag on a row the same pattern would match is the person's, not the Rule's.
  const kept = await row(bank, "2026-06-05", -73, "Too Broad Ltd", { internal: true, reason: "manual" });

  await netTransfers(scope);
  assert.deepEqual(await flags(marked), [true, "rule", null], "the Rule still exists, so its flag stays");

  await deleteRule(ctx, { id: rule.id });
  assert.deepEqual(await flags(marked), [false, null, null], "the deleted Rule's flag outlived it");
  assert.deepEqual(await flags(kept), [true, "manual", null]);
});

test("A PAIR OVER ADAPTER-FLAGGED LEGS KEEPS 'adapter', AND SURVIVES THE NEXT RUN", async () => {
  /* The failure the ticket names: pairing wrote `netting` over `adapter`, so the
     rebuild that follows cleared it and the flag was gone with its author. */
  const { scope, account, row, flags } = await world();
  const current = await account("Current", "ing"), savings = await account("Savings", "ing");
  const out = await row(current, "2026-07-02", -3.5, "Round-up", { internal: true, reason: "adapter" });
  const inn = await row(savings, "2026-07-02", 3.5, "Round-up", { internal: true, reason: "adapter" });

  for (let run = 0; run < 2; run++) {
    await netTransfers(scope);
    assert.deepEqual(await flags(out), [true, "adapter", savings], `run ${run + 1}`);
    assert.deepEqual(await flags(inn), [true, "adapter", current], `run ${run + 1}`);
  }
});

test("AN ADAPTER-FLAGGED OUTFLOW INTO A BROKER STAYS COUNTABLE AND STAYS PAIRED ON EVERY RUN", async () => {
  /* Corroborated by the adapter's flag alone (the broker's receipt names nobody).
     Netting makes the outflow countable — it is saving — and that must not erase the
     evidence the pair stands on, or the next run finds an uncorroborated pair and
     turns the broker's receipt into income. */
  const { scope, account, row, flags } = await world();
  const bank = await account("Current", "ing"), brk = await account("Depot cash", "traderepublic", "brokerage");
  const out = await row(bank, "2026-08-02", -500, "Standing order", { internal: true, reason: "adapter" });
  const inn = await row(brk, "2026-08-02", 500, "Incoming credit");

  for (let run = 0; run < 2; run++) {
    await netTransfers(scope);
    const [isInternal, , peer] = await flags(out);
    assert.deepEqual([isInternal, peer], [false, brk], `run ${run + 1}: the saving was netted away`);
    assert.deepEqual(await flags(inn), [true, "netting", bank], `run ${run + 1}: the receipt became income`);
  }
});

test("CREATING THE INCOME RULE IS ENOUGH: the own-name flag comes off in the same write", async () => {
  /* The bug this pins: saving a Rule re-ran the Rules only, so the freelancer's
     payment was filed as income and stayed flagged own_name, out of income,
     until some unrelated import re-ran netting (ADR-0008, ADR-0029). */
  const { scope, account, row, get, flags } = await world("Ada Byron Lovelace");
  const bank = await account("Current", "bunq");
  const income = (await scope.store.categories.create({
    name: "Business income", slug: "business-income", bucket: "income", sortOrder: 1,
  })).id;
  const paid = await row(bank, "2026-05-02", 2500, "Ada Lovelace");
  await netTransfers(scope);
  assert.deepEqual(await flags(paid), [true, "own_name", null], "a gap before any Rule exists");

  await createRule(sessionContext(scope), {
    pattern: "Ada Lovelace", matchField: "counterparty only", categoryId: income, priority: 10,
    marksInternal: false, accountId: null,
  });
  assert.deepEqual(await flags(paid), [false, null, null]);
  assert.equal((await get(paid)).categoryId, income);
});
