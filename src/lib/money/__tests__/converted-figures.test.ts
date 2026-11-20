import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor, globalScope } from "@/lib/scope";
import { getFinanceData } from "@/db/queries";
import { accountsOverview } from "@/lib/accounts";
import { addCost, addLoan, addLoanEvent, createProperty } from "@/lib/property";
import { propertyPresentation } from "@/lib/property/present";
import { propertyExpectations } from "@/lib/planning/sources/property";
import { subscriptionExpectations } from "@/lib/planning/sources/subscriptions";

/* ---------------------------------------------------------------------------
   EVERY FIGURE THAT DEPENDS ON A CONVERSION, WRITTEN DOWN BEFORE `convert`
   CHANGED SHAPE.

   khipu-private#153 takes the database read out of `convert` and hands it a rate table
   instead. That touches the arithmetic under every total in the app, and the
   failure mode of getting it wrong is the one this whole module exists to
   refuse: a plausible number, quietly different, with nothing on screen to say
   so. An inverted pivot on a rate near 1 looks almost right; a rate read at
   today's date instead of the row's own date is invisible until years of
   currency movement have been filed as performance.

   SO THIS FILE IS A RECORDING, NOT A DESCRIPTION. Every expected value below
   was produced by the implementation as it stood BEFORE that change, on this
   fixture, and checked against the arithmetic by hand. The commit that makes
   `convert` pure may not touch one character of this file — if the figures
   still come out, the refactor moved where the rates came from and nothing
   else. A test written afterwards would only restate whatever the new code
   does, which proves nothing about the old.

   THAT IS ALSO WHY EVERY ASSERTION GOES THROUGH A SURFACE WHOSE SIGNATURE DOES
   NOT CHANGE — `propertyPresentation(scope)`, `getFinanceData(scope)`, the two
   expectation sources, `accountsOverview(scope, base)`. `convert` itself gains
   a parameter, so a direct call here would have to be edited in the same
   commit and would stop being a before-and-after comparison. `convert` is
   tested on its own terms in `currency.test.ts`.

   WHAT IT DELIBERATELY DOES NOT COVER: the equity presenter and the lot ledger
   convert too, and their figures are already recorded to the cent in
   `equity-aggregate.test.ts`, `equity-liquidation.test.ts`, `equity-price.test.ts`
   and `lots-reconstruction.test.ts`. Restating them here would be a second copy
   of a golden number, which drifts. The rollup's SQL rendering is held against
   this one by `fx-sql.test.ts`.

   CLEAN RATES, NOT PLAUSIBLE ONES. A fixture rate of 2 makes a wrong direction
   a factor of four rather than a rounding difference, and every figure below
   can be checked in one's head.
--------------------------------------------------------------------------- */

const USER = "f1907e50-1153-4153-8153-153153153153";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "figures@example.invalid" });

/* XAF AND XCD: THE TWO ISO CODES NO OTHER SUITE HAS CLAIMED, and `fx_rates` is
   global to the shared test database — a code another file also plants is a
   rate whichever suite ran first silently wins. ZWL is the one this file needs
   to have NO rate, ever, and it is the code `currency.test.ts` already uses for
   exactly that, so nothing will go and give it one.

   Units of the quote per 1 EUR, as Frankfurter publishes them: 2 XAF to the
   euro, so an XAF amount DIVIDES by 2 to reach euros.

   khipu-private#149: `db.insert(s.fxRates)` BECOMES `shared.fx.record`, the port's write for
   the same table — it REPLACES on conflict for the reason `Fx.record` argues,
   which is what `onConflictDoNothing` was standing in for here. */
await globalScope().shared.fx.record([
  { quote: "XAF", date: "2020-01-01", rate: 2 },
  /* A SECOND, LATER RATE, because "the rate on or before the date" is the half
     of this that no arithmetic check would catch: a balance stamped 2021 and a
     balance stamped 2026 must come out at different rates, and converting both
     at today's would look perfectly reasonable. */
  { quote: "XAF", date: "2026-06-01", rate: 5 },
  { quote: "XCD", date: "2020-01-01", rate: 0.5 },
]);

/**
 * The rate any figure dated today lands on: 5 XAF and 0.5 XCD to the euro.
 *
 * The presenters and both expectation sources convert at today's date — a
 * present-tense claim, and there is no rate for a future one. Both fixture
 * series start well in the past, so "the latest rate on or before today" is a
 * constant for as long as this file exists rather than something that moves
 * when the clock does.
 */
const TODAY_XAF = 5;
const TODAY_XCD = 0.5;

/* ---------------------------------------------------------------------------
   The fixture. Three properties, four accounts, two subscriptions, two costs.
--------------------------------------------------------------------------- */

/**
 * Not schedulable, on purpose: no term and no first payment date.
 *
 * `outstanding` then comes from the recorded disbursements rather than from an
 * amortisation run to TODAY, so the debt figures below are a fact about the
 * fixture instead of a number that shrinks every month.
 */
async function drawnLoan(propertyId: number, name: string, currency: string, amount: number) {
  const id = await addLoan(scope, {
    propertyId, name, principal: amount, currency, annualRate: 0, method: "bullet",
  });
  await addLoanEvent(scope, { loanId: id, kind: "disbursement", date: "2021-01-01", amount });
  return id;
}

/** An XAF property: convertible value, and debt in two currencies. */
const MIXED = await createProperty(scope, {
  name: "Figures mixed", countryCode: "XX", currency: "XAF",
  purchasePrice: 1_000, contractDate: "2021-01-15",
});
await drawnLoan(MIXED, "Figures XAF tranche", "XAF", 500);
await drawnLoan(MIXED, "Figures XCD tranche", "XCD", 100);

/** A property in a currency with no rate at all. */
const NO_RATE = await createProperty(scope, {
  name: "Figures unpriceable", countryCode: "XX", currency: "ZWL",
  purchasePrice: 777, contractDate: "2021-01-15",
});

/** Convertible itself, but carrying one loan that is not. */
const PART_RATE = await createProperty(scope, {
  name: "Figures part-priced", countryCode: "XX", currency: "XAF",
  purchasePrice: 50, contractDate: "2021-01-15",
});
await drawnLoan(PART_RATE, "Figures ZWL tranche", "ZWL", 10);

/* Committed, not incurred — `paid_on` is null — so neither counts toward
   `atCost` and both land in the forecast instead. */
const COST_XCD = await addCost(scope, {
  propertyId: MIXED, kind: "agent", amount: 100, currency: "XCD", dueOn: "2026-03-10",
});
const COST_ZWL = await addCost(scope, {
  propertyId: MIXED, kind: "notary", amount: 60, currency: "ZWL", dueOn: "2026-03-11",
});

/* THE BALANCE'S OWN DATE IS THE POINT of the two XAF accounts: same balance,
   different snapshot dates, so they must come out at 2021's rate and 2026's.

   khipu-private#149: THE ROW ID USED TO BE THE SOURCE KEY, HAND-PICKED. The port mints its
   own id — `NewAccount` has none to set — so the fixture keeps its own map from
   a short local key to the id the store actually gave the row, and every
   `byId.get("fig-acct-…")` below reads through that map instead of the literal
   string. `upsertBySourceKey` is what `onConflictDoNothing` was standing in
   for: it is `AccountWrites`' write for "create or refresh by source key",
   which is idempotent on a rerun in the way the raw upsert was. */
const ACCOUNTS: Array<[string, string, string, number, string]> = [
  ["eur", "Figures euro", "EUR", 1_000, "2021-01-01"],
  ["xaf2021", "Figures XAF 2021", "XAF", 1_000, "2021-01-01"],
  ["xaf2026", "Figures XAF 2026", "XAF", 1_000, "2026-07-01"],
  ["zwl", "Figures ZWL", "ZWL", 999, "2021-01-01"],
];
const accountId = new Map<string, string>();
for (const [key, name, currency, balance, date] of ACCOUNTS) {
  const account = await scope.store.accounts.upsertBySourceKey(`fig-acct-${key}`, {
    name, kind: "checking", currency,
  });
  accountId.set(key, account.id);
  await scope.store.balances.record({ accountId: account.id, date, balance });
}

await scope.store.subscriptions.create({
  name: "Figures XAF plan", currency: "XAF", amount: 50,
  cycle: "monthly", anchorOn: "2026-01-15", status: "active",
});
await scope.store.subscriptions.create({
  name: "Figures ZWL plan", currency: "ZWL", amount: 30,
  cycle: "monthly", anchorOn: "2026-01-20", status: "active",
});

/** A window with three monthly charges in it, fixed so the count cannot drift. */
const FROM = "2026-02-01";
const TO = "2026-04-30";

const properties = () => propertyPresentation(scope);
const propertyById = async (id: number) =>
  (await properties()).properties.find((p) => p.id === id)!;

/* ---------------------------------------------------------------------------
   The figures.
--------------------------------------------------------------------------- */

test("THE PROPERTY PRESENTER: value, cost and debt, each at the rate of its date", async () => {
  const p = (await propertyById(MIXED));

  // 1,000 XAF at 5 to the euro. Inverted, this would be 5,000.
  assert.equal(p.value, 1_000, "the fixture's own currency figure moved");
  assert.equal(p.baseValue, 1_000 / TODAY_XAF);
  assert.equal(p.baseValue, 200);
  assert.equal(p.baseAtCost, 200, "cost is the purchase price: no cost is incurred");

  /* EVERY LOAN CONVERTED SEPARATELY AND THEN SUMMED — 500 XAF is €100 and 100
     XCD is €200, so the euro total is €300 while the raw sum of the two
     outstanding figures is 600. A single figure that happened to be right in
     one currency is the failure `sumLoansInBase` was written against. */
  assert.equal(p.baseDebt, 500 / TODAY_XAF + 100 / TODAY_XCD);
  assert.equal(p.baseDebt, 300);
});

test("…and a property whose currency has no rate is null everywhere AND named", async () => {
  const p = (await propertyById(NO_RATE));
  assert.equal(p.value, 777);
  assert.equal(p.baseValue, null, "a currency with no rate must never come back at par");
  assert.equal(p.baseAtCost, null);

  const named = (await properties()).unconvertible.find((u) => u.id === NO_RATE);
  assert.ok(named, "excluded from the totals and not named beside them");
  assert.equal(named!.currency, "ZWL");
  assert.equal(named!.value, 777);
});

test("…and ONE unconvertible loan withholds the whole debt figure, not part of it", async () => {
  /* All-or-nothing, because a partial debt total is worse than an absent one:
     it looks complete. The property's own value still converts, which is what
     makes this the interesting case rather than the previous one. */
  const p = (await propertyById(PART_RATE));
  assert.equal(p.baseValue, 50 / TODAY_XAF);
  assert.equal(p.baseValue, 10);
  assert.equal(p.baseDebt, null, "a debt total was reported that was missing a tranche");
});

test("THE READ MODEL: a balance converts at its own snapshot date, not at today's", async () => {
  const data = await getFinanceData(scope, { periods: 0 });
  const byId = new Map(data.accounts.map((a) => [a.id, a]));

  assert.equal(byId.get(accountId.get("eur")!)!.baseBalance, 1_000, "the base currency is untouched");
  // The same 1,000 XAF, stamped five years apart, at 2 and at 5 to the euro.
  assert.equal(byId.get(accountId.get("xaf2021")!)!.baseBalance, 500);
  assert.equal(byId.get(accountId.get("xaf2026")!)!.baseBalance, 200);
  assert.equal(byId.get(accountId.get("zwl")!)!.baseBalance, null,
    "a balance with no rate was added to net worth at par");
});

test("…and the loans and properties it carries convert at today's rate", async () => {
  const data = await getFinanceData(scope, { periods: 0 });

  const xaf = data.loans.find((l) => l.name === "Figures XAF tranche")!;
  assert.equal(xaf.outstanding, 500);
  assert.equal(xaf.baseOutstanding, 500 / TODAY_XAF);
  assert.equal(xaf.baseOutstanding, 100);

  const xcd = data.loans.find((l) => l.name === "Figures XCD tranche")!;
  assert.equal(xcd.baseOutstanding, 100 / TODAY_XCD);
  assert.equal(xcd.baseOutstanding, 200);

  const zwl = data.loans.find((l) => l.name === "Figures ZWL tranche")!;
  assert.equal(zwl.baseOutstanding, null, "an unpriceable loan was summed into debt");

  assert.equal(data.properties.find((p) => p.id === MIXED)!.baseValue, 200);
  assert.equal(data.properties.find((p) => p.id === NO_RATE)!.baseValue, null);
});

test("THE ACCOUNTS SCREEN agrees with the read model, account for account", async () => {
  /* Two readers of one fact, and they ask it two different ways — a correlated
     subquery here, a map built from one read there. A conversion change that
     moved one and not the other would print two figures for one account. */
  const rows = (await accountsOverview(scope, "EUR"));
  const byId = new Map(rows.map((r) => [r.id, r]));

  assert.equal(byId.get(accountId.get("eur")!)!.baseBalance, 1_000);
  assert.equal(byId.get(accountId.get("xaf2021")!)!.baseBalance, 500);
  assert.equal(byId.get(accountId.get("xaf2026")!)!.baseBalance, 200);
  assert.equal(byId.get(accountId.get("zwl")!)!.baseBalance, null);

  assert.equal(byId.get(accountId.get("xaf2021")!)!.convertible, true);
  assert.equal(byId.get(accountId.get("zwl")!)!.convertible, false,
    "an account the app cannot price claimed it could");
});

test("THE SUBSCRIPTION FORECASTER: each charge in the reporting currency", async () => {
  const { charges, excluded } = await subscriptionExpectations.expected(scope, FROM, TO);

  const mine = charges.filter((c) => c.label === "Figures XAF plan");
  assert.deepEqual(mine.map((c) => c.date), ["2026-02-15", "2026-03-15", "2026-04-15"]);
  // 50 XAF at 5 to the euro, every month. Not 50, and not 250.
  assert.deepEqual(mine.map((c) => c.amount), [10, 10, 10]);
  assert.deepEqual(mine.map((c) => c.currency), ["EUR", "EUR", "EUR"]);

  /* NAMED, NOT DROPPED, and in the currency it was billed in — the total it is
     missing from is the one the reader is looking at. */
  const lost = excluded.filter((c) => c.label === "Figures ZWL plan");
  assert.deepEqual(lost.map((c) => c.date), ["2026-02-20", "2026-03-20", "2026-04-20"]);
  assert.deepEqual(lost.map((c) => c.amount), [30, 30, 30]);
  assert.deepEqual(lost.map((c) => c.currency), ["ZWL", "ZWL", "ZWL"]);
  assert.ok(lost.every((c) => c.reason.includes("ZWL")), "the reader cannot act on 'no rate'");
});

test("THE PROPERTY FORECASTER: a committed cost, converted, or named if it cannot be", async () => {
  const { charges, excluded } = await propertyExpectations.expected(scope, FROM, TO);

  const cost = charges.find((c) => c.ref === `cost:${COST_XCD}`)!;
  assert.ok(cost, "a committed cost due inside the window left the forecast");
  assert.equal(cost.date, "2026-03-10");
  // 100 XCD at 0.5 to the euro doubles. Dividing the wrong way would give 50.
  assert.equal(cost.amount, 100 / TODAY_XCD);
  assert.equal(cost.amount, 200);
  assert.equal(cost.currency, "EUR");

  const lost = excluded.find((c) => c.ref === `cost:${COST_ZWL}`)!;
  assert.ok(lost, "a cost with no rate vanished instead of being named");
  assert.equal(lost.amount, 60);
  assert.equal(lost.currency, "ZWL");
});

test("NOTHING THAT REACHES A SCREEN IS NaN, Infinity OR undefined", async () => {
  /* The house rule, applied to the one change most able to produce all three:
     a missing rate has to come back as null, and `null` is a value a view
     renders as "—" beside an explanation. `undefined` is a field nobody set,
     NaN is arithmetic on a rate that was not there, and both print as a blank
     under a caption describing a figure. */
  const figures: Array<number | null | undefined> = [
    ...(await properties()).properties.flatMap((p) => [p.baseValue, p.baseAtCost, p.baseDebt]),
    ...(await getFinanceData(scope, { periods: 0 })).accounts.map((a) => a.baseBalance),
    ...(await getFinanceData(scope, { periods: 0 })).loans.map((l) => l.baseOutstanding),
    ...(await accountsOverview(scope, "EUR")).map((r) => r.baseBalance),
    ...(await subscriptionExpectations.expected(scope, FROM, TO)).charges.map((c) => c.amount),
    ...(await propertyExpectations.expected(scope, FROM, TO)).charges.map((c) => c.amount),
  ];

  for (const f of figures) {
    assert.ok(f === null || (typeof f === "number" && Number.isFinite(f)),
      `a figure reached a screen as ${f}`);
  }
});
