import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { rebuildInternalFlags } from "@/services/transactions";
import { systemContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   ADR-0026: THE UPGRADE REBUILD OF EVERY INTERNAL FLAG THAT HAS NO AUTHOR.

   Seeded with one row of every kind a database holds when migration 000017 lands:
   rows written before `internal_reason` existed, all of them internal with a NULL
   reason. The rebuild must attribute what it can PROVE, clear what it cannot, and
   re-derive the pairs under the current guards. Each outcome has a control beside
   it — a rebuild that cleared everything would pass "clears the unattributed", and
   one that kept everything would pass "attributes the adapter's".

   Names and amounts are invented.
--------------------------------------------------------------------------- */

async function legacyStore() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `u-${randomUUID()}@example.invalid`, name: "Ada Byron Lovelace" });
  const account = async (label: string, institution: string, kind = "checking") =>
    (await scope.store.accounts.create({
      sourceKey: `u-${label}-${randomUUID()}`, name: label, institution, kind,
    })).id;
  let seq = 0;
  /** A row as an older Khipu left it: internal, and nobody recorded who said so. */
  const legacy = async (accountId: string, date: string, amount: number, description: string, opts: {
    internal?: boolean; peer?: string; movement?: "trade" | "transfer"; securityId?: string;
    counterparty?: string; categoryId?: string | null; manualCategory?: boolean;
  } = {}) => {
    const id = (await scope.store.transactions.create({
      accountId, date, amount, currency: "EUR", description,
      counterparty: opts.counterparty ?? description, externalId: `u-${seq++}`,
      isInternal: opts.internal ?? true, internalReason: null,
      movement: opts.movement, securityId: opts.securityId, categoryId: opts.categoryId ?? null,
      manualCategory: opts.manualCategory ?? false,
    })).id;
    if (opts.peer) await scope.store.transactions.reclassify(id, { transferPeerAccountId: opts.peer });
    return id;
  };
  const flags = async (id: number) => {
    const t = (await scope.store.transactions.find(id))!;
    return [t.isInternal, t.internalReason, t.transferPeerAccountId] as const;
  };
  return { scope, account, legacy, flags };
}

test("EVERY KIND OF LEGACY ROW IS ATTRIBUTED, CLEARED OR RE-PAIRED, AND THE RUN IS ONE-OFF SAFE", async () => {
  const { scope, account, legacy, flags } = await legacyStore();
  const bank = await account("Current", "bunq"), card = await account("Card", "amex", "credit");
  const broker = await account("Cash", "degiro", "brokerage"), savings = await account("Savings", "ing");

  // 1. Hand-set, and the audit log proves a person touched it.
  const handWithAudit = await legacy(bank, "2026-01-05", -40, "Gift to family");
  await scope.store.audit.record({
    actor: "SESSION", actorId: null, operation: "updateTransaction",
    target: `transaction:${handWithAudit}`, recordedAt: 1_700_000_000,
  });
  // An audit row for a DIFFERENT operation on the same shape of target proves nothing.
  const audited = await legacy(bank, "2026-01-06", -41, "Unrelated edit");
  await scope.store.audit.record({
    actor: "SESSION", actorId: null, operation: "createManualTransaction",
    target: `transaction:${audited}`, recordedAt: 1_700_000_001,
  });

  // 2a. The adapter's own structure, readable from the stored row: a card settlement,
  // and a broker's share trade.
  const settlement = await legacy(card, "2026-02-12", 1200, "ZAHLUNG/UEBERWEISUNG ERHALTEN BESTEN DANK");
  const trade = await legacy(broker, "2026-02-13", -500, "Buy 5 ACME", { movement: "trade", securityId: "XX0000000001" });
  // 2b. A Rule that marks the row internal today.
  await scope.store.rules.create({ pattern: "Round-up", matchField: "description", marksInternal: true, priority: 10 });
  const ruled = await legacy(bank, "2026-02-14", -2.5, "Round-up to jar");

  // 3. Hand-set before the audit log existed: indistinguishable from netting, so cleared.
  const preAudit = await legacy(bank, "2026-02-15", -77, "Something someone flagged long ago");

  // An old WRONG pair: a dividend borrowed corroboration from an equal sweep.
  const dividend = await legacy(broker, "2026-03-03", 31.5, "Dividend — ACME", { peer: savings, counterparty: "ACME" });
  const sweep = await legacy(savings, "2026-03-03", -31.5, "Cash sweep — Degiro", { peer: broker, counterparty: "Degiro" });

  // An old CORRECT pair: the bank debit that paid the card, and the settlement that landed on it.
  const debit = await legacy(bank, "2026-02-12", -1200, "AMERICAN EXPRESS EUROPE S.A.", { peer: card });
  await scope.store.transactions.reclassify(settlement, { transferPeerAccountId: bank });

  const result = await rebuildInternalFlags(systemContext(scope), undefined);

  assert.deepEqual(await flags(handWithAudit), [true, "manual", null]);
  assert.deepEqual(await flags(audited), [false, null, null], "an edit to something else is not evidence");
  assert.deepEqual(await flags(settlement), [true, "adapter", bank]);
  assert.deepEqual(await flags(trade), [true, "adapter", null]);
  assert.deepEqual(await flags(ruled), [true, "rule", null]);
  assert.deepEqual(await flags(preAudit), [false, null, null]);
  // The wrong pair is gone from the dividend (it is income again) and its peer with it.
  assert.deepEqual(await flags(dividend), [false, null, null]);
  // The correct pair is rebuilt under the current rules: the debit pairs with the
  // adapter-flagged settlement, and now says why.
  assert.deepEqual(await flags(debit), [true, "netting", card]);

  // Counts only. handWithAudit/settlement/trade/ruled attributed; audited, preAudit and
  // the dividend cleared (the sweep and the debit are re-derived, not counted twice).
  assert.equal(result.attributed, 4);
  assert.equal(result.cleared >= 3, true);
  assert.equal(result.renetted >= 1, true);
  assert.deepEqual(Object.keys(result).sort(), ["attributed", "cleared", "recategorised", "renetted"]);

  // The sweep is the broker's own bookkeeping line: it is not a candidate, keeps no peer,
  // and (no author provable from the row) is cleared with the rest.
  assert.equal((await flags(sweep))[2], null);

  // Run once, safe twice: nothing is left without an author, so a second run moves nothing.
  const again = await rebuildInternalFlags(systemContext(scope), undefined);
  assert.deepEqual(again, { attributed: 0, cleared: 0, renetted: 0, recategorised: 0 });
});

test("A FLAG SET BY HAND BEFORE THE AUDIT LOG IS KEPT: the row's own hand mark is the proof", async () => {
  const { scope, account, legacy, flags } = await legacyStore();
  const bank = await account("Current", "bunq");
  const groceries = (await scope.store.categories.create({ name: "Groceries", slug: "groceries", bucket: "variable" })).id;

  // The mark `updateTransaction` leaves: manual_category, and no Category, since internal blanks it.
  const forwarded = await legacy(bank, "2025-03-01", 2400, "SEPA credit", { manualCategory: true });
  // Control: a hand-FILED row whose flag came from an old pair is not proof of a hand flag.
  const filed = await legacy(bank, "2025-03-02", -30, "Corner shop", { manualCategory: true, categoryId: groceries });
  // Control: an unmarked legacy row is still cleared.
  const unmarked = await legacy(bank, "2025-03-03", -31, "Somewhere");

  await rebuildInternalFlags(systemContext(scope), undefined);
  assert.deepEqual(await flags(forwarded), [true, "manual", null]);
  assert.equal((await flags(filed))[0], false);
  assert.equal((await flags(unmarked))[0], false);
});

test("KRAKEN'S OWN CASH LEGS ARE THE ADAPTER'S, recognised from their wording", async () => {
  const { scope, account, legacy, flags } = await legacyStore();
  const kraken = await account("Kraken EUR", "kraken", "brokerage");
  const deposit = await legacy(kraken, "2026-09-29", 1900, "Deposit to Kraken");
  const withdrawal = await legacy(kraken, "2026-10-02", -400, "Withdrawal from Kraken");
  // Control: other Kraken text is not the adapter's to vouch for.
  const other = await legacy(kraken, "2026-10-03", -5, "Something else");

  await rebuildInternalFlags(systemContext(scope), undefined);
  assert.deepEqual(await flags(deposit), [true, "adapter", null]);
  assert.deepEqual(await flags(withdrawal), [true, "adapter", null]);
  assert.equal((await flags(other))[0], false);
});

test("A BANK'S MOVE BETWEEN THE READER'S OWN ACCOUNTS KEEPS ITS FLAG: the mirror is the trace of the IBAN", async () => {
  const { scope, account, legacy, flags } = await legacyStore();
  const main = await account("Main", "bunq"), pot = await account("Round-ups", "bunq", "savings");
  const usd = await account("USD", "bunq");
  const elsewhere = await account("Girokonto", "ing");

  const out = await legacy(main, "2025-04-02", -0.37, "SAVINGS");
  const inn = await legacy(pot, "2025-04-02", 0.37, "SAVINGS");
  // Its own wording: legs in two currencies, so no mirror, and no pair either.
  const conversionOut = await legacy(main, "2024-03-01", -5500, "Currency Conversion EUR-USD (5500.00)");
  const conversionIn = await legacy(usd, "2024-03-01", 5980, "Currency Conversion EUR-USD (5500.00)");
  // Control: the same opposite amounts on one day at two DIFFERENT banks are not a bank's own move.
  const ingOut = await legacy(elsewhere, "2025-04-09", -12, "Card");
  const bunqIn = await legacy(main, "2025-04-09", 12, "Refund");
  // Control: one legacy leg with no mirror is cleared, as before.
  const lone = await legacy(main, "2025-04-10", -8, "Something");

  await rebuildInternalFlags(systemContext(scope), undefined);
  for (const id of [out, inn, conversionOut, conversionIn]) assert.deepEqual((await flags(id)).slice(0, 2), [true, "adapter"]);
  for (const id of [ingOut, bunqIn, lone]) assert.equal((await flags(id))[0], false);
});

test("THE REBUILD IS AUDITED AS SYSTEM, AND AN UNTOUCHED STORE WRITES NO AUDIT ROW", async () => {
  const { scope, account, legacy } = await legacyStore();
  const bank = await account("Current", "bunq");
  const empty = await rebuildInternalFlags(systemContext(scope), undefined);
  assert.deepEqual(empty, { attributed: 0, cleared: 0, renetted: 0, recategorised: 0 });
  assert.equal((await scope.store.audit.list(10)).some((a) => a.operation === "rebuildInternalFlags"), false);

  await legacy(bank, "2026-04-01", -9, "Mystery");
  await rebuildInternalFlags(systemContext(scope), undefined);
  const row = (await scope.store.audit.list(10)).find((a) => a.operation === "rebuildInternalFlags");
  assert.equal(row?.actor, "SYSTEM");
});

test("A CLEARED ROW COMES BACK FILED BY THE RULE THAT WANTS IT (ADR-0025 upgrade consequence)", async () => {
  const { scope, account, legacy, flags } = await legacyStore();
  const bank = await account("Current", "bunq");
  const groceries = (await scope.store.categories.create({
    name: "Groceries", slug: "groceries", bucket: "variable", sortOrder: 1,
  })).id;
  await scope.store.rules.create({ pattern: "Corner Market", matchField: "description", categoryId: groceries, priority: 10 });
  const id = await legacy(bank, "2026-05-02", -23, "Corner Market 4711");

  const result = await rebuildInternalFlags(systemContext(scope), undefined);
  assert.deepEqual(await flags(id), [false, null, null]);
  assert.equal((await scope.store.transactions.find(id))!.categoryId, groceries);
  assert.equal(result.recategorised >= 1, true);
});

test("A DRY RUN REPORTS THE COUNTS AND WRITES NOTHING, WHICH IS HOW THE REHEARSAL IS DONE", async () => {
  const { scope, account, legacy, flags } = await legacyStore();
  const bank = await account("Current", "bunq");
  const id = await legacy(bank, "2026-06-01", -12, "Mystery");

  const dry = await rebuildInternalFlags(systemContext(scope), undefined, { dryRun: true });
  assert.equal(dry.cleared, 1);
  assert.deepEqual(await flags(id), [true, null, null], "the dry run wrote");
  assert.equal((await scope.store.audit.list(10)).length, 0, "the dry run left an audit row");

  const real = await rebuildInternalFlags(systemContext(scope), undefined);
  assert.deepEqual(real, dry);
  assert.deepEqual(await flags(id), [false, null, null]);
});
