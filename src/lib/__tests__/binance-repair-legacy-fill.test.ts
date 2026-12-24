import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { globalScope, scopeFor, transact, type Scope } from "@/lib/scope";
import { repairBinanceImportOf } from "@/lib/binance-repair";
import { mapBinance } from "@/lib/sources/binance/map";
import { repairBinanceImport } from "@/services/prices";
import { systemContext } from "@/services/operation";
import { lotsFor } from "@/lib/performance";
import { setSplits, getSplits } from "@/db/allocations";
import { mergedPeriods } from "@/db/rollup";
import { ingest } from "@/lib/sources/importer";

/* ---------------------------------------------------------------------------
   A FILL THE OLD MAPPER BOOKED AS A COIN, AND THE RE-SYNC THAT BOOKS IT AGAIN.

   Found in review. A fiat-for-stablecoin trade (BRL against USDT) used to be stored as two
   rows in the reporting-currency account: the fiat as a coin (`coin:BRL`) and the stablecoin
   leg (`<id>-stable`). The mapper now books ONE row, the stablecoin, in the fiat's own
   account under the trade's id. Import dedups on (account, external id), so a re-sync
   inserted the new row beside the old pair and the lot ledger saw the USDT acquired twice.

   Every case here compares the repaired row with what `mapBinance` produces TODAY for the
   same trade, so the test fails if the two ever disagree on identity or on a figure.
   The old rows are written by hand, because the old mapper no longer exists to run.

   A fresh user and fresh coin keys per file: `securities` is shared by every file.
--------------------------------------------------------------------------- */

const tag = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
const time = Date.parse("2026-01-03T00:00:00Z");
const day = "2026-01-03";
const BRL_TRADE = {
  id: 7, symbol: "BRLUSDT", baseAsset: "BRL", quoteAsset: "USDT", qty: "500", quoteQty: "100",
  isBuyer: true, commission: "0.2", commissionAsset: "USDT", time,
};
const fx = { [day]: { from: "USD", to: "EUR", rate: 0.92 } } as const;

/** What a sync of this trade books now, which is the identity a repaired row must take. */
const booked = () => mapBinance({
  balances: [], trades: [BRL_TRADE], prices: {}, closes: {}, fx, reportingCurrency: "EUR", asOf: day,
}).transactions.filter((t) => t.securityIsin === "coin:USDT");

async function fixture() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `legacy-fill-${randomUUID()}@example.invalid` });
  const eur = await scope.store.accounts.create({
    name: "Binance EUR", kind: "brokerage", currency: "EUR", institution: "binance", sourceKey: "binance-binance-EUR",
  });
  const old = (externalId: string, over: Record<string, unknown>) => scope.store.transactions.create({
    accountId: eur.id, externalId, date: day, counterparty: "Binance", currency: "EUR", pricePerShare: 1, ...over,
  } as Parameters<Scope["store"]["transactions"]["create"]>[0]);
  /* THE OLD PAIR for 500 BRL bought with 100 USDT and 0.2 USDT commission: the BRL leg at an
     FX estimate in euros, and the stablecoin leg for what was paid, commission included. */
  await old("BRLUSDT-7", { amount: -92, description: "BUY BRL via USDT", securityId: "coin:BRL", quantity: 500 });
  await old("BRLUSDT-7-stable", { amount: 92, description: "SELL USDT via BRL", securityId: "coin:USDT", quantity: -100.2 });
  return { scope, eur };
}

/** The importer's own write for one mapped row, which is what a re-sync is. */
async function resync(scope: Scope) {
  const accounts = await scope.store.accounts.list();
  for (const t of booked()) {
    /* THE IMPORTER'S OWN KEY: the source id, then the mapper's account id. */
    const key = `binance-${t.accountExternalId}`;
    const account = accounts.find((a) => a.sourceKey === key)
      ?? await scope.store.accounts.upsertBySourceKey(key, {
        name: t.accountExternalId, institution: "binance", kind: "brokerage", currency: t.currency,
      });
    await scope.store.transactions.upsert({
      accountId: account.id, date: t.date, amount: t.amount, currency: t.currency, description: t.description,
      counterparty: t.counterparty ?? null, externalId: t.externalId, securityId: t.securityIsin,
      quantity: t.quantity, pricePerShare: t.pricePerShare, movement: t.movement,
    });
  }
}

const tradeRows = async (scope: Scope) => (await scope.store.transactions.list())
  .filter((t) => t.externalId.startsWith("BRLUSDT-7"));

test("A LEGACY BRL/USDT FILL IS RE-HOMED TO THE ROW A SYNC BOOKS, SO THE RE-SYNC UPSERTS IN PLACE", async () => {
  const { scope } = await fixture();
  const dry = await repairBinanceImportOf(scope, false);
  assert.equal(dry.fillsRehomed, 1, "the dry run says how many it would re-home");
  assert.equal((await scope.store.accounts.list()).length, 1, "a dry run creates no account");
  assert.equal((await tradeRows(scope)).length, 2, "and moves no row");

  const done = await repairBinanceImportOf(scope, true);
  assert.equal(done.fillsRehomed, 1);

  const [want] = booked();
  const accounts = await scope.store.accounts.list();
  const rows = await tradeRows(scope);
  assert.equal(rows.length, 1, "the old pair is one row now");
  const [row] = rows;
  assert.equal(accounts.find((a) => a.id === row!.accountId)?.sourceKey, `binance-${want!.accountExternalId}`);
  assert.deepEqual(
    [row!.externalId, row!.securityId, row!.quantity, row!.amount, row!.currency, row!.description, row!.movement],
    [want!.externalId, want!.securityIsin, want!.quantity, want!.amount, want!.currency, want!.description, "trade"],
    "the same identity and the same figures the mapper books now",
  );

  await resync(scope);
  const after = await tradeRows(scope);
  assert.equal(after.length, 1, "a full re-sync upserts the repaired row and adds nothing");
  assert.equal(after.reduce((sum, t) => sum + (t.quantity ?? 0), 0), -100.2, "the USDT leaves once, not twice");

  const again = await repairBinanceImportOf(scope, true);
  assert.deepEqual([again.fillsRehomed, again.fiatAsCoin], [0, 0], "a second apply finds nothing");
});

test("A LEGACY PAIR THAT A RE-SYNC ALREADY DUPLICATED IS COLLAPSED ONTO THE NEW ROW", async () => {
  const { scope } = await fixture();
  await resync(scope);
  assert.equal((await tradeRows(scope)).length, 3, "the reviewer's state: the new row beside the old pair");

  await repairBinanceImportOf(scope, true);
  const rows = await tradeRows(scope);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.quantity, -100.2);
});

test("A FIAT-AS-COIN ROW WITH NO STABLECOIN LEG TO PAIR IT WITH IS COUNTED AND LEFT", async () => {
  const { scope, eur } = await fixture();
  await scope.store.transactions.create({
    accountId: eur.id, externalId: "lonely", date: day, amount: -1, currency: "EUR", description: "BUY BRL via USDT",
    securityId: "coin:BRL", quantity: 5,
  });
  const n = await repairBinanceImportOf(scope, true);
  assert.equal(n.fillsRehomed, 1);
  assert.equal(n.fiatAsCoin, 1, "only the row it could not pair is still reported");
  assert.ok((await scope.store.transactions.list()).some((t) => t.externalId === "lonely"));
});

test("WHEN THE FIAT IS THE REPORTING CURRENCY, A RE-SYNC FIRST OVERWRITES THE FIAT ROW AND THE PAIR IS STILL FOUND", async () => {
  /* A reader reporting in BRL: the old pair sits in the BRL account, and the row a sync books now has
     the same account and external id as the old fiat leg, so the importer's upsert lands on it and
     takes its description. */
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `legacy-reporting-${randomUUID()}@example.invalid` });
  const brl = await scope.store.accounts.create({
    name: "Binance BRL", kind: "brokerage", currency: "BRL", institution: "binance", sourceKey: "binance-binance-BRL",
  });
  const old = (externalId: string, over: Record<string, unknown>) => scope.store.transactions.create({
    accountId: brl.id, externalId, date: day, counterparty: "Binance", currency: "BRL", pricePerShare: 1, ...over,
  } as Parameters<Scope["store"]["transactions"]["create"]>[0]);
  await old("BRLUSDT-7", { amount: -500, description: "BUY BRL via USDT", securityId: "coin:BRL", quantity: 500 });
  const stable = await old("BRLUSDT-7-stable", {
    amount: 500, description: "SELL USDT via BRL", securityId: "coin:USDT", quantity: -100.2,
  });
  const [want] = mapBinance({
    balances: [], trades: [BRL_TRADE], prices: {}, closes: {}, fx: {}, reportingCurrency: "BRL", asOf: day,
  }).transactions;
  await scope.store.transactions.upsert({
    accountId: brl.id, externalId: want!.externalId, date: want!.date, amount: want!.amount, currency: want!.currency,
    description: want!.description, counterparty: want!.counterparty ?? null, securityId: want!.securityIsin,
    quantity: want!.quantity, pricePerShare: want!.pricePerShare, movement: want!.movement,
  });

  const done = await repairBinanceImportOf(scope, true);
  assert.deepEqual([done.fillsRehomed, done.fiatAsCoin], [1, 0]);
  const [row, ...rest] = await tradeRows(scope);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [row!.id, row!.externalId, row!.accountId, row!.securityId, row!.quantity, row!.amount, row!.currency],
    [stable.id, "BRLUSDT-7", brl.id, "coin:USDT", -100.2, 500, "BRL"],
  );
});

/* ---------------------------------------------------------------------------
   THE REPAIR KEEPS THE ROW, SO IT KEEPS WHAT THE ROW IS KNOWN BY.

   Found in validation. The repair used to delete both legacy rows and insert a new one, which cost
   the stablecoin leg its id and everything keyed to it: the lot ledger breaks a same-day tie by
   id, and the reader's splits and manual filing hang off the row by a cascading foreign key.
--------------------------------------------------------------------------- */

/** A legacy pair for 500 BRL SOLD for 100 USDT, so the stablecoin leg is an ACQUISITION. */
async function acquisitionFixture() {
  const { scope, eur } = await fixture();
  for (const t of await scope.store.transactions.list()) await scope.store.transactions.remove(t.id);
  const old = (externalId: string, over: Record<string, unknown>) => scope.store.transactions.create({
    accountId: eur.id, externalId, date: day, counterparty: "Binance", currency: "EUR", pricePerShare: 1, ...over,
  } as Parameters<Scope["store"]["transactions"]["create"]>[0]);
  await old("BRLUSDT-9", { amount: 500, description: "SELL BRL via USDT", securityId: "coin:BRL", quantity: -500 });
  const stable = await old("BRLUSDT-9-stable", {
    amount: -92, description: "BUY USDT via BRL", securityId: "coin:USDT", quantity: 100,
  });
  /* THE SAME-DAY DISPOSAL, written after the pair, so its id is the higher of the two. */
  await old("USDTEUR-10", { amount: 9, description: "SELL USDT via EUR", securityId: "coin:USDT", quantity: -10 });
  /* A BRL rate the ledger can price the re-homed row with; `fx_rates` is shared, so a date no
     other file's trades fall on. */
  await scope.shared.fx.record([{ quote: "BRL", date: "2025-12-01", rate: 6 }]);
  return { scope, stable };
}

test("A SAME-DAY DISPOSAL STILL MATCHES AFTER THE REPAIR, BECAUSE THE ACQUISITION KEEPS ITS ID", async () => {
  const { scope, stable } = await acquisitionFixture();
  await repairBinanceImportOf(scope, true);

  const kept = (await scope.store.transactions.list()).find((t) => t.externalId === "BRLUSDT-9");
  assert.equal(kept?.id, stable.id, "the stablecoin leg is moved, not replaced");

  const ledger = (await lotsFor(scope)).get("coin:USDT")!;
  assert.equal(ledger.lots.reduce((n, l) => n + l.quantity, 0), 90, "100 acquired, 10 disposed");
  assert.deepEqual(ledger.refusals.filter((r) => r.kind === "unmatched"), [], "the disposal found its lot");
});

test("A STABLECOIN LEG THE READER SPLIT KEEPS ITS FIGURES, AND THE FIAT LEG TAKES ITS PLACE ON THE LEDGER", async () => {
  const { scope, stable } = await acquisitionFixture();
  const fiat = (await scope.store.transactions.list()).find((t) => t.externalId === "BRLUSDT-9")!;
  const a = await scope.store.categories.create({ name: "Part A", slug: `legacy-a-${tag}`, bucket: "variable", sortOrder: 1 });
  const b = await scope.store.categories.create({ name: "Part B", slug: `legacy-b-${tag}`, bucket: "variable", sortOrder: 2 });
  await setSplits(scope, stable.id, [{ categoryId: a.id, amount: -40 }, { categoryId: b.id, amount: -52 }]);
  await scope.store.transactions.reclassify(stable.id, { manualCategory: true });

  const done = await repairBinanceImportOf(scope, true);
  assert.deepEqual([done.retired.map((r) => r.id), done.sameDaySales], [[stable.id], []]);

  const rows = await scope.store.transactions.list();
  const kept = rows.find((t) => t.id === stable.id)!;
  assert.deepEqual([kept.amount, kept.currency, kept.securityId, kept.quantity, kept.isInternal, kept.manualCategory],
    [-92, "EUR", null, null, true, true]);
  assert.deepEqual((await getSplits(scope, stable.id)).map((s) => s.amount).sort((x, y) => x - y), [-52, -40]);
  assert.equal(rows.find((t) => t.externalId === "BRLUSDT-9" && t.securityId === "coin:USDT")?.id, fiat.id);

  const ledger = (await lotsFor(scope)).get("coin:USDT")!;
  assert.deepEqual(ledger.refusals.filter((r) => r.kind === "unmatched"), [], "the disposal still found its lot");
});

test("WHEN BOTH OLD LEGS CARRY WORK, THE NEW ROW SORTS LAST AND THE RUN NAMES THE DAY", async () => {
  /* The one shape that has no older row to write on. A sync would book the same new row. */
  const { scope, stable } = await acquisitionFixture();
  const fiat = (await scope.store.transactions.list()).find((t) => t.externalId === "BRLUSDT-9")!;
  await scope.store.transactions.reclassify(fiat.id, { manualCategory: true });
  await attachSplits(scope, stable.id);

  const dry = await repairBinanceImportOf(scope, false);
  assert.deepEqual(dry.sameDaySales, [day]);
  await repairBinanceImportOf(scope, true);
  const ledger = (await lotsFor(scope)).get("coin:USDT")!;
  assert.equal(ledger.refusals.filter((r) => r.kind === "unmatched").length, 1, "which is what it warned of");
});

test("A PAIR WHOSE FIAT IS THE ACCOUNT'S OWN CURRENCY CLEARS ITS OWN KEY BEFORE THE LEG TAKES IT", async () => {
  const { scope, eur } = await fixture();
  for (const t of await scope.store.transactions.list()) await scope.store.transactions.remove(t.id);
  const mk = (externalId: string, over: Record<string, unknown>) => scope.store.transactions.create({
    accountId: eur.id, externalId, date: day, counterparty: "Binance", currency: "EUR", pricePerShare: 1, ...over,
  } as Parameters<Scope["store"]["transactions"]["create"]>[0]);
  await mk("EURUSDT-3", { amount: -90, description: "BUY EUR via USDT", securityId: "coin:EUR", quantity: 90 });
  const stable = await mk("EURUSDT-3-stable", { amount: 90, description: "SELL USDT via EUR", securityId: "coin:USDT", quantity: -100 });

  await repairBinanceImportOf(scope, true);
  const [row, ...rest] = (await scope.store.transactions.list()).filter((t) => t.externalId.startsWith("EURUSDT-3"));
  assert.equal(rest.length, 0);
  assert.deepEqual([row!.id, row!.externalId, row!.accountId], [stable.id, "EURUSDT-3", eur.id]);
});

/* ---------------------------------------------------------------------------
   A PAIR CARRYING THE READER'S WORK.

   Up to three rows: the old fiat leg, the old stablecoin leg, and the copy a re-sync booked.
   Whatever the reader hung on whichever of them, the repair plus a full re-sync has to end where
   a fresh import of the same history does, with the work still there. Splits are the sharpest
   case, because the rollup reads a split row as its splits.
--------------------------------------------------------------------------- */

type Attach = (scope: Scope, id: number) => Promise<unknown>;

const category = async (scope: Scope) => (await scope.store.categories.create(
  { name: "Held", slug: `held-${randomUUID()}`, bucket: "variable", sortOrder: 9 })).id;
const property = async (scope: Scope) => (await scope.store.properties.create({ name: "Example flat" })).id;

/** Two splits that add up to the row, whatever it is worth. */
const attachSplits: Attach = async (s, id) => {
  const { amount } = (await s.store.transactions.find(id))!;
  await s.store.splits.replace(id, [
    { categoryId: await category(s), amount: amount * 0.25 }, { categoryId: await category(s), amount: amount * 0.75 },
  ]);
};

/** Every kind of work, and whether it is a record written against the row's money. */
const READERS: Array<[string, boolean, Attach]> = [
  ["splits", true, attachSplits],
  ["a hand-filed category", false, async (s, id) => s.store.transactions.reclassify(id, { categoryId: await category(s), manualCategory: true })],
  ["a hand-set internal flag", false, async (s, id) => s.store.transactions.reclassify(id, { isInternal: true, internalReason: "manual" })],
  ["a pinned subscription", true, async (s, id) => s.store.transactions.pinToSubscription(id, null)],
  ["a work expense", true, async (s, id) => s.store.workExpenses.save({
    transactionId: id, year: 2026, state: "confirmed", itemKind: null, formLine: null, workShare: 0.5,
    usefulLifeYears: null, author: "READER", basis: null, runId: null, setAt: `${day}T00:00:00Z`,
  })],
  ["a property cost", true, async (s, id) => s.store.properties.addCost({ propertyId: await property(s), kind: "notary", amount: 1, transactionId: id })],
  ["a property instalment", true, async (s, id) => s.store.properties.addInstalments(
    [{ propertyId: await property(s), kind: "deposit", dueOn: day, baseAmount: 1, transactionId: id }])],
  ["a loan event", true, async (s, id) => s.store.loans.addEvent(
    { loanId: (await s.store.loans.create({ name: "Example loan", principal: 1 })).id, kind: "overpayment", date: day, amount: 1, transactionId: id })],
  ["an equity payout", true, async (s, id) => {
    const employer = await s.store.employers.create({ name: "Example Employer" });
    const grant = await s.store.grants.create({ employerId: employer.id, kind: "rsu", units: 1, grantedOn: day });
    return s.store.liquidations.create({ grantId: grant.id, units: 1, transactionId: id });
  }],
];

/** Everything a reader can hang on one row, read back. */
const hung = async (scope: Scope, id: number) => ({
  row: (await scope.store.transactions.find(id))!,
  splits: await scope.store.splits.list(id),
  work: await scope.store.workExpenses.find(id),
  costs: (await scope.store.properties.costs()).filter((x) => x.transactionId === id),
  instalments: (await scope.store.properties.instalments()).filter((x) => x.transactionId === id),
  events: (await scope.store.loans.events()).filter((x) => x.transactionId === id),
  payouts: (await scope.store.liquidations.list()).filter((x) => x.transactionId === id),
});

/** A retired row's work, which is all of it but the facts the retirement restates. */
const work = ({ row, ...rest }: Awaited<ReturnType<typeof hung>>) => {
  const { externalId, securityId, quantity, pricePerShare, movement, isInternal, internalReason, ...filing } = row;
  return { ...rest, row: filing };
};

/** 300 USDT bought with euros, so the 100.2 that bought the BRL comes out of a lot. */
const EARLIER = {
  id: 1, symbol: "USDTEUR", baseAsset: "USDT", quoteAsset: "EUR", qty: "300", quoteQty: "276",
  isBuyer: true, commission: "0", commissionAsset: "EUR", time: Date.parse("2025-12-15T00:00:00Z"),
};

/** The full re-sync, through the importer, as the source delivers the whole history. */
const fullSync = (scope: Scope, reportingCurrency: "EUR" | "BRL" = "EUR") => ingest(scope, "binance", mapBinance({
  balances: [{ asset: "BRL", free: "500" }, { asset: "USDT", free: "199.8" }],
  trades: [EARLIER, BRL_TRADE], prices: {}, closes: {}, fx, reportingCurrency, asOf: day,
}));

async function newUser() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `pair-work-${randomUUID()}@example.invalid` });
  await scope.shared.fx.record([{ quote: "BRL", date: "2025-12-01", rate: 6 }]);
  return scope;
}

/** The same history as the old import stored it. */
async function oldHistory(reporting: "EUR" | "BRL" = "EUR") {
  const scope = await newUser();
  const account = (currency: string) => scope.store.accounts.create({
    name: `Binance ${currency}`, kind: "brokerage", currency, institution: "binance", sourceKey: `binance-binance-${currency}`,
  });
  const eur = await account("EUR");
  const home = reporting === "EUR" ? eur : await account("BRL");
  const old = (accountId: string, currency: string, externalId: string, over: Record<string, unknown>) =>
    scope.store.transactions.create({
      accountId, currency, externalId, date: day, counterparty: "Binance", pricePerShare: 1, ...over,
    } as Parameters<Scope["store"]["transactions"]["create"]>[0]);
  await old(eur.id, "EUR", "USDTEUR-1",
    { date: "2025-12-15", amount: -276, description: "BUY USDT via EUR", securityId: "coin:USDT", quantity: 300 });
  const value = reporting === "EUR" ? 92 : 500;
  const fiat = await old(home.id, reporting, "BRLUSDT-7",
    { amount: -value, description: "BUY BRL via USDT", securityId: "coin:BRL", quantity: 500 });
  const stable = await old(home.id, reporting, "BRLUSDT-7-stable",
    { amount: value, description: "SELL USDT via BRL", securityId: "coin:USDT", quantity: -100.2 });
  return { scope, fiat: fiat.id, stable: stable.id };
}

/** Every figure the three rows could move. */
async function state(scope: Scope) {
  const accounts = await scope.store.accounts.list();
  const key = (id: string) => accounts.find((a) => a.id === id)!.sourceKey!;
  const lots = await lotsFor(scope);
  const usdt = lots.get("coin:USDT")!;
  return {
    usdt: usdt.lots.reduce((n, l) => n + l.quantity, 0).toFixed(8),
    refusals: usdt.refusals.map((r) => r.kind),
    brlCoin: lots.has("coin:BRL"),
    counted: (await scope.store.transactions.list()).filter((t) => !t.isInternal).map((t) =>
      [key(t.accountId), t.externalId, t.date, t.amount, t.currency, t.description, t.securityId, t.quantity, t.movement]
        .join("|")).sort(),
    months: (await mergedPeriods(scope)).map((p) => ({
      id: p.id, income: p.netIncome, netSales: p.netSales ?? 0, lines: p.lines.map((l) => `${l.bucket}|${l.amount}`).sort(),
    })),
    balances: (await scope.store.reports.latestBalances()).map((b) => `${key(b.accountId)}|${b.balance}`).sort(),
  };
}

async function freshImport(reporting: "EUR" | "BRL" = "EUR") {
  const scope = await newUser();
  await fullSync(scope, reporting);
  const fresh = await state(scope);
  assert.deepEqual([fresh.usdt, fresh.refusals, fresh.brlCoin, fresh.counted.length], ["199.80000000", [], false, 2]);
  assert.ok(fresh.balances.includes("binance-binance-BRL|500"));
  return fresh;
}

type Leg = "fiat" | "stable" | "copy";
type Case = { on: Leg[]; synced: boolean; retired: Leg[]; live: Leg | "new"; reporting?: "EUR" | "BRL"; attach?: Attach };

/** The reader works on the legs in `on`, then follows the documented steps. */
async function sequence({ on, synced, retired, live, reporting = "EUR", attach = attachSplits }: Case) {
  const { scope, fiat, stable } = await oldHistory(reporting);
  if (synced) await fullSync(scope, reporting);
  const home = (await scope.store.accounts.list()).find((a) => a.sourceKey === "binance-binance-BRL");
  const atKey = (await scope.store.transactions.list())
    .find((t) => t.accountId === home?.id && t.externalId === "BRLUSDT-7");
  const ids: Record<Leg, number> = { fiat, stable, copy: atKey?.id ?? -1 };
  for (const leg of on) await attach(scope, ids[leg]);
  const mine = new Map<Leg, Awaited<ReturnType<typeof hung>>>();
  for (const leg of on) mine.set(leg, await hung(scope, ids[leg]));
  const expected = retired.map((leg) => ids[leg]).sort((a, b) => a - b);

  const before = await scope.store.transactions.list();
  const dry = await repairBinanceImportOf(scope, false);
  assert.deepEqual(dry.retired.map((r) => r.id).sort((a, b) => a - b), expected, "the dry run names them");
  assert.ok(dry.retired.every((r) => r.date === day));
  assert.deepEqual(await scope.store.transactions.list(), before, "and changes nothing");

  const done = await repairBinanceImportOf(scope, true);
  assert.deepEqual(done.retired, dry.retired);
  await fullSync(scope, reporting);

  assert.deepEqual(await state(scope), await freshImport(reporting));
  const [row, ...more] = (await scope.store.transactions.list())
    .filter((t) => t.externalId === "BRLUSDT-7" && t.securityId === "coin:USDT");
  assert.equal(more.length, 0);
  if (live === "new") assert.ok(!Object.values(ids).includes(row!.id));
  else assert.equal(row!.id, ids[live], `the ${live} row is the one on the ledger`);

  for (const leg of on) {
    const now = await hung(scope, ids[leg]);
    const was = mine.get(leg)!;
    if (retired.includes(leg)) {
      assert.deepEqual(work(now), work(was), `${leg}: money, filing, records and links as they were`);
      assert.deepEqual([now.row.securityId, now.row.quantity, now.row.isInternal], [null, null, true]);
    }
    if (was.splits.length) {
      assert.equal(now.splits.reduce((n, s) => n + s.amount, 0), now.row.amount, `${leg}: its splits still add up`);
    }
  }
  const again = await repairBinanceImportOf(scope, true);
  assert.deepEqual([again.fillsRehomed, again.fills, again.retired], [0, 0, []]);
}

/* Which rows carry work, which of them are retired, and which row ends on the ledger. `synced` is a
   full re-sync before the repair, which is where a copy comes from. */
const CASES: Case[] = [
  { on: [], synced: false, retired: [], live: "stable" },
  { on: [], synced: true, retired: [], live: "stable" },
  { on: ["fiat"], synced: false, retired: ["fiat"], live: "stable" },
  { on: ["fiat"], synced: true, retired: ["fiat"], live: "stable" },
  { on: ["stable"], synced: false, retired: ["stable"], live: "fiat" },
  { on: ["stable"], synced: true, retired: ["stable"], live: "fiat" },
  { on: ["copy"], synced: true, retired: [], live: "copy" },
  { on: ["fiat", "stable"], synced: false, retired: ["fiat", "stable"], live: "new" },
  { on: ["fiat", "stable"], synced: true, retired: ["fiat", "stable"], live: "copy" },
  { on: ["fiat", "copy"], synced: true, retired: ["fiat"], live: "copy" },
  { on: ["stable", "copy"], synced: true, retired: ["stable"], live: "copy" },
  { on: ["fiat", "stable", "copy"], synced: true, retired: ["fiat", "stable"], live: "copy" },
];

for (const c of CASES) {
  test(`REPAIR AND RE-SYNC MATCH A FRESH IMPORT: SPLITS ON ${c.on.join(" AND ").toUpperCase() || "NOTHING"}${c.synced ? ", SYNCED FIRST" : ""}`,
    () => sequence(c));
}

/* WHEN THE FIAT IS THE REPORTING CURRENCY there is no third row: the sync lands on the old fiat leg,
   which holds the very key the live row needs. */
const OWN_KEY: Case[] = [
  { on: ["fiat"], synced: false, retired: ["fiat"], live: "stable" },
  { on: ["fiat"], synced: true, retired: [], live: "fiat" },
  { on: ["stable"], synced: false, retired: ["stable"], live: "fiat" },
  { on: ["stable"], synced: true, retired: ["stable"], live: "fiat" },
  { on: ["fiat", "stable"], synced: false, retired: ["fiat", "stable"], live: "new" },
  { on: ["fiat", "stable"], synced: true, retired: ["stable"], live: "fiat" },
];

for (const c of OWN_KEY) {
  test(`IN THE REPORTING CURRENCY, REPAIR AND RE-SYNC MATCH: SPLITS ON ${c.on.join(" AND ").toUpperCase()}${c.synced ? ", SYNCED FIRST" : ""}`,
    () => sequence({ ...c, reporting: "BRL" }));
}

/* EVERY KIND OF WORK, ON EVERY LEG. A record against the money moves the live row elsewhere; the
   reader's own filing of the stablecoin leg travels with it. */
for (const [what, record, attach] of READERS) {
  test(`${what.toUpperCase()} ON ANY OF THE THREE ROWS IS KEPT`, async () => {
    const base = async (on: Leg, synced: boolean, retired: Leg[], live: Leg) => {
      const { scope, fiat, stable } = await oldHistory();
      if (synced) await fullSync(scope);
      const copy = (await scope.store.transactions.list())
        .find((t) => t.externalId === "BRLUSDT-7" && t.id !== fiat)?.id ?? -1;
      const ids: Record<Leg, number> = { fiat, stable, copy };
      await attach(scope, ids[on]);
      const was = await hung(scope, ids[on]);

      const done = await repairBinanceImportOf(scope, true);
      assert.deepEqual(done.retired.map((r) => r.id), retired.map((leg) => ids[leg]), `on ${on}`);
      const row = (await scope.store.transactions.list())
        .find((t) => t.externalId === "BRLUSDT-7" && t.securityId === "coin:USDT")!;
      assert.equal(row.id, ids[live], `on ${on}`);
      const now = await hung(scope, ids[on]);
      assert.deepEqual(work(now).splits, work(was).splits);
      assert.deepEqual([now.work, now.costs.length, now.instalments.length, now.events.length, now.payouts.length],
        [was.work, was.costs.length, was.instalments.length, was.events.length, was.payouts.length]);
      assert.deepEqual([now.row.manualCategory, now.row.categoryId, now.row.subscriptionLocked],
        [was.row.manualCategory, was.row.categoryId, was.row.subscriptionLocked]);
    };
    await base("fiat", false, ["fiat"], "stable");
    await base("stable", false, record ? ["stable"] : [], record ? "fiat" : "stable");
    await base("copy", true, [], "copy");
  });
}

test("THE SCRIPT NAMES EACH KEPT ROW BY DATE AND ID, ON THE DRY RUN TOO", async () => {
  const { scope, stable } = await oldHistory();
  await attachSplits(scope, stable);
  for (const args of [[], ["--apply"]]) {
    /* THE ADAPTER IS STATED, as in `binance-repair.test.ts`: the script reads `.env.local`. */
    const r = spawnSync("npx", ["--no-install", "tsx", "scripts/repair-binance-import.ts", "--user", scope.userId, ...args], {
      encoding: "utf8", env: { ...process.env, DATABASE_ADAPTER: process.env.DATABASE_ADAPTER ?? "sqlite" },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`own filing[^\\n]*: 1\\.[\\s\\S]*${day}  row ${stable}\\b[\\s\\S]*filter internal`));
  }
});

/* A SUBSCRIPTION'S CHARGE IS READ OFF THE ROW: its amount, currency and account. Moved onto the trade
   it would be a charge nobody attached, so a linked row is never the one that moves. */
for (const [how, attach] of [
  ["PINNED BY THE READER", (s: Scope, id: number, sub: number) => s.store.transactions.pinToSubscription(id, sub)],
  ["ATTACHED BY THE MATCHER", (s: Scope, id: number, sub: number) => s.store.transactions.attachToSubscription(sub, [id])],
] as const) {
  test(`A STABLECOIN LEG ${how} KEEPS ITS CHARGE THROUGH THE REPAIR AND A RE-SYNC`, async () => {
    const { scope, fiat, stable } = await oldHistory();
    const sub = (await scope.store.subscriptions.create({
      name: "Example subscription", status: "active", cycle: "monthly", amount: 92, currency: "EUR",
      anchorOn: day, startedOn: day,
    })).id;
    await attach(scope, stable, sub);
    const before = await scope.store.reports.subscriptionCharges();
    assert.deepEqual(before.map((c) => [c.id, c.amount, c.currency]), [[stable, 92, "EUR"]]);

    assert.deepEqual((await repairBinanceImportOf(scope, false)).retired.map((r) => r.id), [stable]);
    await repairBinanceImportOf(scope, true);
    await fullSync(scope);

    assert.deepEqual(await scope.store.reports.subscriptionCharges(), before);
    assert.deepEqual(await state(scope), await freshImport());
    const live = (await scope.store.transactions.list())
      .find((t) => t.externalId === "BRLUSDT-7" && t.securityId === "coin:USDT")!;
    assert.deepEqual([live.id, live.subscriptionId], [fiat, null]);
  });
}

test("WHAT A RULE SET IS NOT THE READER'S, SO NOTHING IS KEPT FOR IT", async () => {
  const { scope, fiat } = await oldHistory();
  await fullSync(scope);
  const copy = (await scope.store.transactions.list()).find((t) => t.externalId === "BRLUSDT-7" && t.id !== fiat)!;
  const rule = await scope.store.rules.create({
    pattern: "usdt", categoryId: await category(scope), matchField: "description", priority: 50,
  });
  await scope.store.transactions.applyCategories([{ id: copy.id, categoryId: rule.categoryId, ruleId: rule.id }]);
  await scope.store.transactions.reclassify(fiat, { isInternal: true, internalReason: "rule" });

  const n = await repairBinanceImportOf(scope, true);
  assert.deepEqual([n.fillsRehomed, n.retired], [1, []]);
});

/* ---------------------------------------------------------------------------
   ATOMICITY. Every write `--apply` makes commits or rolls back with the operation's audit row.
--------------------------------------------------------------------------- */

async function coinFixture() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `atomic-${randomUUID()}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Binance EUR", kind: "brokerage", currency: "EUR", institution: "binance", sourceKey: "binance-binance-EUR",
  });
  const coin = `AT${tag}`;
  const id = `coin:${coin}`;
  await scope.store.transactions.create({
    accountId: account.id, externalId: "fill", date: day, amount: -10, currency: "EUR", description: `BUY ${coin} via EUR`,
    counterparty: "Binance", securityId: id, quantity: 1, pricePerShare: 10,
  });
  await globalScope().shared.securities.upsert({ id, isin: null, name: "Binance", assetClass: null });
  await globalScope().shared.securities.resolve(id, {
    symbol: "XYZQ.SW", currency: "USD", exchange: null, provider: "yahoo", resolvedAt: "2026-01-01",
  });
  await scope.store.holdings.replace([account.id], [
    { accountId: account.id, name: coin, value: 10, shares: 1, assetClass: "crypto", symbolHint: coin,
      marketValue: 999, marketValueAsOf: day, marketValueSource: "provider" },
    { accountId: account.id, name: `MANUAL${tag}`, value: 10, shares: 1, assetClass: "crypto", symbolHint: `MANUAL${tag}`,
      marketValue: 5, marketValueAsOf: day, marketValueSource: "manual" },
  ]);
  return { scope, id, coin };
}

test("CLEARING A COIN'S WRONG SYMBOL ALSO CLEARS THE VALUE THAT SYMBOL PRICED", async () => {
  const { scope, id, coin } = await coinFixture();
  const dry = await repairBinanceImportOf(scope, false);
  assert.equal(dry.holdingsUnvalued, 1, "the dry run counts it");

  await repairBinanceImportOf(scope, true);
  assert.equal((await globalScope().shared.securities.find(id))?.provider, null);
  const held = await scope.store.holdings.list();
  const wrong = held.find((h) => h.name === coin)!;
  assert.deepEqual([wrong.marketValue, wrong.marketValueAsOf, wrong.marketValueSource], [null, null, null],
    "net worth falls back to cost until a sync prices it right");
  assert.equal(held.find((h) => h.name === `MANUAL${tag}`)?.marketValue, 5, "a figure the reader typed is not this repair's");
});

test("THE REPAIR WRITES THE SHARED SECURITIES THROUGH THE TRANSACTION IT IS RUN IN, NOT THE OUTER STORE", async () => {
  const { scope } = await coinFixture();
  const escaped: string[] = [];
  const shared = new Proxy(scope.shared, {
    get: (target, key) => key === "securities"
      ? new Proxy(target.securities, {
        get: (securities, method) => typeof method === "string" && ["upsert", "unresolve"].includes(method)
          ? async () => { escaped.push(method); }
          : Reflect.get(securities, method),
      })
      : Reflect.get(target, key),
  });
  await transact({ ...scope, shared }, (tx) => repairBinanceImportOf(tx, true));
  assert.deepEqual(escaped, [], "a write through `scope.shared` is committed on its own connection on Postgres");
});

test("A FAILURE AFTER THE REPAIR ROLLS BACK EVERY WRITE IT MADE, THE SHARED ONES TOO", async () => {
  const { scope, id, coin } = await coinFixture();
  const { scope: rehome } = await fixture();
  await assert.rejects(transact(scope, async (tx) => {
    await repairBinanceImportOf(tx, true);
    throw new Error("the audit row failed");
  }), /audit row failed/);
  await assert.rejects(transact(rehome, async (tx) => {
    await repairBinanceImportOf(tx, true);
    throw new Error("the audit row failed");
  }), /audit row failed/);

  const sec = await globalScope().shared.securities.find(id);
  assert.deepEqual([sec?.name, sec?.provider, sec?.symbol], ["Binance", "yahoo", "XYZQ.SW"]);
  assert.equal((await scope.store.holdings.list()).find((h) => h.name === coin)?.marketValue, 999);
  assert.equal((await scope.store.transactions.list())[0]!.movement, null);
  assert.equal((await tradeRows(rehome)).length, 2, "the re-homed pair is back");
  assert.equal((await rehome.store.accounts.list()).length, 1, "and so is the account it created");
});

test("THROUGH THE OPERATION, AN APPLY THAT RE-HOMED A FILL IS AUDITED", async () => {
  const { scope } = await fixture();
  const n = await repairBinanceImport(systemContext(scope), { apply: true });
  assert.equal(n.fillsRehomed, 1);
  assert.ok(
    (await scope.store.audit.list(10)).some((e) => e.operation === "repairBinanceImport"),
    "a re-homed fill alone is a change worth an audit row",
  );
});
