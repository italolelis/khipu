import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor, globalScope } from "@/lib/scope";
import {
  convert, convertibleCurrencies, currencyOptions, fxRatesFrom, isKnownCurrency,
  normaliseCurrency, rateOn, type FxRates,
} from "@/lib/money/currency";
import { netWorth, emergencyRunway } from "@/lib/selectors";
import type { FinanceData } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Currency, and the 1:1 assumption that used to hide inside every total.

   The interesting assertions are not "does the arithmetic work". They are:

     · does an unconvertible amount stay OUT of the total, rather than being
       added at par, and
     · does the caller find out that happened?

   A conversion function that returns its input when it has no rate is the
   original bug with a nicer name, so that case is tested first.

   AND SINCE khipu-private#153, ONE MORE: does `convert` answer from its ARGUMENTS. It used
   to read a row from the database per conversion while looking like arithmetic,
   which is what made it callable from pure code and what would have made the
   async sweep spread from the data layer into `sumLoansInBase`. The table is a
   parameter now, and the tests below hand it tables the database does not
   contain — which is the only way to show the connection is not consulted.

   khipu-private#149: THE FIXTURES BELOW WERE `db.$client.prepare("INSERT OR REPLACE …")`,
   ONE ROW AT A TIME. `shared.fx.record` is the port's write for the same
   table and REPLACES on conflict for the identical reason the raw SQL did —
   `src/domain/global.ts` § Fx.record argues it.

   AND ONE TEST LEFT THE FILE RATHER THAN MOVING ONTO THE PORT. "THE LOADED
   TABLE ANSWERS EXACTLY WHAT THE RETIRED QUERY ANSWERED" is a differential
   against a RETIRED RAW SQL STATEMENT, so it has to run that statement to mean
   anything — it is SQLite-only in substance, not merely in spelling. A file is
   the unit a `test-pg: sqlite-only` declaration applies to, so it went to
   `../money/__tests__/fx-sql.test.ts`, which is declared already and for the
   same reason, rather than that declaration spreading to this file and taking
   thirty dual-adapter assertions off Postgres with it. The CHF series below is
   still planted HERE, because `fx_rates` is one shared table and the suite runs
   in one process per file: the rates are in the database either way, and moving
   them would mean two files claiming the same currency.
--------------------------------------------------------------------------- */

// Units of quote per 1 EUR, as Frankfurter publishes them.
await globalScope().shared.fx.record([
  { quote: "USD", date: "2025-06-30", rate: 1.1 },
  { quote: "USD", date: "2025-01-31", rate: 1.05 },
  { quote: "CHF", date: "2025-06-30", rate: 0.93 },
]);

/* MORE CHF DATES, FOR THE DIFFERENTIAL TEST AND FOR NOTHING ELSE.
   It compares the loaded table against the SQL the old lookup ran, and what it
   has to probe is the boundaries between published dates — so it needs a series
   with several of them rather than whatever a sibling suite happened to leave
   in this global table. CHF is planted here and read nowhere else; the rates
   the arithmetic tests use are built by hand and are not these.

   khipu-private#149 MOVED THE TEST AND LEFT THE FIXTURE, which is the right way round and
   worth saying because it looks like an oversight. `fx_rates` carries no user
   id — it is one table every scope shares — so a series planted by any file in
   the run is a series the differential walks, and the property that test asserts
   is "stronger the more the suite plants and never weaker". Two files planting
   CHF would be two files silently overwriting one another's boundaries. */
await globalScope().shared.fx.record(
  ([
    ["2024-03-01", 0.95], ["2024-09-02", 0.94], ["2025-02-03", 0.96], ["2025-12-01", 0.92],
  ] as const).map(([date, rate]) => ({ quote: "CHF", date, rate })),
);

/**
 * The same three rates, as a table built by hand.
 *
 * NOT LOADED FROM THE DATABASE, DELIBERATELY. These are the arithmetic tests,
 * and the arithmetic is now a function of what it was handed — building the
 * table here is what makes that visible, and what stops a sibling suite
 * planting a rate from changing an answer asserted in this file.
 */
const RATES: FxRates = fxRatesFrom([
  { quote: "USD", date: "2025-06-30", rate: 1.1 },
  { quote: "USD", date: "2025-01-31", rate: 1.05 },
  { quote: "CHF", date: "2025-06-30", rate: 0.93 },
]);

/* Compared to the cent, not to the bit: 110/1.1 is 99.99999999999999 in binary
   floating point, and a test that demands exactness there is testing IEEE 754
   rather than the conversion. */
const near = (got: number | null, want: number) =>
  assert.ok(got != null && Math.abs(got - want) < 0.005, `expected ~${want}, got ${got}`);

test("no rate means null, never the unconverted amount", () => {
  /* THE WHOLE POINT. Returning the input would make every total silently
     wrong in exactly the way this module exists to prevent, and the caller
     would have no way to tell a converted figure from an unconverted one. */
  assert.equal(convert(100, "ZWL", "EUR", "2025-06-30", RATES), null);
  assert.equal(convert(100, "EUR", "ZWL", "2025-06-30", RATES), null);
});

test("conversion goes through EUR and is not off by an inversion", () => {
  // 110 USD at 1.1 USD per EUR is 100 EUR. Getting this backwards yields 121,
  // which is plausible enough to survive a glance.
  near(convert(110, "USD", "EUR", "2025-06-30", RATES), 100);
  near(convert(100, "EUR", "USD", "2025-06-30", RATES), 110);

  // Cross-rate: 110 USD → 100 EUR → 93 CHF, with EUR as the pivot.
  near(convert(110, "USD", "CHF", "2025-06-30", RATES), 93);

  assert.equal(convert(50, "EUR", "EUR", "2025-06-30", fxRatesFrom([])), 50,
    "same currency must be untouched, and must not need a rate to be");
});

test("the rate used is the one on or before the date, not today's", () => {
  /* Converting history at today's rate smears currency moves into what looks
     like performance. February has no published rate, so January's stands. */
  near(convert(105, "USD", "EUR", "2025-02-15", RATES), 100);
  near(convert(110, "USD", "EUR", "2025-06-30", RATES), 100);

  // Before any published rate there is no honest answer.
  assert.equal(convert(105, "USD", "EUR", "2020-01-01", RATES), null);
});

test("CONVERT ANSWERS FROM ITS ARGUMENT, NOT FROM THE DATABASE", () => {
  /* The acceptance criterion of khipu-private#153, and the only way to assert it is to make
     the two disagree. `ZWL` has no row in fx_rates and never will — it is the
     code this suite uses for "unconvertible". `USD` has one, planted above.

     So: a table that prices ZWL must convert it, and a table that omits USD
     must refuse it. The old implementation would have got both backwards. */
  const onlyZwl = fxRatesFrom([{ quote: "ZWL", date: "2020-01-01", rate: 4 }]);

  assert.equal(convert(400, "ZWL", "EUR", "2025-06-30", onlyZwl), 100,
    "a rate the caller supplied was ignored in favour of the database");
  assert.equal(convert(100, "USD", "EUR", "2025-06-30", onlyZwl), null,
    "a rate the caller did NOT supply was read out of the database anyway");

  // And the same arguments give the same answer, every time.
  for (let i = 0; i < 3; i++) {
    assert.equal(convert(400, "ZWL", "EUR", "2025-06-30", onlyZwl), 100);
  }
});

test("`rateOn` is a lookup against the table it was given, and walks backwards", () => {
  assert.equal(rateOn(RATES, "USD", "2025-06-30"), 1.1);
  assert.equal(rateOn(RATES, "USD", "2025-03-01"), 1.05, "the later rate leaked backwards in time");
  assert.equal(rateOn(RATES, "USD", "2024-12-31"), null, "a rate was invented before any existed");
  assert.equal(rateOn(RATES, "ZWL", "2025-06-30"), null);

  // The pivot is the pivot by definition, not by a row.
  assert.equal(rateOn(fxRatesFrom([]), "EUR", "1999-01-01"), 1);
});

test("the table owns its own ordering, so rows may arrive in any order", () => {
  /* `rateOn` binary-searches. An unsorted series does not fail — it answers
     confidently and wrongly, which is the worst available outcome — so the
     ordering is established once, where the table is built. */
  const shuffled = fxRatesFrom([
    { quote: "USD", date: "2025-06-30", rate: 1.1 },
    { quote: "USD", date: "2024-01-01", rate: 0.9 },
    { quote: "USD", date: "2025-01-31", rate: 1.05 },
  ]);
  assert.equal(rateOn(shuffled, "USD", "2024-06-01"), 0.9);
  assert.equal(rateOn(shuffled, "USD", "2025-02-01"), 1.05);
  assert.equal(rateOn(shuffled, "USD", "2026-01-01"), 1.1);
});

test("a zero or non-finite rate is NO rate, and does not fall back to an older one", () => {
  /* Dividing by it gives Infinity or NaN, and either one on screen is a bug.
     Falling back to the previous rate would be worse than refusing: a figure
     that looks right, computed from a rate nobody published for that date. */
  const broken = fxRatesFrom([
    { quote: "USD", date: "2025-01-31", rate: 1.05 },
    { quote: "USD", date: "2025-06-30", rate: 0 },
  ]);
  assert.equal(rateOn(broken, "USD", "2025-06-30"), null);
  assert.equal(convert(100, "USD", "EUR", "2025-06-30", broken), null);
  // The older, good rate is still the answer for a date it covers.
  assert.equal(rateOn(broken, "USD", "2025-02-01"), 1.05);
});

test("pence are pounds, wherever they turn up", () => {
  assert.equal(normaliseCurrency("GBp"), "GBP");
  assert.equal(normaliseCurrency("GBX"), "GBP");
  assert.equal(normaliseCurrency("USD"), "USD");
});

test("ONE ALIAS TABLE, and every lookup goes through it on both sides", () => {
  /* GBp is London quoting pence; USDT and USDC stand in for USD, which is what
     lets a coin with no euro pair be converted at all. A second copy of this
     rule is how `trackedCurrencies` came to know about GBp and not about USDT
     — so the rate table is keyed on the REAL currency and both the quote and
     the target are normalised on the way in. */
  const usd = fxRatesFrom([{ quote: "USD", date: "2025-01-01", rate: 2 }]);

  assert.equal(rateOn(usd, "USDT", "2025-06-30"), 2, "a stablecoin found no USD rate");
  assert.equal(rateOn(usd, "USDC", "2025-06-30"), 2);
  assert.equal(convert(200, "USDT", "EUR", "2025-06-30", usd), 100);
  assert.equal(convert(100, "EUR", "USDC", "2025-06-30", usd), 200);

  /* THE SHORT-CIRCUIT SEES THROUGH THE ALIAS ON BOTH SIDES. Converting USD into
     USDT is converting it into USD, so it must not take the long way round and
     must not need a rate at all. */
  assert.equal(convert(600, "USD", "USDT", "2025-01-01", fxRatesFrom([])), 600);
  assert.equal(convert(600, "GBp", "GBP", "2025-01-01", fxRatesFrom([])), 600);
});

test("the offered currencies come from ISO, not from a list in this repo", async () => {
  const user = "cur70000-1111-4111-8111-dddddddddddd";
  const scope = scopeFor(user);
  await scope.store.users.ensure({ email: "cur@example.invalid" });
  await scope.store.accounts.create({
    sourceKey: "cur-usd", name: "Dollars", kind: "checking", currency: "USD",
  });

  const opts = (await currencyOptions(scope));
  // Far more than anyone would hand-maintain, which is the point.
  assert.ok(opts.length > 100, `only ${opts.length} currencies offered`);
  assert.ok(isKnownCurrency("BRL") && isKnownCurrency("brl"));
  assert.ok(!isKnownCurrency("XYZ"));

  // In use first, so a picker opens on the currencies that matter here.
  assert.equal(opts[0]!.code, "USD");
  assert.equal(opts[0]!.inUse, true);
  assert.equal(opts.find((o) => o.code === "USD")!.name, "US Dollar");

  // Convertibility is reported, not assumed — a currency with no rate must be
  // selectable and must be marked.
  const convertible = (await convertibleCurrencies(globalScope()));
  assert.ok(convertible.has("EUR"), "the pivot must always be convertible");
  const noRate = opts.find((o) => !o.convertible);
  assert.ok(noRate, "every currency claimed to be convertible, which cannot be true");
});

test("a foreign balance is converted into the totals, not counted at par", () => {
  /* THE BUG THIS REPLACES: net worth summed `balance` regardless of currency,
     so $1,100 counted as €1,100 instead of €1,000 — about 10% too much here,
     ~12% at real rates, with nothing on screen to suggest it. */
  const data = {
    accounts: [
      { id: "a", name: "Euro", kind: "checking", currency: "EUR", balance: 1000, baseBalance: 1000 },
      { id: "b", name: "Dollar", kind: "checking", currency: "USD", balance: 1100, baseBalance: 1000 },
    ],
    holdings: [], properties: [], pensions: [], loans: [],
  } as unknown as FinanceData;

  const nw = netWorth(data);
  assert.equal(nw.liquid, 2000, "the dollar account was counted at par");
  assert.equal(nw.unconvertible.length, 0);

  const runway = emergencyRunway(data, 500);
  assert.equal(runway.liquid, 2000, "the runway used unconverted balances");
});

test("an unconvertible balance is excluded AND reported", () => {
  /* Excluding it silently would understate net worth just as badly as
     including it at par overstates it. The only honest option is to leave it
     out of the number and name it beside the number. */
  const data = {
    accounts: [
      { id: "a", name: "Euro", kind: "checking", currency: "EUR", balance: 1000, baseBalance: 1000 },
      { id: "b", name: "Zim", kind: "checking", currency: "ZWL", balance: 999, baseBalance: null },
    ],
    holdings: [], properties: [], pensions: [], loans: [],
  } as unknown as FinanceData;

  const nw = netWorth(data);
  assert.equal(nw.liquid, 1000, "an amount with no rate was added to the total anyway");
  assert.equal(nw.unconvertible.length, 1);
  assert.equal(nw.unconvertible[0]!.name, "Zim");
  assert.equal(nw.unconvertible[0]!.currency, "ZWL",
    "the reader cannot act on this without knowing which currency is missing");
});

/** Scope import kept honest — the module is used from scoped code paths. */
test("currency options are per user, so one user's currencies are not another's", async () => {
  const a = "cur7aaaa-2222-4222-8222-eeeeeeeeeeee";
  const b = "cur7bbbb-3333-4333-8333-ffffffffffff";
  const scopeA = scopeFor(a);
  const scopeB = scopeFor(b);
  await scopeA.store.users.ensure({ email: "cura@example.invalid" });
  await scopeB.store.users.ensure({ email: "curb@example.invalid" });
  await scopeA.store.accounts.create({
    sourceKey: "cura-chf", name: "Swiss", kind: "checking", currency: "CHF",
  });

  assert.equal((await currencyOptions(scopeA))[0]!.code, "CHF",
    "the user's own currency was not first");
  assert.equal((await currencyOptions(scopeA)).find((o) => o.code === "CHF")!.inUse, true);

  /* For someone who does not hold CHF it must not be marked in use. It may
     still sort early — it is convertible, and convertible currencies are
     alphabetical after the in-use ones — so asserting on POSITION here would
     be testing the alphabet. `inUse` is the flag that actually leaks. */
  assert.equal((await currencyOptions(scopeB)).find((o) => o.code === "CHF")!.inUse, false,
    "one user's account currency was marked in-use for another user");
  assert.ok(scopeB);
});
