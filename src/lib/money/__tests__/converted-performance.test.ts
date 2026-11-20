import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { scopeFor, globalScope } from "@/lib/scope";
import { analysePerformance } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   THE RETURN FIGURES CONVERT TOO, AND NOTHING WAS PINNING THEM.

   WEAKER EVIDENCE THAN `converted-figures.test.ts`, AND THE DIFFERENCE MATTERS.
   That file was written and committed BEFORE `convert` was handed its rates, so
   its figures are a recording of the old behaviour. This one was written after,
   which means it cannot prove the numbers did not move — only that they are
   what they are now, and that they depend on the conversion at all. It exists
   because a review found the gap: inverting the pivot inside `convert`
   (`amount * fromRate / toRate`) failed 28 tests across the app and the
   performance figures SURVIVED it. A figure no test can distinguish from its
   own inversion is not asserted, it is assumed.

   So the standard this file has to meet is a mutation, not a green tick: every
   assertion below fails when the pivot is inverted, and that was checked by
   making the change and watching it fail rather than by reasoning about it.

   WHY THE PERFORMANCE PASS IS THE ONE WORTH THE FIXTURE. It converts at a
   different date on every day of the curve — `toBase(close × quantity, the
   instrument's own currency, that day)` — which is the non-negotiable in
   AGENTS.md written out as a loop: "convert FX at the date of the valuation,
   never today's rate". Get it wrong and years of currency movement are filed
   as investment performance, which is the failure this module was built
   against and which looks exactly like a performance chart.

   TWO RATES AND ONE PRICE CHANGE, ON DIFFERENT DAYS, so the two mistakes are
   distinguishable. Converting the whole series at today's rate gives different
   answers from converting each day at its own; so does inverting the pivot; so
   does reading the rate published AFTER a day rather than on or before it. A
   single rate would let all four agree.

   NOTHING HERE MOVES WITH THE CLOCK, which took some arranging. The curve runs
   to today, so the figures pinned are the ones that stop changing: prices and
   rates both end well in the past, `closeAsOf` carries the last close forward,
   and after the final dividend every daily return is zero. `mwr` is
   deliberately not pinned — XIRR is a function of elapsed time and would drift
   every night.
--------------------------------------------------------------------------- */

/* ISK, WHICH NO OTHER SUITE TOUCHES. `fx_rates`, `prices` and `securities` are
   all global to the shared test database — the rate in force would otherwise be
   whichever sibling ran last, which `lots-reconstruction.test.ts` records as
   having already happened once with USD. */
const QUOTE = "ISK";
const SECURITY = "TEST-PERF-ISK";
const SYMBOL = "PERF.TEST";

/* khipu-private#149: A RANDOM ID, NOT A FIXED ONE. The fixed id existed so a hand-written
   `DELETE FROM … WHERE user_id = ?` could rebuild the fixture idempotently on a
   database that outlives one run — `src/lib/prices/__tests__/value-holdings-
   rates.test.ts` solves the identical "shared test database outlives the run"
   problem this file's own header names, and solves it this way: a fresh id
   needs no reset at all, because nothing from a previous run can collide with
   it. Nothing in this file reads the id's VALUE, so the change is fixture
   construction, not a moved assertion. */
const USER = randomUUID();

/* Units of the quote per 1 EUR. Round numbers: the arithmetic in every
   assertion below should be checkable in one's head, because an assertion that
   needs a calculator is a second implementation of the thing it checks. */
const RATE_EARLY = 4;      // from 2024-01-01
const RATE_LATE = 10;      // from 2024-07-01

const BOUGHT_ON = "2024-02-01";
const SHARES = 10;
const PAID = 1_000;        // EUR, so `totalInvested` is not itself a conversion

const CLOSE_EARLY = 100;   // ISK, from 2024-02-01
const CLOSE_LATE = 150;    // ISK, from 2024-08-01

/** The two dividends, in ISK, either side of the rate change. */
const DIVIDENDS = [
  { date: "2024-03-01", amount: 50, rate: RATE_EARLY },
  { date: "2024-09-01", amount: 100, rate: RATE_LATE },
];

const scope = scopeFor(USER);
const shared = globalScope().shared;
await scope.store.users.ensure({ email: "perffx@example.invalid" });

const account = await scope.store.accounts.create({
  sourceKey: "perffx-broker", name: "Broker", kind: "brokerage", currency: "EUR",
});
const accountId = account.id;

/* THE SECURITY AND THE CLOSE GO ON THE SHARED STORE, WHICH IS WHAT THEY ARE —
   `src/domain/market.ts` argues why `securities` and `prices` carry no user id.
   `upsert` files the instrument; `resolve` is the separate step that attaches a
   symbol and currency to it, exactly as `value-holdings-rates.test.ts` does for
   the identical shape of fixture. */
await shared.securities.upsert({ id: SECURITY, isin: null, name: "Foreign-listed test fund", assetClass: null });
await shared.securities.resolve(SECURITY, {
  symbol: SYMBOL, currency: QUOTE, exchange: null, provider: "test", resolvedAt: BOUGHT_ON,
});

await shared.fx.record([
  { quote: QUOTE, date: "2024-01-01", rate: RATE_EARLY },
  { quote: QUOTE, date: "2024-07-01", rate: RATE_LATE },
]);

await shared.prices.record(SYMBOL, [
  { date: BOUGHT_ON, close: CLOSE_EARLY },
  { date: "2024-08-01", close: CLOSE_LATE },
], QUOTE);

// The purchase, in euros. Keeping it in the base currency is deliberate: it
// leaves `totalInvested` out of the argument, so every figure that DOES move
// below moves because of the valuation conversion and nothing else.
await scope.store.transactions.create({
  accountId, date: BOUGHT_ON, amount: -PAID, currency: "EUR",
  description: `Buy ${SECURITY}`, externalId: "perffx-buy",
  securityId: SECURITY, quantity: SHARES,
});

for (const [i, d] of DIVIDENDS.entries()) {
  // `loadIncome` matches on the description and groups by date AND currency.
  // A distribution paid in the instrument's currency is the ordinary case and
  // the one that used to be summed into a euro total unconverted.
  await scope.store.transactions.create({
    accountId, date: d.date, amount: d.amount, currency: QUOTE,
    description: "Dividend from the test fund", externalId: `perffx-div-${i}`,
  });
}

/** Every figure here is a division, so the fixture's own arithmetic is legible. */
const inBase = (isk: number, rate: number) => isk / rate;

const perf = async () => {
  const p = await analysePerformance(scope);
  assert.ok(p, "the fixture produced no performance at all");
  return p!;
};

const on = async (date: string) => {
  const point = (await perf()).points.find((p) => p.date === date);
  assert.ok(point, `no point on the curve for ${date}`);
  return point!;
};

/* Compared to the cent rather than to the bit, as `currency.test.ts` explains:
   a chain of divisions is not exact in binary floating point and a test that
   demands it is testing IEEE 754. */
const near = (got: number, want: number, what: string) =>
  assert.ok(Math.abs(got - want) < 0.005, `${what}: expected ~${want}, got ${got}`);

test("THE VALUE CURVE CONVERTS EACH DAY AT THAT DAY'S RATE", async () => {
  /* One position, one price, two rates. Every figure below is the same 1,000
     ISK of stock; what changes is which day's rate priced it.

     Inverting the pivot gives 4,000 and 10,000 rather than 250 and 100. Using
     today's rate for the whole series gives 100 on both days. Reading the rate
     published after a date rather than on or before it gives 100 on the first.
     All three are plausible-looking curves. */
  near((await on(BOUGHT_ON)).value, inBase(SHARES * CLOSE_EARLY, RATE_EARLY), "the day of the purchase");
  assert.equal((await on(BOUGHT_ON)).value, 250);

  // The last rate on or before the date, right up to the day before a new one.
  assert.equal((await on("2024-06-30")).value, 250, "a later rate leaked backwards in time");
  assert.equal((await on("2024-07-01")).value, 100, "the new rate did not take effect on its own date");

  // The price moves too, so neither input can be the only one being read.
  assert.equal((await on("2024-08-01")).value, inBase(SHARES * CLOSE_LATE, RATE_LATE));
  assert.equal((await on("2024-08-01")).value, 150);

  // And `invested` is the euro figure it always was — untouched, which is what
  // makes the gain below a statement about the valuation alone.
  assert.equal((await on(BOUGHT_ON)).invested, PAID);
});

test("…and the headline figures that rest on it", async () => {
  const p = (await perf());

  /* CARRIED FORWARD, NOT RE-PRICED. The last close is August's and the last
     rate is July's, so the curve is flat from then to today — which is what
     makes this figure a fact about the fixture rather than a fact about when
     the suite happened to run. */
  assert.equal(p.currentValue, 150, "the latest close was not converted at its own rate");
  assert.equal(p.totalInvested, PAID);

  near(p.absoluteGain, 150 - PAID + 22.5, "absolute gain");
  assert.deepEqual(p.warnings, [],
    "the fixture is warning about coverage, so it is not measuring what this file claims");
});

test("DIVIDENDS ARE CONVERTED AT THE DATE EACH WAS PAID, not at one rate for the set", async () => {
  /* `loadIncome` is the other conversion in the performance pass and the one
     the review found completely unpinned. Two payments of different sizes
     either side of the rate change, so:

       at each payment's own date   50/4  + 100/10 = 22.5   ← the only right one
       all at the later rate        50/10 + 100/10 = 15
       all at the earlier rate      50/4  + 100/4  = 37.5
       pivot inverted               50*4  + 100*10 = 1,200

     A single dividend, or two at one rate, would make the first three equal. */
  const expected = DIVIDENDS.reduce((n, d) => n + inBase(d.amount, d.rate), 0);
  near((await perf()).dividendsReceived, expected, "dividends received");
  near((await perf()).dividendsReceived, 22.5, "dividends received");
});

test("THE TIME-WEIGHTED RETURN IS THE CONVERTED CURVE'S, and is not the raw one", async () => {
  /* TWR compounds the daily change in the CONVERTED value, so it is the figure
     furthest from the conversion and still entirely determined by it. Walked
     out, from an index of 100:

       the dividend day    (250 + 12.5) / 250     → ×1.05     index 105
       the rate change     100 / 250              → ×0.4      index 42
       the new close       150 / 100              → ×1.5      index 63
       the second dividend (150 + 10) / 150       → ×16/15    index 67.2

     and flat thereafter, because nothing moves again. −32.8%. Every one of
     those four steps is a converted figure divided by a converted figure. */
  near((await perf()).twr, -32.8, "time-weighted return");

  /* The drawdown is measured on that index and not on the value, which is the
     trap AGENTS.md names: a portfolio taking contributions can fall while its
     balance rises. Peak 105 at the dividend, trough 42 at the rate change. */
  near((await perf()).maxDrawdown, (42 / 105 - 1) * 100, "max drawdown");
  assert.equal((await perf()).maxDrawdownFrom, "2024-03-01");
  assert.equal((await perf()).maxDrawdownTo, "2024-07-01");
});

test("AND NOT ONE OF THOSE FIGURES IS NaN, Infinity OR undefined", async () => {
  /* A rate of zero or a missing one reaches this pass as a division, and the
     house rule is that none of the three ever reaches a screen. Asserted over
     the whole curve rather than the headline, because a single bad day is a
     notch in a chart that nothing explains. */
  const p = (await perf());
  for (const n of [p.currentValue, p.totalInvested, p.absoluteGain, p.dividendsReceived,
    p.twr, p.maxDrawdown, p.volatility]) {
    assert.ok(typeof n === "number" && Number.isFinite(n), `a figure came out as ${n}`);
  }
  for (const point of p.points) {
    assert.ok(Number.isFinite(point.value) && Number.isFinite(point.index),
      `the curve has a ${point.value}/${point.index} on ${point.date}`);
  }
});
