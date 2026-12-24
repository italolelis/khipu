import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { sessionContext } from "@/services/operation";
import { replaceTransactionSplits } from "@/services/transactions";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";
import { budgetSummary } from "@/lib/categories";
import { addCost, addInstalment, addLoan, addLoanEvent, costProposals, createProperty, listProperties, markInstalmentPaid } from "@/lib/property";
import { acceptCostProposal } from "@/services/property";
import { createRule } from "@/services/rules";
import { ingestFetched } from "@/services/sources";
import { addLiquidation, createEmployer, createGrant } from "@/lib/equity-records";

/* ---------------------------------------------------------------------------
   A REFUND NEITHER ERASES A MONTH NOR STANDS IN FOR ONE.

   FOUND IN REVIEW, both from letting a refund net below zero before it is dropped.

   ONE, A HAND-RECONSTRUCTED MONTH. The reconstruction is retired once every source
   it covers is imported. A Category's negative total counted as "imported", so one
   refund from a partly imported bank retired it, and nothing was left to show in
   its place: the month went. Only money spent, a trade, or a row with no rate says
   a source's month is here.

   AND ONLY A DEBIT SAYS SO, NOT A ROW'S NAME OR ITS MISSING RATE. A refund in a currency no
   rate is quoted for is short in the count that discloses it, but it is not money spent, so
   it proves nothing. A Category the reader named like the synthetic trade row is spending
   like any other: only a row with a `day` is a trade.

   TWO, A MONTH WITH NOTHING BUT REFUNDS has no spending line and no income, so it
   fell out of the list as a month in which nothing happened. It stays, and says why
   it lists nothing. A month whose only row is a zero is not that: nothing was refunded,
   so it says nothing and is absent, as on `main`.

   THREE, A REFUND FILED IN PARTS. Splitting a credit clears the parent's own Category and
   files each part under its own. The spending read already netted the parts as refunds
   while the four income reads still saw an unfiled credit over the floor, so the same
   money was income AND a smaller spend, and as income it retired a reconstructed month.
   The income reads now take a split credit by its parts, each judged as a whole credit is, with
   ONE RULE shared by the four income reads and the two spend reads: THE PARTS ARE USED ONLY
   WHILE THEY STILL ADD UP TO THEIR PARENT. The importer can change the parent afterwards (a
   corrected amount, a credit that turns out to be a debit) and leave the parts alone; then the
   row is the parent, as an unsplit one is, on both sides, so nothing is earnings on one and a
   refund on the other. And THE INCOME FLOOR IS THE RECEIPT'S: Budget keeps every filed income
   part of an above-floor receipt, whatever size the parts are. An excluded broker deposit is
   still one deposit when it is split.

   FOUR, THE ROW SHAPE IS A CONTRACT. `rollup.ts` reads two columns the `MonthlySpend` type does
   not name, `unconvertedDebits` and `refunds`. An adapter that left one off would read as 0, which
   changes figures without an error, so both adapters are pinned to return them.
--------------------------------------------------------------------------- */

const MONTH = "2024-06";

async function world() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `refund-months-${randomUUID()}@example.invalid` });
  const account = (await scope.store.accounts.create({
    sourceKey: `rm-${randomUUID()}`, name: "Current", institution: "ing", kind: "checking", currency: "EUR",
  })).id;
  const insurance = (await scope.store.categories.create({
    name: "Insurance", slug: `rm-insurance-${randomUUID()}`, bucket: "fixed",
  })).id;
  let seq = 0;
  const row = (amount: number, over: Record<string, unknown> = {}) => scope.store.transactions.create({
    accountId: account, date: `${MONTH}-12`, amount, currency: "EUR",
    description: "Insurer", counterparty: "Insurer", externalId: `rm-${seq++}`, categoryId: insurance, ...over,
  });
  /* A Category the reader named, to file a row under. */
  const named = async (name: string) => (await scope.store.categories.create({
    name, slug: `rm-${randomUUID()}`, bucket: "fixed",
  })).id;
  const reconstruct = () => scope.store.periods.create(
    { key: MONTH, label: "June", netIncome: 2000, source: "manual", coversSources: "ing" },
    [{ category: "Insurance", bucket: "fixed", amount: 100 }],
  );
  const month = async () => (await mergedPeriods(scope)).find((p) => p.id === MONTH);
  return { scope, row, named, reconstruct, month, insurance, accountId: account };
}

/** Claim a whole transaction through each of the four things that can: the view's own unsplit match. */
async function claimWhole(scope: ReturnType<typeof scopeFor>, claimer: string, transactionId: number) {
  if (claimer === "a liquidation") {
    const employerId = await createEmployer(scope, { name: "Synthetic employer" });
    const grantId = await createGrant(scope, {
      employerId, kind: "vsop", units: 10, grantedOn: "2020-01-01", currency: "EUR", strike: 1,
      vesting: { start: "2020-01-01", cliffMonths: 0, totalMonths: 12, intervalMonths: 12 },
    });
    await addLiquidation(scope, { grantId, units: 1, currency: "EUR", receivedOn: `${MONTH}-12`, transactionId });
    return;
  }
  const propertyId = await createProperty(scope, {
    name: "Synthetic property", countryCode: "DE", purchasePrice: 10000, contractDate: `${MONTH}-10`,
  });
  if (claimer === "a property cost") {
    await addCost(scope, { propertyId, kind: "notary", amount: 700, paidOn: `${MONTH}-12`, transactionId });
  } else if (claimer === "a paid instalment") {
    const id = await addInstalment(scope, { propertyId, kind: "deposit", dueOn: `${MONTH}-12`, baseAmount: 700 });
    await markInstalmentPaid(scope, id, { paidOn: `${MONTH}-12`, paidAmount: 700, transactionId });
  } else {
    const loanId = await addLoan(scope, {
      propertyId, name: "Synthetic loan", principal: 5000, annualRate: 0.03, method: "annuity",
    });
    await addLoanEvent(scope, { loanId, kind: "overpayment", date: `${MONTH}-12`, amount: 700, transactionId });
  }
}

for (const [name, amounts] of [
  ["a refund", [40]],
  ["a refund over the income floor", [700]],
  ["a charge and a larger refund", [-30, 50]],
] as const) {
  test(`a reconstructed month stays when all that was imported is ${name}`, async () => {
    const w = await world();
    await w.reconstruct();
    for (const amount of amounts) await w.row(amount);
    const p = await w.month();
    assert.ok(p, "the reconstructed month vanished");
    assert.equal(p.netIncome, 2000);
    assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Insurance", 100]]);
    assert.match(p.coverageNote ?? "", /reconstructed/);
  });
}

const TRADE_LABEL = "Investments, net of sales";

/* T4-S1, round 2: the two refunds that still retired the month. */
test("a reconstructed month stays when all that was imported is a refund in a currency with no rate", async () => {
  const w = await world();
  await w.reconstruct();
  await w.row(40, { currency: "XTS" });
  const p = await w.month();
  assert.ok(p, "the reconstructed month vanished");
  assert.equal(p.netIncome, 2000);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Insurance", 100]]);
  assert.match(p.coverageNote ?? "", /reconstructed/);
});

test("a refund filed under a Category named like the trade row is no trade, and keeps the month", async () => {
  const w = await world();
  await w.reconstruct();
  await w.row(40, { categoryId: await w.named(TRADE_LABEL) });
  const p = await w.month();
  assert.ok(p, "the reconstructed month vanished");
  assert.equal(p.netIncome, 2000);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Insurance", 100]]);
  assert.equal(p.netSales, undefined, "a bank refund was reported as net sales");
});

test("a charge filed under that Category is spending, not a trade", async () => {
  const w = await world();
  await w.row(-30, { categoryId: await w.named(TRADE_LABEL) });
  const p = await w.month();
  assert.ok(p, "the month is missing");
  /* The reader's own bucket, not the `invest` a trade row carries. */
  assert.deepEqual(p.lines?.map((l) => [l.category, l.bucket, l.amount]), [[TRADE_LABEL, "fixed", 30]]);
  assert.equal(p.netSales, undefined);
});

test("a month holding only a refund in a currency with no rate is listed, and still says it is short", async () => {
  const w = await world();
  await w.row(40, { currency: "XTS" });
  const p = await w.month();
  assert.ok(p, "the month vanished");
  assert.match(p.coverageNote ?? "", /no published rate/);
});

for (const [name, over] of [
  ["a charge", {}],
  /* A SALE, so that only its being a trade can count it: a buy is money spent anyway. */
  ["a sale", { amount: 30, movement: "trade", securityId: "XX0000000001", quantity: -1, categoryId: null }],
  ["a charge in a currency with no rate", { currency: "XTS" }],
] as const) {
  test(`${name} still says the source's month is imported`, async () => {
    const w = await world();
    await w.reconstruct();
    await w.row(-30, over);
    const p = await w.month();
    assert.ok(p, "the month is missing");
    assert.match(p.coverageNote ?? "", /is now imported/);
    assert.equal(p.netIncome, 0, "the reconstruction was not retired");
  });
}

for (const [name, amounts] of [
  ["a refund", [40]],
  ["a refund over the income floor", [700]],
  ["a charge refunded in full", [-40, 40]],
] as const) {
  test(`a month holding only ${name} is listed, and says why it lists no spending`, async () => {
    const w = await world();
    for (const amount of amounts) await w.row(amount);
    const p = await w.month();
    assert.ok(p, "the month vanished");
    assert.equal(p.netIncome, 0);
    assert.deepEqual(p.lines, []);
    assert.match(p.coverageNote ?? "", /Refunds cover this month's spending/);
  });
}

/* T4-S3: a zero is not a refund. */
test("a month whose only row is a zero is absent and claims no refund, as on main", async () => {
  const w = await world();
  await w.row(0);
  assert.equal(await w.month(), undefined);
});

test("a zero does not retire a reconstructed month either", async () => {
  const w = await world();
  await w.reconstruct();
  await w.row(0);
  const p = await w.month();
  assert.ok(p, "the reconstructed month vanished");
  assert.equal(p.netIncome, 2000);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Insurance", 100]]);
  assert.doesNotMatch(p.coverageNote ?? "", /Refunds cover/);
});

/* T4-S1, round 3: a receipt split into parts. */
async function receipt(w: Awaited<ReturnType<typeof world>>, amount: number, parts: [number, string | null][]) {
  const credit = await w.row(amount, { categoryId: null, description: "Refund on two bills", counterparty: "Shop" });
  await replaceTransactionSplits(sessionContext(w.scope), {
    id: credit.id, parts: parts.map(([part, categoryId]) => ({ amount: part, categoryId })),
  });
  assert.equal((await w.scope.store.transactions.find(credit.id))?.categoryId, null, "splitting clears the parent's Category");
}

/** One figure per read that answers "how much was earned", for the month. */
async function earned(w: Awaited<ReturnType<typeof world>>) {
  const r = w.scope.store.reports;
  const sum = (rows: { month: string; total: number | null }[]) =>
    Math.round(rows.filter((x) => x.month === MONTH).reduce((n, x) => n + (x.total ?? 0), 0) * 100) / 100;
  const a = ["EUR", 500, INVESTMENT_INSTITUTION_LIST] as const;
  return {
    monthlyIncome: sum(await r.monthlyIncome(...a)),
    incomeMonths: sum(await r.incomeMonths(...a)),
    payers: sum(await r.monthlyPayers(...a)),
    streams: sum(await r.monthlyIncomeStreams(...a)),
  };
}
const all = (n: number) => ({ monthlyIncome: n, incomeMonths: n, payers: n, streams: n });

test("a receipt split entirely into spending Categories is no income, and each refund nets once", async () => {
  const w = await world();
  const repair = await w.named("Repair");
  await w.row(-800);
  await w.row(-200, { categoryId: repair });
  await receipt(w, 700, [[600, w.insurance], [100, repair]]);
  assert.deepEqual(await earned(w), all(0), "the receipt counted as earnings as well");
  const p = await w.month();
  assert.ok(p);
  assert.equal(p.netIncome, 0);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]).sort(), [["Insurance", 200], ["Repair", 100]]);
  const spent = (await w.scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST))
    .filter((r) => r.month === MONTH).reduce((n, r) => n + r.spent, 0);
  assert.equal(spent, 300, "Budget's read of the same month");
});

test("a reconstructed month stays when all that was imported is a receipt split into refunds", async () => {
  const w = await world();
  await w.reconstruct();
  await receipt(w, 700, [[600, w.insurance], [100, await w.named("Repair")]]);
  const p = await w.month();
  assert.ok(p, "the reconstructed month vanished");
  assert.equal(p.netIncome, 2000);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Insurance", 100]]);
  assert.match(p.coverageNote ?? "", /reconstructed/);
});

test("a receipt split between earnings and a refund keeps the earnings and nets the refund", async () => {
  const w = await world();
  const salary = (await w.scope.store.categories.create({
    name: "Side income", slug: `rm-${randomUUID()}`, bucket: "income",
  })).id;
  await w.row(-800);
  /* The earnings part clears the income floor, which `incomeMonths` applies to every credit (it has no Category exemption). */
  await receipt(w, 1500, [[900, salary], [600, w.insurance]]);
  assert.deepEqual(await earned(w), all(900));
  const p = await w.month();
  assert.ok(p);
  assert.equal(p.netIncome, 900);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Insurance", 200]]);
});

test("an unfiled part of a receipt is judged by the floor of the whole receipt", async () => {
  const w = await world();
  await w.row(-800);
  await receipt(w, 750, [[700, null], [50, w.insurance]]);
  assert.deepEqual(await earned(w), all(700));
  const p = await w.month();
  assert.ok(p);
  assert.equal(p.netIncome, 700);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Insurance", 750]]);
});

test("the spend read hands the rollup both counts it relies on, as integers, on every adapter", async () => {
  const w = await world();
  await w.row(-30, { currency: "XTS", categoryId: await w.named("Foreign") });          /* a debit with no rate */
  await w.row(40, { currency: "XTS", categoryId: await w.named("Foreign refund") });    /* a refund with no rate */
  await w.row(-10);                                                                      /* a plain charge */
  await w.row(5);                                                                        /* and a plain refund, same Category */
  await w.row(-60, { categoryId: null, movement: "trade", securityId: "XX0000000002", quantity: 1 });
  const rows = await w.scope.store.reports.monthlySpend("EUR", INVESTMENT_INSTITUTION_LIST);
  const got = rows.map((r: (typeof rows)[number] & { unconvertedDebits?: unknown; refunds?: unknown }) =>
    [r.category, r.day != null, r.unconvertedDebits, r.refunds]);
  for (const [category, , debits, refunds] of got) {
    assert.ok(Number.isInteger(debits) && Number.isInteger(refunds), `${category}: a count is missing or not an integer`);
  }
  assert.deepEqual(got.sort((a, b) => String(a[0]).localeCompare(String(b[0]))), [
    ["Foreign", false, 1, 0],
    ["Foreign refund", false, 0, 1],
    ["Insurance", false, 0, 1],
    ["Investments, net of sales", true, 0, 0],
  ]);
});

/* T4-S4: the floor is the receipt's, not the part's. */
const budgetOf = async (w: Awaited<ReturnType<typeof world>>) => {
  const b = await budgetSummary(w.scope);
  return [b.observedIncome, b.incomeMonths];
};
const incomeCategory = async (w: Awaited<ReturnType<typeof world>>, name: string) =>
  (await w.scope.store.categories.create({ name, slug: `rm-${randomUUID()}`, bucket: "income" })).id;

test("a receipt filed in two income parts below the floor still gives Budget its income", async () => {
  const w = await world();
  const fee = await incomeCategory(w, "Fee");
  const commission = await incomeCategory(w, "Commission");
  await receipt(w, 600, [[300, fee], [300, commission]]);
  assert.deepEqual(await earned(w), all(600));
  assert.deepEqual(await budgetOf(w), [600, 1], "Budget lost an income it read before the split");
});

test("a mixed receipt keeps its filed income in Budget and only reduces spending with the refund", async () => {
  const w = await world();
  const fee = await incomeCategory(w, "Fee");
  await w.row(-800);
  await receipt(w, 1000, [[400, fee], [600, w.insurance]]);
  assert.deepEqual(await earned(w), all(400));
  assert.deepEqual(await budgetOf(w), [400, 1]);
  const p = await w.month();
  assert.ok(p);
  assert.equal(p.netIncome, 400);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Insurance", 200]]);
});

test("an unfiled receipt keeps today's floor, whole or in parts", async () => {
  const w = await world();
  await receipt(w, 300, [[150, null], [150, null]]);
  await w.row(300, { categoryId: null, description: "Unsplit credit", counterparty: "Shop" });
  assert.deepEqual(await earned(w), all(0));
  assert.deepEqual(await budgetOf(w), [0, 0]);
});

/* T4-S5: the importer can change a parent whose parts were valid when saved. */
async function reimport(
  w: Awaited<ReturnType<typeof world>>, id: number, externalId: string, amount: number, date = `${MONTH}-12`,
) {
  const done = await w.scope.store.transactions.upsert({
    accountId: w.accountId, externalId, date, amount, currency: "EUR", description: "Refund on two bills",
  });
  assert.equal(done.inserted, false);
  assert.equal(done.transaction.id, id);
  assert.equal((await w.scope.store.transactions.find(id))?.amount, amount);
}
async function splitCredit(w: Awaited<ReturnType<typeof world>>, amount: number, parts: [number, string | null][]) {
  const externalId = `rm-split-${randomUUID()}`;
  const credit = await w.row(amount, { categoryId: null, description: "Refund on two bills", externalId });
  await replaceTransactionSplits(sessionContext(w.scope), {
    id: credit.id, parts: parts.map(([part, categoryId]) => ({ amount: part, categoryId })),
  });
  return { id: credit.id, externalId };
}

test("a parent the importer corrects upwards is read as the parent, not as its stale parts", async () => {
  const w = await world();
  const fee = await incomeCategory(w, "Fee");
  const commission = await incomeCategory(w, "Commission");
  const { id, externalId } = await splitCredit(w, 1200, [[600, fee], [600, commission]]);
  assert.deepEqual(await earned(w), all(1200));
  await reimport(w, id, externalId, 1500);
  assert.deepEqual((await w.scope.store.splits.list(id)).map((r) => r.amount), [600, 600], "the parts are left as they were");
  assert.deepEqual(await earned(w), all(1500), "stale parts were read");
});

test("a parent the importer turns into a debit is no income, and counts as spending once", async () => {
  const w = await world();
  const fee = await incomeCategory(w, "Fee");
  const commission = await incomeCategory(w, "Commission");
  const { id, externalId } = await splitCredit(w, 1200, [[600, fee], [600, commission]]);
  await reimport(w, id, externalId, -1200);
  assert.deepEqual(await earned(w), all(0), "a debit was counted as income");
  const p = await w.month();
  assert.ok(p);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Uncategorised", 1200]]);
});

test("a refund split that goes stale is neither netted as a refund nor counted twice", async () => {
  const w = await world();
  const repair = await w.named("Repair");
  await w.row(-800);
  const { id, externalId } = await splitCredit(w, 700, [[600, w.insurance], [100, repair]]);
  await reimport(w, id, externalId, 800);
  /* The receipt is now an unfiled credit over the floor, exactly as `main` reads one: earnings, and no refund. */
  assert.deepEqual(await earned(w), all(800));
  const p = await w.month();
  assert.ok(p);
  assert.equal(p.netIncome, 800);
  assert.deepEqual(p.lines?.map((l) => [l.category, l.amount]), [["Insurance", 800]]);
  const spent = (await w.scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST))
    .filter((r) => r.month === MONTH).reduce((n, r) => n + r.spent, 0);
  assert.equal(spent, 800, "Budget's spend read agrees");
});

/* T4-S6: one deposit, however many parts. */
test("one excluded broker deposit is still one when it is split", async () => {
  const w = await world();
  const fee = await incomeCategory(w, "Fee");
  await w.row(900, { categoryId: fee });
  const depot = (await w.scope.store.accounts.create({
    sourceKey: `rm-${randomUUID()}`, name: "Depot", institution: "degiro", kind: "brokerage", currency: "EUR",
  })).id;
  const deposit = await w.row(600, { accountId: depot, categoryId: null, description: "Deposit from bank" });
  const deposits = async () => (await w.scope.store.reports.monthlyIncome("EUR", 500, INVESTMENT_INSTITUTION_LIST))
    .filter((r) => r.month === MONTH).reduce((n, r) => n + (r.brokerDeposits ?? 0), 0);
  assert.equal(await deposits(), 1);
  await replaceTransactionSplits(sessionContext(w.scope), {
    id: deposit.id, parts: [{ amount: 300, categoryId: null }, { amount: 300, categoryId: null }],
  });
  assert.equal(await deposits(), 1, "the parts were counted as separate deposits");
  assert.match((await w.month())?.coverageNote ?? "", /Broker deposits without a bank leg: 1/);
});

test("parts the app accepted to the cent are read by their parts, not as stale", async () => {
  const w = await world();
  await w.row(-800);
  /* Each part rounds to the cent before they are added, so these save against 700.00; their raw sum does not. */
  await receipt(w, 700, [[600.004, w.insurance], [100.004, w.insurance]]);
  assert.deepEqual(await earned(w), all(0), "a split the app saved was read as an unsplit credit");
  const p = await w.month();
  assert.ok(p);
  assert.equal(Math.round(p.lines?.[0]?.amount ?? 0), 100);
});

/* Skeptic r5's five probes. */
test("r5: a receipt exactly at the income floor stays eligible for all its parts", async () => {
  const w = await world();
  const externalId = randomUUID();
  const credit = await w.row(500, { categoryId: null, description: "Contract fee", externalId });
  assert.deepEqual(await earned(w), all(500));
  assert.deepEqual(await budgetOf(w), [500, 1]);
  await replaceTransactionSplits(sessionContext(w.scope), {
    id: credit.id, parts: [{ amount: 100.03, categoryId: null }, { amount: 399.97, categoryId: null }],
  });
  assert.deepEqual({ reports: await earned(w), budget: await budgetOf(w) },
    { reports: all(500), budget: [500, 1] });
});

test("r5: an accepted positive half-cent refund split does not retire a reconstruction", async () => {
  const w = await world();
  await w.reconstruct();
  await receipt(w, 700, [[600.125, w.insurance], [99.87, w.insurance]]);
  const p = await w.month();
  assert.deepEqual({ reports: await earned(w), retained: p?.netIncome, spending: p?.lines?.[0]?.amount },
    { reports: all(0), retained: 2000, spending: 100 });
});

test("r5: an accepted negative half-cent split keeps its spending categories", async () => {
  const w = await world();
  const repairs = await w.named("Repairs");
  await receipt(w, -700, [[-600.375, w.insurance], [-99.63, repairs]]);
  const category = await w.scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST);
  const spend = (await w.month())?.lines;
  assert.deepEqual([spend?.map(v => v.category).sort(), category.map(v => v.categoryId).sort()],
    [["Insurance", "Repairs"], [w.insurance, repairs].sort()]);
});

test("r5: a split into spending categories still counts one excluded broker deposit", async () => {
  const w = await world();
  const fee = await incomeCategory(w, "Fee");
  await w.row(900, { categoryId: fee });
  const depot = (await w.scope.store.accounts.create({
    sourceKey: randomUUID(), name: "Synthetic depot", institution: "degiro", kind: "brokerage", currency: "EUR",
  })).id;
  const deposit = await w.row(600, { accountId: depot, categoryId: null, description: "Deposit from bank" });
  const count = async () => (await w.scope.store.reports.monthlyIncome("EUR", 500, INVESTMENT_INSTITUTION_LIST))
    .filter(r => r.month === MONTH).reduce((n, r) => n + (r.brokerDeposits ?? 0), 0);
  assert.equal(await count(), 1);
  await replaceTransactionSplits(sessionContext(w.scope), {
    id: deposit.id, parts: [{ amount: 300, categoryId: w.insurance }, { amount: 300, categoryId: await w.named("Repairs") }],
  });
  const p = await w.month();
  assert.deepEqual({ count: await count(), notice: /Broker deposits without a bank leg: 1/.test(p?.coverageNote ?? ""), income: p?.netIncome },
    { count: 1, notice: true, income: 900 });
});

test("r5: correcting a split payment preserves a whole-transaction property claim", async () => {
  const w = await world();
  await w.row(-100);
  const expense = await splitCredit(w, -700, [[-600, w.insurance], [-100, await w.named("Repairs")]]);
  const propertyId = await createProperty(w.scope, {
    name: "Synthetic property", countryCode: "DE", purchasePrice: 10000, contractDate: `${MONTH}-10`,
  });
  await addCost(w.scope, { propertyId, kind: "notary", amount: 700, paidOn: `${MONTH}-12`, transactionId: expense.id });
  assert.deepEqual((await w.month())?.lines?.map(l => [l.category, l.amount]), [["Insurance", 100]]);
  await reimport(w, expense.id, expense.externalId, -800);
  assert.deepEqual((await w.month())?.lines?.map(l => [l.category, l.amount]), [["Insurance", 100]]);
});

/* T4-S1 and T4-S5: "adds up" is the writer's own cent rule, on both adapters. The cases are generated, not picked:
   eighths of a euro are exact doubles, so `.125` and `.625` are real half-cent ties in both signs. The writer must
   accept each split; the reads must then take the parts exactly when `Math.round` still balances them against the
   parent, including after the importer has moved the parent. Each case has a month of its own. */
test("every split the app accepts is read by its parts, and only a parent that no longer balances is not", async () => {
  const w = await world();
  const repairs = await w.named("Repairs");
  const cents = (n: number) => Math.round(n * 100);
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const part = () => [
    () => (800 + rand(4000)) / 8,            /* eighths: exact, half of them a tie */
    () => (10000 + rand(50000)) / 100,       /* whole cents */
    () => (100000 + rand(500000)) / 1000,    /* a tenth of a cent */
  ][rand(3)]!();
  const cases: { month: string; sign: 1 | -1; parent: number; parts: number[] }[] = [];
  let ties = 0;
  for (let i = 0; i < 160; i++) {
    const sign = i % 2 ? 1 : -1;
    const parts = Array.from({ length: 2 + rand(2) }, () => sign * part());
    ties += parts.filter((p) => Math.abs((p * 100) % 1) === 0.5).length;
    const total = parts.reduce((n, p) => n + cents(p), 0);
    const month = `${1990 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
    const externalId = `rm-gen-${i}`;
    const row = await w.row(total / 100, { date: `${month}-12`, categoryId: null, externalId });
    await replaceTransactionSplits(sessionContext(w.scope), {
      id: row.id, parts: parts.map((amount, k) => ({ amount, categoryId: k ? repairs : w.insurance })),
    });
    /* A third keep the parent, a third have it moved by whole cents, a third by less than one. */
    let parent = total / 100;
    if (i % 3) {
      parent += (i % 3 === 1 ? [-0.01, 0.01] : [-0.005, 0.005, -0.004, 0.004, -0.00501, 0.00501])[rand(i % 3 === 1 ? 2 : 6)]!;
      await reimport(w, row.id, externalId, parent, `${month}-12`);
    }
    cases.push({ month, sign, parent, parts });
  }
  assert.ok(ties > 60, `only ${ties} half-cent ties were generated`);

  const a = ["EUR", 500, INVESTMENT_INSTITUTION_LIST] as const;
  const r = w.scope.store.reports;
  const spendLines = await r.monthlySpend("EUR", INVESTMENT_INSTITUTION_LIST);
  const budgetLines = await r.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST);
  const income = [await r.monthlyIncome(...a), await r.incomeMonths(...a), await r.monthlyPayers(...a),
    await r.monthlyIncomeStreams(...a)] as { month: string; total: number | null }[][];

  const wrong: unknown[] = [];
  let agreeing = 0, stale = 0;
  for (const c of cases) {
    const balances = c.parts.reduce((n, p) => n + cents(p), 0) === cents(c.parent);
    if (balances) agreeing++;
    else stale++;
    const names = spendLines.filter((x) => x.month === c.month).map((x) => x.category).sort();
    const filed = budgetLines.filter((x) => x.month === c.month).length;
    const earnedBy = income.map((rows) => rows.filter((x) => x.month === c.month).reduce((n, x) => n + (x.total ?? 0), 0));
    /* By its parts: two Categories, charges in both spend reads and refunds netted (Budget drops a Category that
       nets below zero), and nothing earned. By its parent: unfiled, so a debit is
       Uncategorised and absent from Budget, and a credit over the floor is earnings in all four income reads. */
    const want = balances
      ? { names: ["Insurance", "Repairs"], filed: c.sign < 0 ? 2 : 0, earned: [0, 0, 0, 0] }
      : c.sign < 0
        ? { names: ["Uncategorised"], filed: 0, earned: [0, 0, 0, 0] }
        : { names: [] as string[], filed: 0, earned: Array(4).fill(c.parent >= 500 ? Math.round(c.parent * 100) : 0) };
    const got = { names, filed, earned: earnedBy.map((n) => Math.round(n * 100)) };
    if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push({ ...c, balances, got });
  }
  assert.deepEqual(wrong.slice(0, 3), [], `${wrong.length} of ${cases.length} splits were read the wrong way`);
  assert.ok(agreeing > 50 && stale > 30, `${agreeing} balancing and ${stale} stale cases`);
});

/* T4-S5: a stale parent is read as an unsplit row, and an unsplit row can be claimed or filed. */
for (const claimer of ["a property cost", "a paid instalment", "a loan event", "a liquidation"] as const) {
  test(`a stale split payment claimed whole by ${claimer} stays out of both spending reads`, async () => {
    const w = await world();
    await w.row(-100);
    const repairs = await w.named("Repairs");
    const { id, externalId } = await splitCredit(w, -700, [[-600, w.insurance], [-100, repairs]]);
    await claimWhole(w.scope, claimer, id);
    await reimport(w, id, externalId, -800);
    /* The rule sweep can file the parent again, which is what brings it within Budget's reach. */
    await w.scope.store.transactions.applyCategories([{ id, categoryId: repairs, ruleId: null }]);
    assert.deepEqual((await w.month())?.lines?.map((l) => [l.category, l.amount]), [["Insurance", 100]]);
    const budget = await w.scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST);
    assert.deepEqual(budget.map((r) => r.categoryId), [w.insurance]);
  });
}

test("a stale split payment that has its Category back counts under it in both spending reads", async () => {
  const w = await world();
  const repairs = await w.named("Repairs");
  const { id, externalId } = await splitCredit(w, -700, [[-600, w.insurance], [-100, w.insurance]]);
  await reimport(w, id, externalId, -800);
  await w.scope.store.transactions.applyCategories([{ id, categoryId: repairs, ruleId: null }]);
  assert.deepEqual((await w.month())?.lines?.map((l) => [l.category, l.amount]), [["Repairs", 800]]);
  const budget = await w.scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST);
  assert.deepEqual(budget.map((r) => [r.categoryId, r.spent]), [[repairs, 800]]);
});

/** Budget's spend read for the month, by Category name. */
const budgetRows = async (w: Awaited<ReturnType<typeof world>>) =>
  (await w.scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST))
    .filter((r) => r.month === MONTH).map((r) => [r.name, r.spent]);

/* T4-S7: a recorded property cost stays out of ordinary spending after the bank corrects the payment it was split from.
   Both spending reads keep the saved parts; what the correction added is left unallocated. */
test("a same-key bank correction does not put recorded property costs back in ordinary spending", async () => {
  const w = await world();
  const ctx = sessionContext(w.scope);
  const fees = await w.named("Fees");
  const repairs = await w.named("Repairs");
  const propertyId = await createProperty(w.scope, {
    name: "Synthetic property", countryCode: "DE", purchasePrice: 10000, contractDate: `${MONTH}-10`,
  });
  const load = (amount: number) => ingestFetched(ctx, { sourceId: "bunq", result: {
    accounts: [{ externalId: "101", name: "Synthetic cash", kind: "checking", currency: "EUR" }],
    transactions: [{
      externalId: "102", accountExternalId: "101", date: `${MONTH}-12`, amount, currency: "EUR",
      description: "NOTAR KAUFVERTRAG UND GRUNDSCHULD",
    }],
    holdings: [], warnings: [],
  } });
  assert.equal((await load(-700)).inserted, 1);
  const id = (await w.scope.store.transactions.list())[0]!.id;
  await replaceTransactionSplits(ctx, {
    id, parts: [{ amount: -600, categoryId: fees }, { amount: -100, categoryId: repairs }],
  });
  const proposal = (await costProposals(w.scope, propertyId)).find((p) => p.amount === 600);
  assert.ok(proposal?.splitId);
  await acceptCostProposal(ctx, { propertyId, key: proposal.key, kind: "notary" });

  const snapshot = async () => ({
    cashflow: (await w.month())?.lines?.map((l) => [l.category, l.amount]),
    budget: await budgetRows(w),
    property: (await listProperties(w.scope)).find((p) => p.id === propertyId)!.costs.map((c) => c.amount),
  });
  const expected = { cashflow: [["Repairs", 100]], budget: [["Repairs", 100]], property: [600] };
  assert.deepEqual(await snapshot(), expected);

  assert.equal((await load(-800)).existing, 1);
  assert.equal((await w.scope.store.transactions.find(id))?.amount, -800);
  assert.deepEqual(await snapshot(), expected);
  await createRule(ctx, {
    pattern: "NOTAR KAUFVERTRAG", categoryId: repairs, priority: 10, marksInternal: false, matchField: "description",
  });
  assert.equal((await w.scope.store.transactions.find(id))?.categoryId, repairs, "the rule did not file the parent again");
  assert.deepEqual(await snapshot(), expected);
});

test("a cost that names only the part keeps the parts too", async () => {
  const w = await world();
  const repairs = await w.named("Repairs");
  const { id, externalId } = await splitCredit(w, -700, [[-600, w.insurance], [-100, repairs]]);
  const propertyId = await createProperty(w.scope, {
    name: "Synthetic property", countryCode: "DE", purchasePrice: 10000, contractDate: `${MONTH}-10`,
  });
  const splitId = (await w.scope.store.splits.list(id))[0]!.id;
  await addCost(w.scope, { propertyId, kind: "notary", amount: 600, paidOn: `${MONTH}-12`, splitId });
  await reimport(w, id, externalId, -800);
  assert.deepEqual((await w.month())?.lines?.map((l) => [l.category, l.amount]), [["Repairs", 100]]);
  assert.deepEqual(await budgetRows(w), [["Repairs", 100]]);
});

/* The exception is for a payment split into payments only: once the bank turns the sign, the parent is read. */
for (const [name, before, after, income, lines] of [
  ["a payment the bank turns into a receipt", -700, 800, 800, []],
  ["a receipt the bank turns into a payment", 700, -800, 0, [["Repairs", 800]]],
] as const) {
  test(`${name} is read as the parent, whatever claimed a part`, async () => {
    const w = await world();
    const repairs = await w.named("Repairs");
    const sign = Math.sign(before);
    const { id, externalId } = await splitCredit(w, before, [[600 * sign, w.insurance], [100 * sign, repairs]]);
    const propertyId = await createProperty(w.scope, {
      name: "Synthetic property", countryCode: "DE", purchasePrice: 10000, contractDate: `${MONTH}-10`,
    });
    const splitId = (await w.scope.store.splits.list(id))[0]!.id;
    await addCost(w.scope, { propertyId, kind: "notary", amount: 600, paidOn: `${MONTH}-12`, transactionId: id, splitId });
    await reimport(w, id, externalId, after);
    /* As a payment it can be filed again, which is what brings it within Budget's reach. */
    if (after < 0) await w.scope.store.transactions.applyCategories([{ id, categoryId: repairs, ruleId: null }]);
    assert.deepEqual(await earned(w), all(income));
    assert.deepEqual((await w.month())?.lines?.map((l) => [l.category, l.amount]), lines);
    assert.deepEqual(await budgetRows(w), lines);
  });
}

test("an unfiled card payment cannot refund spending at another institution", async () => {
  const w = await world();
  const card = await w.scope.store.accounts.create({
    sourceKey: randomUUID(), name: "Card", institution: "amex", kind: "credit", currency: "EUR",
  });
  await w.row(1000, { accountId: card.id, categoryId: null, description: "Payment received" });
  assert.doesNotMatch((await w.month())?.coverageNote ?? "", /Refunds cover/);
  await w.row(-400, { categoryId: null });
  assert.equal((await w.month())?.lines[0]?.amount, 400);
});
