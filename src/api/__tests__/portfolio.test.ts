import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { globalScope, scopeFor, type Scope } from "@/lib/scope";
import { valueHoldings } from "@/lib/prices/sync";
import { forgetPrices } from "@/storage/__tests__/shared-reset";
import { moneyWeighted, type Performance } from "@/lib/performance";
import { analysePortfolio, costOf, isCostUnknown } from "@/lib/portfolio";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import type { DividendsData, HoldingsData, PerformanceData } from "@/services/portfolio";
import { allocationToWire, dividendsToWire, holdingsToWire, performanceToWire } from "@/api/handlers/portfolio";
import { callApi } from "./harness";
import { assertNoHoles } from "./figure-guard";

/* ---------------------------------------------------------------------------
   THE PORTFOLIO OVER HTTP (khipu-private#251), through `callApi`, so every response is also
   checked against the spec. What is proved, in the order the ticket states it:

     - cost basis and market value are TWO FIELDS everywhere, and a position nobody
       has priced has the first and a WITHHELD second, with a reason;
     - the portfolio total waits for EVERY position to be priced (a part-priced
       total against a full cost base is a wrong gain) and then states itself;
     - the money-weighted return's withheld reason reaches the wire as the SOLVER
       stated it, one test per reason it can give;
     - a write answers what the real call answers, `dry_run=true` leaves the store
       AND the audit log as they were, and a real one is audited with its token;
     - a token never reads, or writes to, the other user's portfolio.

   Invented values only, and nothing here reaches the network. The price-feed and
   symbol-correction paths are in `prices.test.ts`.
--------------------------------------------------------------------------- */

type Fig = {
  status: string; reason?: string; provenance?: string; derived_from?: string[];
  value?: number | { amount: number; currency: string };
};

async function user(label = "pf") {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `${label}-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    sourceKey: `${label}-${scope.userId}`, name: "Broker", institution: null, kind: "brokerage", currency: "EUR",
  });
  return { scope, accountId: account.id };
}

const bearer = async (scope: Scope, permissions: Permission[]) => {
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { headers: { authorization: `Bearer ${t.secret}` }, tokenId: t.id };
};

/** Positions through the port, as an import would leave them. */
async function hold(
  scope: Scope, accountId: string,
  rows: Array<{ name: string; cost: number; marketValue?: number; shares?: number }>,
) {
  await scope.store.holdings.replace([accountId], rows.map((r) => ({
    accountId, name: r.name, value: r.cost, shares: r.shares ?? 10, isin: null, assetClass: "equity",
    ...(r.marketValue === undefined ? {} : {
      marketValue: r.marketValue, marketValueAsOf: "2026-01-02", marketValueSource: "provider",
    }),
  })));
  return scope.store.holdings.list();
}

const READ: Permission[] = ["khipu.portfolio.read"];
const WRITE: Permission[] = ["khipu.portfolio.read", "khipu.portfolio.write"];

type Item = {
  id: number; name: string; cost_basis: Fig; market_value: Fig; gain: Fig; market_value_source?: string;
  market_value_as_of?: string;
};
type HoldingList = { base_currency: string; items: Item[]; totals: Record<string, Fig | number> };

/* --------------------------------- holdings -------------------------------- */

test("COST BASIS AND MARKET VALUE ARE TWO FIELDS, AND AN UNPRICED POSITION HAS ONLY THE FIRST", async () => {
  const { scope, accountId } = await user();
  await hold(scope, accountId, [
    { name: "Priced Fund", cost: 1000, marketValue: 1200 },
    { name: "Unpriced Fund", cost: 500 },
  ]);
  const { headers } = await bearer(scope, READ);
  const r = await callApi("GET", "/api/holdings", { headers });
  assert.equal(r.status, 200);
  assertNoHoles(r.body);
  const b = r.body as HoldingList;
  const priced = b.items.find((i) => i.name === "Priced Fund")!;
  const unpriced = b.items.find((i) => i.name === "Unpriced Fund")!;

  assert.deepEqual(priced.cost_basis.value, { amount: 1000, currency: "EUR" });
  assert.deepEqual(priced.market_value.value, { amount: 1200, currency: "EUR" });
  assert.deepEqual(priced.gain.value, { amount: 200, currency: "EUR" });
  assert.equal(priced.market_value_source, "PROVIDER");

  // The unpriced one keeps its cost and does NOT borrow it as a value.
  assert.deepEqual(unpriced.cost_basis.value, { amount: 500, currency: "EUR" });
  assert.equal(unpriced.market_value.status, "WITHHELD");
  assert.match(unpriced.market_value.reason!, /no market value is recorded/);
  assert.equal(unpriced.gain.status, "WITHHELD");
  assert.ok(!("market_value_as_of" in unpriced), "no date is invented for a value nobody has");
});

test("THE TOTAL WAITS FOR EVERY POSITION TO BE PRICED, SAYS HOW MANY ARE NOT, AND THEN STATES ITSELF", async () => {
  const { scope, accountId } = await user();
  const rows = await hold(scope, accountId, [
    { name: "Priced Fund", cost: 1000, marketValue: 1200 },
    { name: "Unpriced Fund", cost: 500 },
  ]);
  const { headers } = await bearer(scope, WRITE);

  const before = (await callApi("GET", "/api/holdings", { headers })).body as HoldingList;
  assert.equal(before.totals.positions, 2);
  assert.deepEqual(before.totals.cost_basis, {
    status: "KNOWN", value: { amount: 1500, currency: "EUR" }, provenance: "REPORTED",
  });
  const part = before.totals.market_value as Fig;
  assert.equal(part.status, "WITHHELD");
  assert.match(part.reason!, /1 of 2 positions has no market price/);
  assert.equal((before.totals.gain as Fig).status, "WITHHELD");
  assert.equal((before.totals.gain_pct as Fig).status, "WITHHELD");

  const unpricedId = rows.find((h) => h.name === "Unpriced Fund")!.id;
  const set = await callApi("PUT", `/api/holdings/${unpricedId}/market-value`, {
    headers, json: { market_value: { amount: 450, currency: "EUR" } },
  });
  assert.equal(set.status, 200);

  const after = (await callApi("GET", "/api/holdings", { headers })).body as HoldingList;
  assertNoHoles(after);
  // 1200 + 450 = 1650 against 1500 paid: a gain of 150, ten per cent. Worked by hand.
  assert.deepEqual((after.totals.market_value as Fig).value, { amount: 1650, currency: "EUR" });
  assert.deepEqual((after.totals.gain as Fig).value, { amount: 150, currency: "EUR" });
  assert.equal((after.totals.gain_pct as Fig).value, 10);
  const manual = after.items.find((i) => i.name === "Unpriced Fund")!;
  assert.equal(manual.market_value_source, "MANUAL");
  assert.equal(manual.market_value.provenance, "REPORTED", "a figure a person typed is theirs, not Khipu's working");
  assert.equal(after.items.find((i) => i.name === "Priced Fund")!.market_value.provenance, "DERIVED");
});

test("ONE UNPRICED POSITION WITHHOLDS THE TOTAL MARKET VALUE, HOWEVER SMALL ITS SHARE", async () => {
  const { scope, accountId } = await user();
  await hold(scope, accountId, [
    { name: "Priced Fund", cost: 900, marketValue: 1000 },
    { name: "Tiny Unpriced Fund", cost: 4 },
  ]);
  const { headers } = await bearer(scope, READ);
  const b = (await callApi("GET", "/api/holdings", { headers })).body as HoldingList;
  const total = b.totals.market_value as Fig;
  assert.ok((b.totals.priced_coverage_pct as number) > 99.5, "the fixture is not past the coverage line");
  assert.equal(total.status, "WITHHELD", "a cost was summed into a total of market values");
  assert.match(total.reason!, /1 of 2 positions has no market price/);
});

test("A VALUE KEPT AFTER A NEWER ZERO CLOSE DOES NOT CLAIM TO COME FROM THE LATEST CLOSE", async () => {
  const { scope, accountId } = await user();
  await hold(scope, accountId, [{ name: "Delisted Fund", cost: 100 }]);
  const shared = globalScope().shared;
  const id = "name:delisted fund";
  await shared.securities.upsert({ id, isin: null, name: "Delisted Fund", assetClass: null });
  await shared.securities.resolve(id, {
    symbol: "APIDELISTED", currency: "EUR", exchange: null, provider: "test", resolvedAt: "2026-01-02",
  });
  /* Closes are shared rows: an earlier run's zero would be the latest before this run values anything. */
  await forgetPrices("APIDELISTED");
  await shared.prices.record("APIDELISTED", [{ date: "2026-01-02", close: 20 }], "EUR");
  await valueHoldings(scope);
  await shared.prices.record("APIDELISTED", [{ date: "2026-01-09", close: 0 }], "EUR");
  await valueHoldings(scope);

  const { headers } = await bearer(scope, READ);
  const b = (await callApi("GET", "/api/holdings", { headers })).body as HoldingList;
  const [item] = b.items;
  assert.deepEqual(item.market_value.value, { amount: 200, currency: "EUR" });
  assert.equal(item.market_value_as_of, "2026-01-02");
  assert.deepEqual(item.market_value.derived_from, ["the market value saved for this position"]);
  assert.deepEqual((b.totals.market_value as Fig).derived_from, ["the market value saved for each position"]);
});

test("AN EMPTY PORTFOLIO WITHHOLDS EVERY TOTAL, NEVER ZERO", async () => {
  const { scope } = await user();
  const { headers } = await bearer(scope, READ);
  const b = (await callApi("GET", "/api/holdings", { headers })).body as HoldingList;
  assertNoHoles(b);
  assert.deepEqual(b.items, []);
  for (const k of ["cost_basis", "market_value", "gain", "gain_pct"]) {
    assert.equal((b.totals[k] as Fig).status, "WITHHELD", k);
    assert.match((b.totals[k] as Fig).reason!, /no positions are recorded/, k);
  }
});

/* -------------------------------- allocation -------------------------------- */

test("ALLOCATION STATES SLICES AND CONCENTRATION, AND SAYS WHEN THERE IS NOTHING TO SPREAD", async () => {
  const { scope, accountId } = await user();
  const empty = await callApi("GET", "/api/allocation", { headers: (await bearer(scope, READ)).headers });
  assertNoHoles(empty.body);
  assert.equal((empty.body as { top_1_pct: Fig }).top_1_pct.status, "WITHHELD");

  await hold(scope, accountId, [
    { name: "Alpha Fund", cost: 750, marketValue: 750 },
    { name: "Beta Fund", cost: 250, marketValue: 250 },
  ]);
  const r = await callApi("GET", "/api/allocation", { headers: (await bearer(scope, READ)).headers });
  assertNoHoles(r.body);
  const b = r.body as {
    effective_total: Fig; top_1_pct: Fig; top_3_pct: Fig; herfindahl: Fig; priced_coverage_pct: number;
    by_broker: Array<{ label: string; weight_pct: number; positions: number; effective_value: { amount: number } }>;
  };
  assert.deepEqual(b.effective_total.value, { amount: 1000, currency: "EUR" });
  assert.equal(b.top_1_pct.value, 75);
  assert.equal(b.top_3_pct.value, 100);
  // 75² + 25² = 6250, the Herfindahl index of a 3:1 split.
  assert.equal(b.herfindahl.value, 6250);
  assert.equal(b.priced_coverage_pct, 100);
  assert.deepEqual(b.by_broker.map((s) => [s.label, s.weight_pct, s.positions]), [["Broker", 100, 2]]);
});

/* -------------------------------- performance ------------------------------- */

test("WITH NO TRADES EVERY RETURN IS WITHHELD AND SAYS WHY, BECAUSE TODAY'S SHARES AGAINST PAST PRICES IS A BACKTEST", async () => {
  const { scope } = await user();
  const r = await callApi("GET", "/api/performance", { headers: (await bearer(scope, READ)).headers });
  assert.equal(r.status, 200);
  assertNoHoles(r.body);
  const b = r.body as Record<string, Fig | unknown>;
  for (const k of ["twr", "twr_annualised", "mwr", "max_drawdown", "volatility", "current_value", "absolute_gain"]) {
    assert.equal((b[k] as Fig).status, "WITHHELD", k);
    assert.match((b[k] as Fig).reason!, /no trades are recorded/, k);
  }
  assert.deepEqual([b.benchmark, b.risk, b.by_month, b.warnings], [undefined, undefined, [], []]);
  assert.ok(!("benchmark" in b) && !("risk" in b), "nothing unknown is a silent null");
});

const performanceOf = (over: Partial<Performance> = {}): PerformanceData => ({
  currency: "EUR", benchmark: null,
  performance: {
    points: [
      { date: "2025-01-01", value: 1000, invested: 1000, index: 100 },
      { date: "2025-06-30", value: 1100, invested: 1000, index: 110 },
    ],
    twr: 10, twrAnnualised: undefined, mwr: { rate: 9.5 }, maxDrawdown: -4, maxDrawdownFrom: "2025-02-01",
    maxDrawdownTo: "2025-03-01", volatility: 12, currentValue: 1100, totalInvested: 1000,
    absoluteGain: 100, dividendsReceived: 20, warnings: ["one account cannot be rebuilt"], byMonth: [], ...over,
  },
});

test("THE MONEY-WEIGHTED RETURN'S WITHHELD REASON IS THE SOLVER'S OWN, WORD FOR WORD, FOR EACH OF ITS THREE", () => {
  /* Each reason is PRODUCED BY THE SOLVER, not retyped here, so this test cannot
     agree with a paraphrase: it compares the wire against whatever the solver said. */
  const flows = {
    tooFew: [{ date: "2025-01-01", amount: -100 }],
    oneWay: [{ date: "2025-01-01", amount: -100 }, { date: "2025-02-01", amount: -100 }],
    noFit: [{ date: "2025-01-01", amount: -100 }, { date: "2025-01-02", amount: 100000 }],
  };
  const seen = new Set<string>();
  for (const [name, f] of Object.entries(flows)) {
    const solved = moneyWeighted(f);
    assert.ok("withheld" in solved, `${name}: the fixture no longer makes the solver withhold`);
    seen.add(solved.withheld);
    const wire = performanceToWire(performanceOf({ mwr: solved }));
    assert.deepEqual(wire.mwr, { status: "WITHHELD", reason: solved.withheld }, name);
  }
  assert.equal(seen.size, 3, "the three conditions must be three different sentences");

  const known = performanceToWire(performanceOf({ mwr: { rate: 9.5 } })).mwr as Fig;
  assert.equal(known.status, "KNOWN");
  assert.equal(known.value, 9.5);
});

test("A HISTORY UNDER A YEAR IS NOT ANNUALISED, AND A VALUE THAT LEAVES A POSITION OUT IS NOT STATED", () => {
  const w = performanceToWire(performanceOf());
  assertNoHoles(w);
  assert.equal((w.twr as Fig).status, "KNOWN");
  assert.match((w.twr_annualised as Fig).reason!, /under a year/);
  assert.equal((w.current_value as Fig).status, "KNOWN");
  assert.deepEqual(w.warnings, ["one account cannot be rebuilt"]);

  const gap = performanceToWire(performanceOf({
    points: [
      { date: "2025-01-01", value: 1000, invested: 1000, index: 100 },
      { date: "2025-06-30", value: 600, invested: 1000, index: 110, unpriced: 2, held: 5 },
    ],
  }));
  assertNoHoles(gap);
  for (const k of ["current_value", "absolute_gain"] as const) {
    assert.equal((gap[k] as Fig).status, "WITHHELD", k);
    assert.match((gap[k] as Fig).reason!, /2 of 5 held positions had no price on 2025-06-30/, k);
  }
  assert.equal((gap.twr as Fig).status, "KNOWN", "the index is a chain of daily changes and carries the gap as a warning");
});

test("A NON-FINITE NUMBER FROM THE DOMAIN NEVER REACHES THE WIRE AS A VALUE", () => {
  const w = performanceToWire(performanceOf({ twr: NaN, volatility: Infinity }));
  assertNoHoles(w);
  assert.equal((w.twr as Fig).status, "WITHHELD");
  assert.equal((w.volatility as Fig).status, "WITHHELD");
});

test("MONTHS THAT WERE NOT MEASURED ARE NOT LISTED AS ZERO", () => {
  const w = performanceToWire(performanceOf({
    byMonth: [{
      year: 2025, total: 3, incomplete: true, cumulative: 3,
      months: [undefined, { pct: 1.5 }, { pct: 1.5, unpriced: 1, held: 4 }, ...Array(9).fill(undefined)],
    }],
  }));
  assert.deepEqual(w.by_month[0]!.months, [{ month: 2, pct: 1.5 }, { month: 3, pct: 1.5, unpriced: 1, held: 4 }]);
});

/* --------------------------------- dividends -------------------------------- */

async function payDividends(scope: Scope, accountId: string, payer: string, dates: string[]) {
  let n = 0;
  for (const date of dates) {
    await scope.store.transactions.create({
      accountId, date, amount: 10, currency: "EUR", description: `Dividend ${payer}`,
      counterparty: payer, externalId: `div-${payer}-${date}-${n++}`,
    });
  }
}

const MONTHS = ["2025-01-15", "2025-02-15", "2025-03-15", "2025-04-15", "2025-05-15", "2025-06-15"];

test("NO DIVIDENDS: THE TOTALS ARE WITHHELD WITH A REASON, AND THE LIST IS EMPTY", async () => {
  const { scope } = await user();
  const { headers } = await bearer(scope, READ);
  const r = await callApi("GET", "/api/dividends", { headers });
  assertNoHoles(r.body);
  const b = r.body as Record<string, Fig>;
  for (const k of ["total_received", "trailing_12_months", "projected_12_months"]) {
    assert.equal(b[k]!.status, "WITHHELD", k);
    assert.match(b[k]!.reason!, /no dividend or distribution is recorded yet/, k);
  }
  const p = await callApi("GET", "/api/dividend-payments", { headers });
  assert.deepEqual([(p.body as { items: unknown[] }).items, (p.body as { count: number }).count], [[], 0]);
});

test("DIVIDENDS: A PAYER'S CADENCE, AN HONEST PROJECTION, AND PAYMENTS PAGED NEWEST FIRST BY CURSOR", async () => {
  const { scope, accountId } = await user();
  await payDividends(scope, accountId, "ACME Corp", MONTHS);
  const { headers } = await bearer(scope, READ);

  const r = await callApi("GET", "/api/dividends", { headers });
  assertNoHoles(r.body);
  const b = r.body as {
    total_received: Fig; projected_12_months: Fig; yield_on_value_pct: Fig;
    payers: Array<{ name: string; payment_count: number; cadence: string; last_paid: string; open: boolean; confidence: string }>;
  };
  assert.deepEqual(b.total_received.value, { amount: 60, currency: "EUR" });
  assert.deepEqual(b.payers.map((p) => [p.name, p.payment_count, p.cadence, p.last_paid]),
    [["ACME Corp", 6, "MONTHLY", "2025-06-15"]]);
  assert.equal(b.yield_on_value_pct.status, "WITHHELD");
  if (b.projected_12_months.status === "KNOWN") {
    assert.equal(b.projected_12_months.provenance, "DERIVED", "a projection is Khipu's working, not a receipt");
  }

  const first = await callApi("GET", "/api/dividend-payments?limit=4", { headers });
  const p1 = first.body as { items: Array<{ on: string; payer: string; amount: { amount: number } }>; next?: string; count: number };
  assert.equal(p1.count, 6);
  assert.deepEqual(p1.items.map((i) => i.on), ["2025-06-15", "2025-05-15", "2025-04-15", "2025-03-15"]);
  assert.ok(p1.next, "a next link on all but the last page");

  const second = await callApi("GET", p1.next!, { headers });
  const p2 = second.body as { items: Array<{ on: string }>; next?: string };
  assert.deepEqual(p2.items.map((i) => i.on), ["2025-02-15", "2025-01-15"]);
  assert.equal(p2.next, undefined);

  const bad = await callApi("GET", "/api/dividend-payments?cursor=not-a-cursor", { headers });
  assert.equal(bad.status, 400);
  assert.equal((bad.body as { errors: Array<{ location: string }> }).errors[0]!.location, "query.cursor");
});

test("THE MAPPER NAMES A MISSING YIELD AND A PROJECTION WITH NOTHING TO PROJECT FROM", () => {
  const d: DividendsData = {
    currency: "EUR", empty: false,
    summary: {
      payers: [], totalReceived: 60, months: [], trailing12: 60, projected12: 0, calendar: [], yieldOnValue: undefined,
    },
  };
  const w = dividendsToWire(d);
  assertNoHoles(w);
  assert.match((w.projected_12_months as Fig).reason!, /no open position has an established payment rhythm/);
  assert.equal((w.total_received as Fig).status, "KNOWN");
});

test("A TOTAL THAT LEFT OUT A PAYMENT WITH NO RATE SAYS SO, AND ONE WITH NOTHING CONVERTED IS WITHHELD", () => {
  const base = { months: [], projected12: 0, calendar: [], yieldOnValue: undefined };
  const partial = dividendsToWire({
    currency: "EUR", empty: false,
    summary: { ...base, payers: [], totalReceived: 60, trailing12: 60, unconverted: 2 },
  });
  // With payers empty and something unconverted, nothing could be converted at all.
  assert.equal((partial.total_received as Fig).status, "WITHHELD");
  assert.match((partial.total_received as Fig).reason!, /2 payment-days in a currency with no published rate/);

  const payer = {
    name: "Alpha", payments: [], days: [], total: 60, count: 1, recentAverage: 60, cadence: "annual" as const,
    medianGapDays: 0, lastPaid: "2025-06-01", outliers: [], open: true, confidence: "low" as const,
  };
  const some = dividendsToWire({
    currency: "EUR", empty: false,
    summary: { ...base, payers: [payer], totalReceived: 60, trailing12: 60, unconverted: 1 },
  });
  assertNoHoles(some);
  const total = some.total_received as Fig & { provenance?: string; derived_from?: string[] };
  assert.equal(total.status, "KNOWN");
  assert.equal(total.provenance, "DERIVED");
  assert.match(total.derived_from!.join(" "), /excludes 1 payment-day in a currency with no published rate/);
});

/* ----------------------------------- lots ----------------------------------- */

async function buy(scope: Scope, accountId: string, securityId: string, date: string, quantity: number, amount: number, n: number) {
  await scope.store.transactions.create({
    accountId, date, amount, currency: "EUR", description: `Buy ${securityId}`,
    externalId: `lot-${securityId}-${n}`, securityId, quantity,
  });
}

test("LOTS: COST PER UNIT, HOW LONG HELD, PAGED BY CURSOR, AND NOTHING INVENTED WHERE NO HOLDING PERIOD IS KNOWN", async () => {
  const { scope, accountId } = await user();
  const sec = `TEST251${randomUUID().slice(0, 6).toUpperCase()}`;
  await buy(scope, accountId, sec, "2024-01-10", 2, -100, 1);
  await buy(scope, accountId, sec, "2024-06-10", 4, -240, 2);
  // An acquisition with nothing said about its cost is refused, and the count says so.
  await scope.store.transactions.create({
    accountId, date: "2024-07-01", amount: 0, currency: "EUR", description: `Transfer in ${sec}`,
    externalId: `lot-${sec}-3`, securityId: sec, quantity: 1,
  });
  const { headers } = await bearer(scope, READ);

  const r = await callApi("GET", `/api/lots?security_id=${sec}&limit=1`, { headers });
  assert.equal(r.status, 200);
  assertNoHoles(r.body);
  const p1 = r.body as {
    items: Array<{ acquired_on: string; quantity: number; unit_cost: { amount: number }; cost_basis: { amount: number };
      held_days: number }>;
    next?: string; count: number; refused_trades: number; as_of: string;
  };
  assert.equal(p1.count, 2);
  assert.equal(p1.refused_trades, 1);
  assert.deepEqual(p1.items.map((l) => [l.acquired_on, l.quantity, l.unit_cost.amount, l.cost_basis.amount]),
    [["2024-01-10", 2, 50, 100]]);
  assert.ok(p1.items[0]!.held_days > 365, "held for longer than a year by any date this runs");
  // No jurisdiction was configured: silence, not "not passed yet", and not a `false`.
  assert.ok(!("holding_period_passed" in p1.items[0]!) && !("passes_on" in p1.items[0]!));
  assert.ok(!("holding_period_years" in p1));

  const p2 = (await callApi("GET", p1.next!, { headers })).body as typeof p1;
  assert.deepEqual(p2.items.map((l) => [l.acquired_on, l.quantity, l.unit_cost.amount]), [["2024-06-10", 4, 60]]);
  assert.equal(p2.next, undefined);

  // A cursor belongs to the filter it was issued for.
  const wrong = await callApi("GET", `${p1.next!.replace(`security_id=${sec}`, "security_id=OTHER")}`, { headers });
  assert.equal(wrong.status, 400);
});

/* ----------------------------------- writes --------------------------------- */

const changes = async (scope: Scope) => (await scope.store.audit.list(50)).filter((r) => r.actor === "PAT");

test("A MANUAL MARKET VALUE: DRY RUN ANSWERS AS THE REAL CALL WOULD AND CHANGES NOTHING; THE REAL ONE IS AUDITED", async () => {
  const { scope, accountId } = await user();
  const [row] = await hold(scope, accountId, [{ name: "Hand Valued", cost: 800 }]);
  const { headers, tokenId } = await bearer(scope, WRITE);
  const body = { market_value: { amount: 950.5, currency: "EUR" } };

  const dry = await callApi("PUT", `/api/holdings/${row!.id}/market-value?dry_run=true`, { headers, json: body });
  assert.equal(dry.status, 200);
  assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
  assert.deepEqual((await scope.store.holdings.list())[0]!.marketValue, null, "the store is as it was");
  assert.equal((await changes(scope)).length, 0, "a preview leaves no audit row");

  const real = await callApi("PUT", `/api/holdings/${row!.id}/market-value`, { headers, json: body });
  assert.equal(real.status, 200);
  const { dry_run: _m, ...previewRest } = dry.body as Record<string, unknown>;
  void _m;
  assert.deepEqual(previewRest, real.body, "the preview is the real answer plus the marker");
  const stored = (await scope.store.holdings.list())[0]!;
  assert.deepEqual([stored.marketValue, stored.marketValueSource, stored.value], [950.5, "manual", 800],
    "stored as manual, and the cost basis untouched");
  const rows = await changes(scope);
  assert.deepEqual(rows.map((r) => [r.actor, r.actorId, r.operation, r.target]),
    [["PAT", tokenId, "setManualMarketValue", `holding:${row!.id}`]]);

  assert.equal((await callApi("DELETE", `/api/holdings/${row!.id}/market-value?dry_run=true`, { headers })).status, 200);
  assert.equal((await scope.store.holdings.list())[0]!.marketValue, 950.5, "a dry-run clear clears nothing");
  assert.equal((await callApi("DELETE", `/api/holdings/${row!.id}/market-value`, { headers })).status, 200);
  assert.equal((await scope.store.holdings.list())[0]!.marketValue, null);
});

test("A MARKET VALUE IS REFUSED IN ANOTHER CURRENCY OR BELOW ZERO, AND THE STORE IS UNTOUCHED", async () => {
  const { scope, accountId } = await user();
  const [row] = await hold(scope, accountId, [{ name: "Hand Valued", cost: 800 }]);
  const { headers } = await bearer(scope, WRITE);

  const usd = await callApi("PUT", `/api/holdings/${row!.id}/market-value`, {
    headers, json: { market_value: { amount: 900, currency: "USD" } },
  });
  assert.equal(usd.status, 422);
  assert.match((usd.body as { detail: string }).detail, /reporting currency, EUR; USD was given/);
  const neg = await callApi("PUT", `/api/holdings/${row!.id}/market-value`, {
    headers, json: { market_value: { amount: -1, currency: "EUR" } },
  });
  assert.equal(neg.status, 422);
  assert.equal((await scope.store.holdings.list())[0]!.marketValue, null);
});

test("A READ-ONLY TOKEN CANNOT WRITE, AND A WRITE-ONLY ONE CANNOT READ", async () => {
  const { scope, accountId } = await user();
  const [row] = await hold(scope, accountId, [{ name: "X", cost: 1 }]);
  const put = { market_value: { amount: 2, currency: "EUR" } };
  assert.equal((await callApi("PUT", `/api/holdings/${row!.id}/market-value`, {
    headers: (await bearer(scope, READ)).headers, json: put,
  })).status, 403);
  assert.equal((await callApi("GET", "/api/holdings", {
    headers: (await bearer(scope, ["khipu.portfolio.write"])).headers,
  })).status, 403);
  assert.equal((await callApi("GET", "/api/holdings")).status, 401);
});

/* -------------------------------- isolation --------------------------------- */

test("TWO USERS: A TOKEN NEVER READS OR WRITES THE OTHER'S PORTFOLIO, ON ANY OF THE READS", async () => {
  const alice = await user("alice");
  const bob = await user("bob");
  const sec = `ALICE251${randomUUID().slice(0, 6).toUpperCase()}`;
  const [aliceRow] = await hold(alice.scope, alice.accountId, [{ name: "Alices Secret Fund", cost: 4321.37, marketValue: 5000.73 }]);
  await buy(alice.scope, alice.accountId, sec, "2024-01-10", 2, -100, 1);
  await payDividends(alice.scope, alice.accountId, "Alices Payer", MONTHS);
  await hold(bob.scope, bob.accountId, [{ name: "Bobs Fund", cost: 10 }]);

  // PRECONDITION: Alice's data is in the store, so Bob's empty reads below are the scope's doing and not an empty table.
  assert.ok((await alice.scope.store.holdings.list()).some((h) => h.name === "Alices Secret Fund"));
  assert.ok((await alice.scope.store.reports.tradedSecurities()).some((t) => t.id === sec));
  const mine = (await bearer(alice.scope, WRITE)).headers;
  const bobs = (await bearer(bob.scope, WRITE)).headers;
  const own = JSON.stringify((await callApi("GET", "/api/holdings", { headers: mine })).body);
  assert.equal(own.includes("Alices Secret Fund"), true);
  // The figures below are secrets only if the API emits them verbatim: proven on Alice's own read.
  assert.ok(own.includes("4321.37") && own.includes("5000.73"), "Alice's own figures appear as written");

  for (const path of ["/api/holdings", "/api/allocation", "/api/performance", "/api/dividends",
    "/api/dividend-payments", "/api/lots", "/api/securities", "/api/benchmark"]) {
    const r = await callApi("GET", path, { headers: bobs });
    assert.equal(r.status, 200, path);
    const text = JSON.stringify(r.body);
    /* DECIMAL FIGURES, BECAUSE A BARE "5000" IS NOT A SECRET. Bob's own response
       carries ids that grow through a full run and random UUIDs; once his holding's
       id reached the thousands this matched "5000" in it and failed a release's CI
       on a leak that was not there. No id or UUID contains a ".", so these can only
       ever match Alice's actual figures. */
    for (const secret of ["Alices Secret Fund", "Alices Payer", sec, "4321.37", "5000.73"]) {
      assert.ok(!text.includes(secret), `${path} showed Bob something of Alice's: ${secret}`);
    }
  }

  // Bob cannot set, or clear, a value on Alice's position: it does not exist for him.
  const put = { market_value: { amount: 1, currency: "EUR" } };
  assert.equal((await callApi("PUT", `/api/holdings/${aliceRow!.id}/market-value`, { headers: bobs, json: put })).status, 404);
  assert.equal((await callApi("DELETE", `/api/holdings/${aliceRow!.id}/market-value`, { headers: bobs })).status, 404);
  assert.equal((await alice.scope.store.holdings.list())[0]!.marketValue, 5000.73);
  assert.equal((await changes(bob.scope)).length, 0, "a refused write leaves no audit row");
});

/* ----------------------------- the mapper, directly ------------------------- */

test("THE HOLDINGS MAPPER NEVER LETS COST STAND IN FOR A VALUE, WHATEVER THE DOMAIN HOLDS", () => {
  const summary = analysePortfolio([
    { id: 1, name: "A", value: 100, shares: 1, securityId: "A" },
    { id: 2, name: "B", value: 100, shares: 1, securityId: "B", marketValue: 300 },
  ]);
  const d: HoldingsData = {
    currency: "EUR", summary,
    rows: summary.positions.map((p) => ({ position: p, cost: p.value, costUnknown: false, assetClass: "Equity ETF", geography: "Global" })),
  };
  const wire = holdingsToWire(d);
  assertNoHoles(wire);
  for (const item of wire.items) {
    const cost = (item.cost_basis as Fig).value as { amount: number };
    const mv = item.market_value as Fig;
    assert.equal(cost.amount, 100);
    if (mv.status === "KNOWN") assert.equal((mv.value as { amount: number }).amount, 300);
    else assert.equal(mv.status, "WITHHELD");
  }
  assert.equal((allocationToWire(d).effective_total as Fig).status, "KNOWN");
});

test("A GAIN THAT LEAVES A COST-UNKNOWN POSITION OUT IS DERIVED, AND NAMES WHAT IT LEAVES OUT", () => {
  const summary = analysePortfolio([
    { id: 1, name: "A", value: 100, costBasis: 100, shares: 1, securityId: "A", marketValue: 150 },
    { id: 2, name: "Gamma", value: 0, costBasis: 0, shares: 5, securityId: "G", marketValue: 900 },
  ]);
  const d: HoldingsData = {
    currency: "EUR", summary,
    rows: summary.positions.map((p) => ({
      position: p, cost: p.value, costUnknown: p.name === "Gamma", assetClass: "Equity ETF", geography: "Global",
    })),
  };
  const wire = holdingsToWire(d);
  assertNoHoles(wire);

  const gain = wire.totals.gain as Fig;
  assert.equal(gain.status, "KNOWN");
  assert.equal((gain.value as { amount: number }).amount, 50, "the unknown-cost position's value was counted as gain");
  assert.equal(gain.provenance, "DERIVED");
  assert.match(JSON.stringify(gain.derived_from), /excludes Gamma/);

  const own = wire.items.find((i) => i.name === "Gamma")!.gain as Fig;
  assert.equal(own.status, "WITHHELD");
  assert.match(String(own.reason), /not derivable from the imported history/);
});

test("A COST-UNKNOWN COIN HAS NO COST BASIS OR GAIN ON THE WIRE, ITS CARRIED VALUE IS NOT ONE", () => {
  const summary = analysePortfolio([
    { id: 1, name: "A", value: 100, costBasis: 100, shares: 1, securityId: "A", marketValue: 150 },
    { id: 2, name: "Coin", value: 100, shares: 2, securityId: "coin:X", assetClass: "crypto", marketValue: 180 },
  ]);
  const d: HoldingsData = {
    currency: "EUR", summary,
    rows: summary.positions.map((p) => ({
      position: p, cost: costOf(p), costUnknown: isCostUnknown(p), assetClass: "Equity ETF", geography: "Global",
    })),
  };
  const wire = holdingsToWire(d);
  assertNoHoles(wire);
  const coin = wire.items.find((i) => i.name === "Coin")!;
  assert.equal((coin.gain as Fig).status, "WITHHELD");
  assert.equal((coin.gain_pct as Fig).status, "WITHHELD");
  assert.equal((coin.cost_basis as Fig).status, "WITHHELD");
  assert.match(String((coin.cost_basis as Fig).reason), /not derivable/);
  const cost = wire.totals.cost_basis as Fig;
  assert.equal((cost.value as { amount: number }).amount, 100, "the carried value was summed as a cost");
  assert.match(JSON.stringify(cost.derived_from), /excludes Coin/);
});

test("A PORTFOLIO WHERE EVERY COST IS UNKNOWN HAS NO TOTAL COST BASIS, NOT A KNOWN ZERO", () => {
  /* FOUND IN VALIDATION. The total is the sum over the positions whose cost is known,
     and with none the sum is an empty one: a KNOWN 0 beside a portfolio that cost
     something. Withheld, with the reason, as a position's own cost already is. */
  const summary = analysePortfolio([
    { id: 1, name: "Coin A", value: 100, shares: 2, securityId: "coin:A", assetClass: "crypto", marketValue: 180 },
    { id: 2, name: "Coin B", value: 40, shares: 1, securityId: "coin:B", assetClass: "crypto", marketValue: 60 },
  ]);
  const d: HoldingsData = {
    currency: "EUR", summary,
    rows: summary.positions.map((p) => ({
      position: p, cost: costOf(p), costUnknown: isCostUnknown(p), assetClass: "Equity ETF", geography: "Global",
    })),
  };
  assert.ok(summary.positions.every((p) => isCostUnknown(p)), "the fixture is not all cost-unknown");
  const wire = holdingsToWire(d);
  assertNoHoles(wire);
  const cost = wire.totals.cost_basis as Fig;
  assert.equal(cost.status, "WITHHELD", "an empty sum was sent as a known cost");
  assert.ok(String(cost.reason ?? "").length > 0, "withheld with no reason");
  assert.equal(cost.value, undefined, "a withheld figure carried a value");
  assert.equal((wire.totals.gain as Fig).status, "WITHHELD");
});

test("A HOLDING WITH NO ID OR SECURITY KEY IS REFUSED, NEVER SENT AS 0 OR AN EMPTY STRING", () => {
  for (const holding of [
    { name: "A", value: 100, shares: 1, securityId: "A" }, // no id
    { id: 1, name: "B", value: 100, shares: 1 }, // no security key
  ]) {
    const summary = analysePortfolio([holding]);
    const d: HoldingsData = {
      currency: "EUR", summary,
      rows: summary.positions.map((p) => ({ position: p, cost: p.value, costUnknown: false, assetClass: "Equity ETF", geography: "Global" })),
    };
    assert.throws(() => holdingsToWire(d), /refusing to invent/);
  }
});
