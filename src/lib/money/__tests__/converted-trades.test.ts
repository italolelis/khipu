import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor, globalScope } from "@/lib/scope";
import { analysePerformance } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   THE TRADES THEMSELVES ARE CONVERTED, AT EACH TRADE'S OWN DATE (khipu-private#162).

   `converted-performance.test.ts` pins the VALUATION side and deliberately buys
   in euros, so `totalInvested` is left out of its argument. This file is the
   other half: the purchases are in a foreign currency and the instrument is
   priced in euros, so every figure that moves here moves because the money
   paid in was converted — or was not.

   THE BUG THIS PINS. `computePerformance` converted the value of each holding
   to the base currency and summed the trades' own `amount`s raw, so a purchase
   of 20,000 in a currency worth a thousandth of a euro entered "invested" as
   20,000 euros. The curve looked ordinary; the gain read as a catastrophic loss.

   CLP, WHICH NO OTHER SUITE TOUCHES (`fx_rates` is global to the test
   database). Units of CLP per 1 EUR, so the arithmetic is a division:

     RATE_EARLY 1,000 from 2024-01-01      RATE_LATE 500 from 2024-07-01

   THE HAND-DERIVED FIGURES, instrument priced in EUR (2.00 on 2024-02-01,
   3.00 on 2024-08-01):

     buy 1  2024-02-01  10 shares  20,000 CLP / 1,000 = €20     (the early rate)
     buy 2  2024-08-01  10 shares  15,000 CLP /   500 = €30     (the late rate)

     totalInvested  20 + 30                          = €50
       one rate for the set (today's, 500): 35,000/500 = €70;  raw: 35,000
     currentValue   20 shares × 3.00                 = €60
     absoluteGain   60 − 50 (no dividends)           = €10
     TWR            day of buy 2: value 60, cash in 30, prior value 20, so
                    (60 − 30) / 20 − 1 = +50%; every other day is flat
                    (value 20 → 20 before it, 60 → 60 after).      → +50%

   Each of those differs from the figure the same fixture gives with the
   conversion removed or applied at a single rate, which is what makes them a
   test and not a recording.
--------------------------------------------------------------------------- */

const QUOTE = "CLP";
const SECURITY = "TEST-TRADES-CLP";
const SYMBOL = "TRADES.TEST";
const near = (got: number, want: number, what: string) =>
  assert.ok(Math.abs(got - want) < 0.005, `${what}: expected ~${want}, got ${got}`);

const shared = globalScope().shared;
await shared.securities.upsert({ id: SECURITY, isin: null, name: "Euro fund bought in CLP", assetClass: null });
await shared.securities.resolve(SECURITY, {
  symbol: SYMBOL, currency: "EUR", exchange: null, provider: "test", resolvedAt: "2024-02-01",
});
await shared.fx.record([
  { quote: QUOTE, date: "2024-01-01", rate: 1000 },
  { quote: QUOTE, date: "2024-07-01", rate: 500 },
]);
await shared.prices.record(SYMBOL, [
  { date: "2024-02-01", close: 2 }, { date: "2024-08-01", close: 3 },
], "EUR");

async function portfolio(trades: Array<{ date: string; amount: number; currency: string; quantity: number }>) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `trades-${randomUUID()}@example.invalid` });
  const account = await scope.store.accounts.create({
    sourceKey: "trades-broker", name: "Broker", kind: "brokerage", currency: "EUR",
  });
  for (const [i, t] of trades.entries()) {
    await scope.store.transactions.create({
      accountId: account.id, ...t, description: `Buy ${SECURITY}`,
      externalId: `trades-${i}`, securityId: SECURITY,
    });
  }
  const p = await analysePerformance(scope);
  assert.ok(p, "the fixture produced no performance");
  return p!;
}

test("TRADES ARE CONVERTED AT THEIR OWN DATE: invested, gain and TWR", async () => {
  const p = await portfolio([
    { date: "2024-02-01", amount: -20_000, currency: QUOTE, quantity: 10 },
    { date: "2024-08-01", amount: -15_000, currency: QUOTE, quantity: 10 },
  ]);
  assert.equal(p.tradesWithheld, undefined);
  near(p.totalInvested, 50, "total invested");
  near(p.currentValue, 60, "current value");
  near(p.absoluteGain, 10, "absolute gain");
  near(p.twr, 50, "time-weighted return");
});

test("A BASE-CURRENCY PORTFOLIO IS UNCHANGED BY ANY OF THIS", async () => {
  const p = await portfolio([
    { date: "2024-02-01", amount: -20, currency: "EUR", quantity: 10 },
    { date: "2024-08-01", amount: -30, currency: "EUR", quantity: 10 },
  ]);
  near(p.totalInvested, 50, "total invested");
  near(p.absoluteGain, 10, "absolute gain");
  near(p.twr, 50, "time-weighted return");
  assert.equal(p.tradesWithheld, undefined);
});

test("A TRADE WITH NO RATE IS REFUSED, WITH A REASON — never raw, never zero", async () => {
  /* ZZZ has no published rate on any date. Counting its 99,999 raw would make
     the gain absurd; counting it as 0 would make the invested figure quietly
     short. Neither is offered: the figures that rest on it are withheld. */
  const p = await portfolio([
    { date: "2024-02-01", amount: -20, currency: "EUR", quantity: 10 },
    { date: "2024-08-01", amount: -99_999, currency: "ZZZ", quantity: 10 },
  ]);
  assert.ok(p.tradesWithheld, "an unconvertible trade was not reported");
  assert.match(p.tradesWithheld!, /ZZZ/);
  assert.match(p.tradesWithheld!, /2024-08-01/);
  assert.ok(p.totalInvested < 1_000, `the raw amount leaked into invested: ${p.totalInvested}`);

  /* THE QUANTITY STILL COUNTS: 20 shares at 3.00 on the last close is 60, the
     same as when the second trade converts. Only the money is refused. */
  near(p.currentValue, 60, "current value with a refused trade");
  /* And everything on the broken return index goes with the money. */
  assert.deepEqual(p.byMonth, []);
  assert.equal(p.risk, undefined);
  assert.equal(p.benchmark, undefined);
  assert.equal(p.bestDay, undefined);
  assert.equal(p.worstDay, undefined);

  const { performanceToWire } = await import("@/api/handlers/portfolio");
  const wire = performanceToWire({ performance: p, currency: "EUR" } as never);
  for (const k of ["twr", "mwr", "max_drawdown", "volatility", "total_invested", "absolute_gain"] as const) {
    const f = JSON.stringify(wire[k]);
    assert.match(f, /"status":"WITHHELD"/, `${k} was not withheld`);
    assert.match(f, /ZZZ/, `${k} did not carry the reason`);
  }
  /* An empty by_month must not read as "no finished month". */
  assert.deepEqual(wire.by_month, []);
  assert.match(wire.by_month_withheld ?? "", /ZZZ/);
  assert.doesNotMatch(JSON.stringify(wire.current_value), /ZZZ/, "current value was withheld");
});
