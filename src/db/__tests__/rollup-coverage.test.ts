import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods, spendingReach } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   A MONTH THE SPENDING SOURCES DO NOT REACH IS A GAP IN THE DATA, AND SAYS SO.

   A bank's history can start later than a broker's, and the months before it then
   hold nothing but dividends. Every
   derived month was "partial" whatever its sources covered, so nothing downstream
   could tell "no bank imported" from "nothing spent" — and the months before the
   bank were averaged in as months of no spending.

   A closed month is FULL when every spending source (a bank or card, not a broker)
   has rows on both sides of it, or began before it and is still connected. Anything
   else is partial and the note names the source. A month no spending source reaches
   at all is flagged `noSpendingData`, so an average can leave it out. Invented
   names and figures.
--------------------------------------------------------------------------- */

async function world() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `cov-${randomUUID()}@example.invalid`, name: "Ada Byron Lovelace" });
  const account = async (label: string, institution: string, kind: string) =>
    (await scope.store.accounts.create({
      sourceKey: `cov-${label}-${randomUUID()}`, name: label, institution, kind, currency: "EUR",
    })).id;
  let seq = 0;
  const row = (accountId: string, date: string, amount: number, description: string, counterparty: string) =>
    scope.store.transactions.create({
      accountId, date, amount, currency: "EUR", description, counterparty, externalId: `cov-${seq++}`,
    });
  return { scope, account, row };
}

/** Bank rows in each of Mar–Jul 2025; a broker's dividends in each of Sep 2024–Feb 2025. */
async function bankStartsMidYear() {
  const w = await world();
  const bank = await w.account("Current", "bunq", "checking");
  const broker = await w.account("Depot", "degiro", "checking");
  for (const m of ["2024-09", "2024-10", "2024-11", "2024-12", "2025-01", "2025-02"]) {
    await w.row(broker, `${m}-10`, 8, "Dividend — Example Realty", "Example Realty");
  }
  for (const m of ["2025-03", "2025-04", "2025-05", "2025-06", "2025-07"]) {
    await w.row(bank, `${m}-12`, -60, "Groceries", "Example Grocer");
    await w.row(bank, `${m}-25`, 2000, "Salary", "Example Employer");
  }
  return w;
}

const byId = (periods: Awaited<ReturnType<typeof mergedPeriods>>, id: string) => {
  const p = periods.find((x) => x.id === id);
  assert.ok(p, `${id} is missing`);
  return p!;
};

test("A MONTH BEFORE THE ONLY BANK BEGAN HAS NO SPENDING DATA, and names the bank", async () => {
  const { scope } = await bankStartsMidYear();
  const jan = byId(await mergedPeriods(scope), "2025-01");
  assert.equal(jan.noSpendingData, true);
  assert.equal(jan.coverage, "partial");
  assert.match(jan.coverageNote ?? "", /bunq/i, "the note must name the source that does not reach the month");
});

test("THE MONTH THE BANK BEGAN IS PARTIAL BUT HAS DATA", async () => {
  const { scope } = await bankStartsMidYear();
  const mar = byId(await mergedPeriods(scope), "2025-03");
  assert.ok(!mar.noSpendingData);
  assert.equal(mar.coverage, "partial");
});

test("A CLOSED MONTH WITH ROWS ON BOTH SIDES OF EVERY SPENDING SOURCE IS FULL", async () => {
  const { scope } = await bankStartsMidYear();
  const periods = await mergedPeriods(scope);
  for (const id of ["2025-04", "2025-05", "2025-06"]) {
    const p = byId(periods, id);
    assert.equal(p.coverage, "full", id);
    assert.ok(!p.noSpendingData, id);
  }
});

test("THE LAST MONTH OF A SOURCE THAT IS NOT CONNECTED IS PARTIAL, and a connected one is full", async () => {
  const { scope } = await bankStartsMidYear();
  assert.equal(byId(await mergedPeriods(scope), "2025-07").coverage, "partial");
  await scope.store.connections.save("bunq", { status: "configured" });
  assert.equal(byId(await mergedPeriods(scope), "2025-07").coverage, "full");
});

test("A BANK CONNECTED THROUGH THE AGGREGATOR IS STILL CONNECTED: its last month is full", async () => {
  const { scope } = await bankStartsMidYear();
  await scope.store.connections.save("bunq", { status: "connected" }, "aggregator");
  const jul = byId(await mergedPeriods(scope), "2025-07");
  assert.equal(jul.coverage, "full", jul.coverageNote);
});

test("A READER WITH NO SPENDING SOURCE AT ALL HAS NO MONTH FLAGGED AS A GAP", async () => {
  const w = await world();
  const broker = await w.account("Depot", "degiro", "checking");
  await w.row(broker, "2025-02-10", 8, "Dividend — Example Realty", "Example Realty");
  const feb = byId(await mergedPeriods(w.scope), "2025-02");
  assert.ok(!feb.noSpendingData, "with no bank at all there is no source whose history could be short");
});

test("A MONTH LISTING ONLY A BROKER'S SPENDING IS NOT CALLED A MONTH WITH NO DATA, and stays uncovered", async () => {
  /* The broker's card purchase is real spending, and a trade's fee looks the same in the
     rows. Neither says what the bank spent, so neither makes the month a covered one. */
  const w = await bankStartsMidYear();
  const broker = await w.account("Broker", "traderepublic", "checking");
  await w.row(broker, "2025-01-02", -900, "Groceries", "Shop");
  await w.row(broker, "2025-02-02", -1, "Fee — Example Fund", "Trade Republic");
  const [periods, reaches] = [await mergedPeriods(w.scope), await spendingReach(w.scope)];
  for (const [id, listed] of [["2025-01", 900], ["2025-02", 1]] as const) {
    const p = byId(periods, id);
    assert.equal(p.lines.find((l) => l.bucket !== "invest")?.amount, listed, id);
    assert.doesNotMatch(p.coverageNote ?? "", /no bank|no spending|has data|averages/i, id);
    assert.match(p.coverageNote ?? "", /may be only part of this month: bunq/i, id);
    assert.equal(p.noSpendingData, true, id);
    assert.equal(reaches(id), false, id);
  }
});

test("A BROKER'S CARD PURCHASE REFUNDED IN FULL IS NOT CALLED NO CARD DATA", async () => {
  const w = await bankStartsMidYear();
  const broker = await w.account("Broker", "traderepublic", "checking");
  const category = await w.scope.store.categories.create({
    name: "Example Clothes", slug: `clothes-${randomUUID()}`, bucket: "variable",
  });
  for (const amount of [-50, 50]) {
    await w.scope.store.transactions.create({
      accountId: broker, date: "2025-01-02", amount, currency: "EUR", description: "Clothes", counterparty: "Shop",
      categoryId: category.id, externalId: `cov-refund-${amount}`,
    });
  }
  const note = byId(await mergedPeriods(w.scope), "2025-01").coverageNote ?? "";
  assert.match(note, /Refunds cover this month's spending.*No bank has data for this month/);
  assert.doesNotMatch(note, /card/i);
});
