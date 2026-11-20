import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { findTransfers, netTransfers } from "@/lib/transfers";
import { reviewTransfers } from "@/services/transactions";
import { sessionContext } from "@/services/operation";

/* ---------------------------------------------------------------------------
   THE OWN-NAME PASS (T-XFER-B). A leg whose COUNTERPARTY is the owner's own name,
   with no partner account imported, went to or from an account Khipu does not
   hold: it is flagged internal as `own_name` so it is neither income nor spending,
   and the screens name what it adds up to.

   The rows that must NOT be flagged are the point of the strictness, so each has a
   control beside it that IS flagged — a pass that flags nothing also passes a
   "never flagged" test. Names are invented; the owner here is "Ada Byron Lovelace",
   three words, so the two-word subset a bank prints can be tested.
--------------------------------------------------------------------------- */

async function world(name = "Ada Byron Lovelace") {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `o-${randomUUID()}@example.invalid`, name });
  let seq = 0;
  const account = async (label: string, institution: string, kind = "checking") =>
    (await scope.store.accounts.create({
      sourceKey: `o-${label}-${randomUUID()}`, name: label, institution, kind,
    })).id;
  const row = async (accountId: string, date: string, amount: number, counterparty: string, opts: {
    description?: string; manual?: boolean; internal?: boolean; reason?: "adapter" | "own_name" | "manual";
    securityId?: string; movement?: "trade" | "transfer";
  } = {}) =>
    (await scope.store.transactions.create({
      accountId, date, amount, currency: "EUR",
      description: opts.description ?? counterparty, counterparty, externalId: `o-${seq++}`,
      isInternal: opts.internal ?? false, internalReason: opts.reason ?? null,
      manualCategory: opts.manual ?? false, securityId: opts.securityId, movement: opts.movement,
    })).id;
  const get = async (id: number) => (await scope.store.transactions.find(id))!;
  return { scope, account, row, get };
}

test("A COUNTERPARTY THAT IS ONLY THE OWNER'S NAME IS FLAGGED, UNPAIRED", async () => {
  const { scope, account, row, get } = await world();
  const bank = await account("Current", "bunq");
  const out = await row(bank, "2026-02-03", -250, "Ada Byron Lovelace");
  const inn = await row(bank, "2026-02-20", 900, "ADA BYRON-LOVELACE");

  const result = await netTransfers(scope);
  assert.equal(result.ownName, 2);
  for (const id of [out, inn]) {
    const t = await get(id);
    assert.deepEqual([t.isInternal, t.internalReason, t.transferPeerAccountId], [true, "own_name", null]);
  }
  // Idempotent: nothing is newly flagged on the next run.
  assert.equal((await netTransfers(scope)).ownName, 0);
});

test("THE OWNER'S SURNAME INSIDE THE DESCRIPTION IS NOT FLAGGED (a club fee)", async () => {
  const { scope, account, row, get } = await world();
  const bank = await account("Current", "bunq");
  // The reference names the member, the counterparty is the club: spending.
  const fee = await row(bank, "2026-03-01", -20, "Sportfreunde Beispiel e.V.", {
    description: "Mitgliedsbeitrag Lovelace Familie 2026",
  });
  const control = await row(bank, "2026-03-02", -20, "Ada Byron Lovelace", { description: "Mitgliedsbeitrag" });

  await netTransfers(scope);
  assert.deepEqual([(await get(fee)).isInternal, (await get(fee)).internalReason], [false, null]);
  assert.equal((await get(control)).internalReason, "own_name");
});

test("AN INSURANCE DEBIT WHOSE TEXT CONTAINS A FAMILY NAME IS NOT FLAGGED", async () => {
  const { scope, account, row, get } = await world();
  const bank = await account("Current", "bunq");
  const premium = await row(bank, "2026-03-05", -95, "Musterschutz Versicherung AG", {
    description: "Beitrag Haftpflicht Versicherungsnehmer Ada Byron Lovelace Police 4711",
  });
  // A single owner word is not a name either.
  const surname = await row(bank, "2026-03-06", -12, "Lovelace");
  // An owner's name with a business after it is a business.
  const firm = await row(bank, "2026-03-07", -40, "Ada Lovelace Fitness GmbH");
  // Two words, one of them not the owner's.
  const other = await row(bank, "2026-03-08", -30, "Ada Smith");

  const result = await netTransfers(scope);
  assert.equal(result.ownName, 0);
  for (const id of [premium, surname, firm, other]) {
    assert.deepEqual([(await get(id)).isInternal, (await get(id)).internalReason], [false, null]);
  }
});

test("A TWO-WORD SUBSET OF A THREE-WORD OWNER NAME IS FLAGGED", async () => {
  const { scope, account, row, get } = await world("Ada Byron Lovelace");
  const bank = await account("Current", "bunq");
  const first = await row(bank, "2026-04-02", -500, "Ada Lovelace");
  const middle = await row(bank, "2026-04-03", 500, "Byron Lovelace");
  await netTransfers(scope);
  assert.equal((await get(first)).internalReason, "own_name");
  assert.equal((await get(middle)).internalReason, "own_name");
});

test("WITH NO NAME ON FILE NOTHING IS FLAGGED", async () => {
  const { scope, account, row, get } = await world("");
  const bank = await account("Current", "bunq");
  const id = await row(bank, "2026-04-02", -500, "Ada Lovelace");
  assert.equal((await netTransfers(scope)).ownName, 0);
  assert.equal((await get(id)).isInternal, false);
});

test("ROWS A PERSON OR ANOTHER WRITER ALREADY DECIDED ARE NOT RELABELLED", async () => {
  const { scope, account, row, get } = await world();
  const bank = await account("Current", "bunq");
  const manualCategory = await row(bank, "2026-05-02", -60, "Ada Lovelace", { manual: true });
  const adapter = await row(bank, "2026-05-03", -70, "Ada Lovelace", { internal: true, reason: "adapter" });
  const trade = await row(bank, "2026-05-04", -80, "Ada Lovelace", { movement: "trade", securityId: "XX0000000009" });

  assert.equal((await netTransfers(scope)).ownName, 0);
  assert.equal((await get(manualCategory)).isInternal, false);
  assert.equal((await get(adapter)).internalReason, "adapter");
  assert.equal((await get(trade)).isInternal, false);
});

test("AN OWN-NAME LEG THAT LATER PAIRS IS UPGRADED TO NETTING", async () => {
  const { scope, account, row, get } = await world();
  const current = await account("Current", "bunq"), savings = await account("Savings", "ing");
  const out = await row(current, "2026-06-02", -700, "Ada Lovelace");

  await netTransfers(scope);
  assert.equal((await get(out)).internalReason, "own_name");
  assert.equal((await get(out)).transferPeerAccountId, null);

  // The other half arrives in a later import. Both name the owner: corroboration.
  const inn = await row(savings, "2026-06-03", 700, "Ada Lovelace");
  const result = await netTransfers(scope);
  assert.equal(result.changed, 1, "the pair was not re-reported as new");
  for (const id of [out, inn]) {
    assert.equal((await get(id)).internalReason, "netting");
  }
  assert.equal((await get(out)).transferPeerAccountId, savings);
  assert.equal((await get(inn)).transferPeerAccountId, current);
});

test("TWO LEGS PAIRED IN THE SAME RUN ARE NETTING, NEVER OWN-NAME", async () => {
  const { scope, account, row, get } = await world();
  const current = await account("Current", "bunq"), savings = await account("Savings", "ing");
  const out = await row(current, "2026-07-02", -300, "Ada Lovelace");
  const inn = await row(savings, "2026-07-02", 300, "Ada Lovelace");
  const result = await netTransfers(scope);
  assert.equal(result.ownName, 0);
  assert.equal((await get(out)).internalReason, "netting");
  assert.equal((await get(inn)).internalReason, "netting");
});

test("A CONTRIBUTION INTO A BROKER KEEPS COUNTING AS SAVING, WHATEVER ITS COUNTERPARTY SAYS", async () => {
  /* Paired, so it has a peer; into a broker the outflow is deliberately not internal.
     The pass must not mistake "not internal" for "unpaired" and take the saving out of
     the savings rate. */
  const { scope, account, row, get } = await world();
  const bank = await account("Current", "bunq"), brk = await account("Depot cash", "traderepublic", "brokerage");
  const out = await row(bank, "2026-11-02", -1500, "Ada Lovelace");
  const inn = await row(brk, "2026-11-03", 1500, "Ada Lovelace");
  const result = await netTransfers(scope);
  assert.equal(result.ownName, 0);
  assert.deepEqual([(await get(out)).isInternal, (await get(out)).internalReason], [false, null]);
  assert.equal((await get(inn)).internalReason, "netting");
});

test("AN OWN-NAME FLAG ON ONE SIDE IS NOT 'THE OTHER SIDE IS ALREADY INTERNAL' CORROBORATION", async () => {
  const { scope, account, row } = await world();
  const current = await account("Current", "bunq"), savings = await account("Savings", "ing");

  // Control: an adapter's flag on one leg does corroborate an amount-and-date match.
  const adapterOut = await row(current, "2026-08-02", -120, "Round-up", { internal: true, reason: "adapter" });
  await row(savings, "2026-08-02", 120, "Round-up");
  assert.equal((await findTransfers(scope)).netted.some((p) => p.outId === adapterOut), true);

  // The same shape with an own_name flag: the flag says the counterparty was the owner,
  // nothing about this partner, whose own text names neither the owner nor the bank.
  const ownOut = await row(current, "2026-09-02", -130, "Ada Lovelace", { internal: true, reason: "own_name" });
  const partner = await row(savings, "2026-09-02", 130, "Corner Shop Refund");
  const report = await findTransfers(scope);
  assert.equal(report.netted.some((p) => p.outId === ownOut), false);
  assert.equal(report.unconfirmed.some((p) => p.outId === ownOut && p.inId === partner), true);
});

test("reviewTransfers LISTS OWN-NAME LEGS AND DOES NOT CALL THEM MONEY GONE", async () => {
  const { scope, account, row } = await world();
  const bank = await account("Current", "bunq");
  const unmatched = await row(bank, "2026-10-02", -400, "Ada Lovelace");
  // A hand-categorised row that is internal for the own-name reason is a gap, not an orphan.
  const flagged = await row(bank, "2026-10-03", -410, "Ada Lovelace", { manual: true, internal: true, reason: "own_name" });
  // A hand-flagged outflow with no peer IS an orphan.
  const handFlagged = await row(bank, "2026-10-04", -420, "Somewhere Else Ltd", { manual: true, internal: true, reason: "manual" });

  const review = await reviewTransfers(sessionContext(scope));
  assert.deepEqual(review.orphans.map((o) => o.amount), [-420]);
  assert.deepEqual(review.ownName.map((l) => l.id).sort(), [unmatched].sort());
  assert.ok(![flagged, handFlagged].some((id) => review.ownName.some((l) => l.id === id)));
});
