import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor, globalScope, type Scope } from "@/lib/scope";
import { analysePerformance } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   THE VALUE CURVE REFUSES A HISTORY IT CANNOT HOLD, AND NAMES WHAT IT REFUSED.

   FOUND IN TESTING, on a portfolio whose trade ledger sold more of some coins
   than it ever bought (an acquisition that was never a trade — a deposit, a
   transfer in). The walk valued the negative share counts at a real price, so
   the portfolio read as a negative sum; and the return index only advanced while
   the previous value was positive, so from the first negative day it stopped
   moving. Every cell of the monthly matrix after it read "0.0", under a legend
   saying a month that did not move reads 0.0 — a frozen index drawn as a flat
   market.

   The walk must be safe on its own: whatever the importers do upstream, a day on
   which a rebuilt quantity is negative is a day this curve cannot value, and
   the reason names the instruments so the reader can go and fix them.

   Each fixture uses its own instruments and its own symbols: `securities` and
   `prices` are shared by every suite in the test database.
--------------------------------------------------------------------------- */

const shared = globalScope().shared;

async function instrument(id: string, name: string, symbol: string | null, closes: number) {
  await shared.securities.upsert({ id, isin: null, name, assetClass: null });
  if (symbol) {
    await shared.securities.resolve(id, {
      symbol, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2024-01-01",
    });
    await shared.prices.record(symbol, [
      { date: "2024-01-01", close: closes }, { date: "2024-02-01", close: closes },
    ], "EUR");
  }
}

async function freshScope(): Promise<{ scope: Scope; account: string }> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `integrity-${randomUUID()}@example.invalid` });
  const account = (await scope.store.accounts.create({
    sourceKey: "integrity-broker", name: "Broker", kind: "brokerage", currency: "EUR",
  })).id;
  return { scope, account };
}

let seq = 0;
async function trade(
  scope: Scope, accountId: string, securityId: string,
  date: string, quantity: number, amount: number,
) {
  await scope.store.transactions.create({
    accountId, date, quantity, amount, currency: "EUR", securityId,
    description: `${quantity > 0 ? "Buy" : "Sell"} ${securityId}`, externalId: `integrity-${seq++}`,
  });
}

const GOOD = "TEST-INTEGRITY-GOOD";
const SHORT = "TEST-INTEGRITY-SHORT";
await instrument(GOOD, "Integrity Good Fund", "INTGOOD.TEST", 10);
await instrument(SHORT, "Integrity Short Fund", "INTSHORT.TEST", 10);

test("A NEGATIVE POSITION IS REFUSED BY NAME EVEN WHEN THE TOTAL STAYS POSITIVE", async () => {
  /* 10 good shares are worth 100; 5 shares sold with no purchase on record are
     −50. The sum is a plausible +50, which is exactly why the sign has to be
     checked per instrument: nothing about the total betrays it. */
  const { scope, account } = await freshScope();
  await trade(scope, account, GOOD, "2024-01-02", 10, -100);
  await trade(scope, account, SHORT, "2024-01-03", -5, 50);
  const p = (await analysePerformance(scope))!;

  assert.ok(p.curveWithheld, "a negative quantity was valued instead of refused");
  assert.match(p.curveWithheld!, /Integrity Short Fund/);
  assert.doesNotMatch(p.curveWithheld!, /Integrity Good Fund/, "a healthy position was named");
  assert.match(p.curveWithheld!, /2024-01-03/, "the first day it happens is not said");
  /* The index is broken with it: everything built on the index goes. */
  assert.equal(p.tradesWithheld !== undefined, true);
  assert.deepEqual(p.byMonth, []);
  assert.equal(p.risk, undefined);
  assert.equal(p.benchmark, undefined);
  assert.equal(p.bestDay, undefined);
  assert.equal(p.worstDay, undefined);

  /* AND THE WIRE SAYS SO, rather than quoting the curve's last point. */
  const { performanceToWire } = await import("@/api/handlers/portfolio");
  const wire = performanceToWire({ performance: p, currency: "EUR" } as never);
  for (const k of ["twr", "mwr", "max_drawdown", "volatility", "current_value", "absolute_gain"] as const) {
    assert.match(JSON.stringify(wire[k]), /Integrity Short Fund/, `${k} was not withheld with the reason`);
  }
});

test("A PORTFOLIO THAT VALUES BELOW ZERO IS NEVER SHOWN, AND NEVER AS A FROZEN INDEX", async () => {
  /* Only the short position: every day after the sale is worth −50. The old
     walk stopped the index at the first non-positive value and kept drawing it
     as a flat line; the refusal has to arrive instead, with the reason. */
  const { scope, account } = await freshScope();
  await trade(scope, account, SHORT, "2024-01-03", -5, 50);
  const p = (await analysePerformance(scope))!;

  assert.ok(p.curveWithheld);
  assert.match(p.curveWithheld!, /Integrity Short Fund/);
  assert.deepEqual(p.byMonth, [], "a frozen matrix of 0.0 months was produced");
});

test("A POSITION SOLD IN FULL IS NOT A NEGATIVE ONE", async () => {
  /* The refusal must not fire on the ordinary case: bought, then sold, with a
     value of exactly zero from the sale on. Zero is a portfolio that is not
     held, not one that cannot be valued. */
  const { scope, account } = await freshScope();
  await trade(scope, account, GOOD, "2024-01-02", 10, -100);
  await trade(scope, account, GOOD, "2024-02-01", -10, 100);
  const p = (await analysePerformance(scope))!;

  assert.equal(p.curveWithheld, undefined);
  assert.equal(p.tradesWithheld, undefined);
});

test("A TRADED INSTRUMENT WITH NO PRICE HISTORY IS NAMED", async () => {
  const GHOST = "TEST-INTEGRITY-GHOST";
  await instrument(GHOST, "Integrity Ghost Corp", null, 0);
  const { scope, account } = await freshScope();
  await trade(scope, account, GOOD, "2024-01-02", 10, -100);
  await trade(scope, account, GHOST, "2024-01-02", 4, -40);
  const w = (await analysePerformance(scope))!.warnings.find((x) => x.includes("no price history"));

  assert.ok(w, "the missing price history was not reported");
  assert.match(w!, /Integrity Ghost Corp/);
  assert.doesNotMatch(w!, /Integrity Good Fund/, "an instrument with prices was named");
});

test("SOLD MORE THAN BOUGHT IS FLAGGED AS PARTLY PRESENT, NOT ABSENT", async () => {
  /* Bought 1 and sold 3, so the trades rebuild −2 against 5 held. The old check
     only read `rebuilt < held`, which this satisfies — but it called the position
     "absent from the curve" when its rebuilt part (here a short one) IS in it. */
  const { scope, account } = await freshScope();
  const custody = (await scope.store.accounts.create({
    sourceKey: "integrity-custody", name: "Integrity Custody", kind: "custody", currency: "EUR",
  })).id;
  await trade(scope, account, SHORT, "2024-01-02", 1, -10);
  await trade(scope, account, SHORT, "2024-01-03", -3, 30);
  await scope.store.holdings.replace([custody], [{
    accountId: custody, name: "Integrity Short Fund", isin: SHORT,
    value: 50, costBasis: 50, shares: 5,
  }]);
  const warnings = (await analysePerformance(scope))!.warnings;

  const partly = warnings.find((x) => x.includes("partly present"));
  assert.ok(partly, `no partly-present warning in ${JSON.stringify(warnings)}`);
  assert.match(partly!, /Integrity Custody/);
  assert.equal(warnings.some((x) => x.includes("absent from the curve")), false,
    "a position with trades was called absent");
});

/* ---------------------------------------------------------------------------
   A QUANTITY GAP WITHHOLDS THE RETURNS IT AFFECTS, NOT THE FIGURES THAT STAND ALONE.

   FOUND IN REVIEW. One coin sold with no purchase on record (a deposit is not a
   trade, so the Binance repair does not close the gap) withheld the whole curve,
   today's value AND what had been paid in, in a portfolio that was otherwise
   priced. The returns and the curve rest on the daily walk, which that history
   breaks; today's value rests on today's quantities and prices, and what was
   paid in rests on the converted trade money. Each stands or falls on its own.
--------------------------------------------------------------------------- */

const wireOf = async (p: NonNullable<Awaited<ReturnType<typeof analysePerformance>>>) => {
  const { performanceToWire } = await import("@/api/handlers/portfolio");
  return performanceToWire({ performance: p, currency: "EUR" } as never);
};

test("A SELL-ONLY COIN WITH NO PRICE HISTORY WITHHOLDS THE RETURNS, NOT TODAY'S VALUE OR WHAT WAS PAID IN", async () => {
  const COIN = "TEST-INTEGRITY-SELLONLY";
  await instrument(COIN, "Integrity Sell Only Coin", null, 0);
  const { scope, account } = await freshScope();
  await trade(scope, account, GOOD, "2024-01-02", 10, -100);
  await trade(scope, account, COIN, "2024-01-03", -5, 50);
  const p = (await analysePerformance(scope))!;

  // The returns and the curve are what the broken days touch.
  assert.ok(p.curveWithheld, "a history that sells more than it bought was drawn as a curve");
  assert.match(p.curveWithheld!, /Integrity Sell Only Coin/);
  assert.deepEqual(p.byMonth, []);
  // Today's value is the priced instrument alone, and nothing about it is in doubt.
  assert.equal(p.valueWithheld, undefined, "a sound value was withheld");
  assert.equal(p.currentValue, 100);

  const wire = await wireOf(p);
  for (const k of ["twr", "mwr", "max_drawdown", "volatility", "absolute_gain"] as const) {
    assert.equal(wire[k].status, "WITHHELD", `${k} was quoted over a broken index`);
    assert.match(JSON.stringify(wire[k]), /Integrity Sell Only Coin/);
  }
  assert.equal(wire.current_value.status, "KNOWN", "today's value was withheld for an unpriced short");
  assert.equal(wire.total_invested.status, "KNOWN", "what was paid in was withheld for a quantity gap");
});

test("A PRICED SHORT TODAY WITHHOLDS TODAY'S VALUE, AND STILL NOT WHAT WAS PAID IN", async () => {
  const { scope, account } = await freshScope();
  await trade(scope, account, GOOD, "2024-01-02", 10, -100);
  await trade(scope, account, SHORT, "2024-01-03", -5, 50);
  const p = (await analysePerformance(scope))!;

  // Its value would carry −50 for a coin nobody holds short.
  assert.ok(p.valueWithheld, "a value holding a negative quantity was quoted");
  assert.match(p.valueWithheld!, /Integrity Short Fund/);
  const wire = await wireOf(p);
  assert.equal(wire.current_value.status, "WITHHELD");
  assert.equal(wire.total_invested.status, "KNOWN", "the converted trade money is independent of quantities");
});

test("A GAP THAT HAS CLOSED BY TODAY WITHHOLDS THE RETURNS BUT NOT TODAY'S VALUE", async () => {
  /* Sold before it was bought, bought later: the days between cannot be valued,
     but the last day holds a real, priced position. */
  const { scope, account } = await freshScope();
  await trade(scope, account, GOOD, "2024-01-02", 10, -100);
  await trade(scope, account, SHORT, "2024-01-03", -5, 50);
  await trade(scope, account, SHORT, "2024-01-20", 5, -50);
  const p = (await analysePerformance(scope))!;

  assert.ok(p.curveWithheld);
  assert.equal(p.valueWithheld, undefined);
  assert.equal(p.currentValue, 100);
  const wire = await wireOf(p);
  assert.equal(wire.twr.status, "WITHHELD");
  assert.equal(wire.current_value.status, "KNOWN", "a sound value was withheld for a gap that closed");
});

test("A TRADE WITH NO RATE WITHHOLDS WHAT WAS PAID IN, AND THE REASON STAYS ITS OWN", async () => {
  const { scope, account } = await freshScope();
  await trade(scope, account, GOOD, "2024-01-02", 10, -100);
  await scope.store.transactions.create({
    accountId: account, date: "2024-01-05", quantity: 1, amount: -10, currency: "ZZQ",
    securityId: GOOD, description: "Buy in a currency with no rate", externalId: `integrity-${seq++}`,
  });
  const p = (await analysePerformance(scope))!;
  const wire = await wireOf(p);

  assert.equal(wire.total_invested.status, "WITHHELD");
  assert.match(JSON.stringify(wire.total_invested), /ZZQ/);
  assert.equal(p.curveWithheld, undefined, "an unconvertible trade is not a quantity gap");
  assert.equal(wire.current_value.status, "KNOWN");
});

test("A CLOSE OF ZERO IS NOT A QUOTE: the position keeps its last real close", async () => {
  const ID = "TEST-INTEGRITY-GLITCH";
  await instrument(ID, "Integrity Glitch Fund", "INTGLITCH.TEST", 10);
  await shared.prices.record("INTGLITCH.TEST", [{ date: "2024-02-02", close: 0 }], "EUR");
  const { scope, account } = await freshScope();
  await trade(scope, account, ID, "2024-01-02", 10, -100);
  const p = (await analysePerformance(scope))!;

  assert.equal(p.curveWithheld, undefined);
  assert.equal(p.currentValue, 100);
});
