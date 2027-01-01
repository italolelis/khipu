import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { globalScope, scopeFor, type Scope } from "@/lib/scope";
import { returnsWindow } from "@/lib/returns-window";
import { loadTrades, type Performance } from "@/lib/performance";
import { createToken } from "@/services/tokens";
import { getPortfolioPage } from "@/services/portfolio";
import { sessionContext, systemContext } from "@/services/operation";
import { performancePointsToWire } from "@/api/handlers/portfolio";
import { loadDemo } from "../../../scripts/demo/load";
import { callApi } from "./harness";
import { assertNoHoles } from "./figure-guard";

/* ---------------------------------------------------------------------------
   THE DAILY SERIES OVER HTTP (#198). The points are the web chart's own: the
   Operation runs the same walk and the same window (`lib/returns-window.ts`),
   so what is proved is that nothing is recomputed, a day that leaves a position
   out says so and states no portfolio value, and a trade with no rate withholds
   exactly what the chart withholds. Invented values only; no network.
--------------------------------------------------------------------------- */

type Fig = { status: string; reason?: string; value?: number | { amount: number; currency: string } };
type Point = {
  date: string; value: Fig; invested: Fig; index: Fig; unpriced?: number; held?: number;
  priced_value?: { amount: number; currency: string };
};
type Series = {
  base_currency: string; period: string; points: Point[]; points_withheld?: string; warnings: string[];
  benchmark?: { symbol: string; label: string; points: Array<{ date: string; index: number }> };
};

async function user() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `pts-${scope.userId}@example.invalid` });
  return scope;
}

const bearer = async (scope: Scope) => {
  const t = await createToken(sessionContext(scope), {
    signIn: { auth: "off" }, name: "agent", permissions: ["khipu.portfolio.read"],
  });
  return { authorization: `Bearer ${t.secret}` };
};

const get = async (scope: Scope, query = "") =>
  callApi("GET", `/api/performance-points${query}`, { headers: await bearer(scope) });

/** The demo loads trades and no prices (the sync fetches them). Invented closes: one
    instrument's start late, so there are both whole days and days with a gap, and
    a benchmark of this reader's own, long enough to be plotted. */
async function priceTheDemo(scope: Scope) {
  const shared = globalScope().shared;
  const trades = await loadTrades(scope);
  const ids = [...new Set(trades.map((t) => t.securityId))];
  const tag = scope.userId.slice(0, 8);
  const days: string[] = [];
  for (let t = Date.parse(trades[0]!.date); t <= Date.now(); t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  const series = async (symbol: string, from: number) =>
    shared.prices.record(symbol, days.slice(from).map((date, i) => ({ date, close: 100 + (i % 17) })), "EUR");
  for (const [i, id] of ids.entries()) {
    const symbol = `PP${tag}${i}.TEST`;
    await shared.securities.upsert({ id, isin: null, name: id, assetClass: null });
    await shared.securities.resolve(id, {
      symbol, currency: "EUR", exchange: null, provider: "test", resolvedAt: days.at(-1)!,
    });
    await series(symbol, i === 0 ? 200 : 0);
  }
  await series(`PPB${tag}.TEST`, 0);
  await scope.store.settings.set("portfolio.benchmark", JSON.stringify({ symbol: `PPB${tag}.TEST`, label: "Test index" }));
}

test("FOR THE DEMO HOUSEHOLD THE POINTS ARE THE WEB CHART'S, FOR EVERY PERIOD", async () => {
  const scope = await user();
  await loadDemo(systemContext(scope), { today: new Date().toISOString().slice(0, 10) });
  await priceTheDemo(scope);
  const page = await getPortfolioPage(sessionContext(scope), { reading: "returns", params: {} });
  const p = page.performance!;
  assert.ok(p.points.some((x) => x.unpriced) && p.points.some((x) => !x.unpriced && x.value > 0), "both kinds of day");
  assert.ok(p.benchmark, "a benchmark is plotted");

  for (const period of ["all", "year", "month", "week"] as const) {
    const r = await get(scope, period === "all" ? "" : `?period=${period.toUpperCase()}`);
    assert.equal(r.status, 200);
    assertNoHoles(r.body);
    const b = r.body as Series;
    const win = returnsWindow(p.points, p.benchmark, period, new Date());
    assert.equal(b.period, period.toUpperCase());
    assert.deepEqual(b.points.map((x) => x.date), win.points.map((x) => x.date), period);
    win.points.forEach((w, i) => {
      const x = b.points[i]!;
      const drawn = w.unpriced ? x.priced_value! : x.value.value as { amount: number };
      assert.equal(drawn.amount, w.value);
      assert.equal((x.invested.value as { amount: number }).amount, w.invested);
      assert.equal(x.index.value, win.growth[i]!.value);
    });
    assert.deepEqual(b.benchmark?.points.map((x) => x.index), win.benchmark?.map((x) => x.value));
  }
});

test("A PERIOD THAT IS NOT ONE OF THE CHART'S IS REFUSED, AND NO TRADES SAYS WHY THERE ARE NO POINTS", async () => {
  const scope = await user();
  assert.equal((await get(scope, "?period=DECADE")).status, 400);
  const r = await get(scope);
  assert.equal(r.status, 200);
  const b = r.body as Series;
  assert.deepEqual(b.points, []);
  assert.match(b.points_withheld!, /no trades are recorded/);
});

const perf = (over: Partial<Performance> = {}): Performance => ({
  points: [
    { date: "2025-01-01", value: 1000, invested: 1000, index: 100 },
    { date: "2025-01-02", value: 400, invested: 1000, index: 101, unpriced: 2, held: 3 },
    { date: "2025-01-03", value: 1100, invested: 1000, index: 110 },
  ],
  twr: 10, mwr: { rate: 9 }, maxDrawdown: 0, volatility: 1, currentValue: 1100, totalInvested: 1000,
  absoluteGain: 100, dividendsReceived: 0, warnings: ["a gap"], byMonth: [], ...over,
});

const wire = (p: Performance, period: "all" | "day" = "all") => performancePointsToWire({
  currency: "EUR", period, performance: p, window: returnsWindow(p.points, p.benchmark, period, new Date()),
});

test("A DAY WITH AN UNPRICED POSITION IS NAMED, AND ITS PARTIAL VALUE IS NOT THE PORTFOLIO'S", () => {
  const w = wire(perf());
  assertNoHoles(w);
  const [whole, gap] = w.points as unknown as Point[];
  assert.deepEqual(whole!.value.value, { amount: 1000, currency: "EUR" });
  assert.ok(!("priced_value" in whole!) && !("unpriced" in whole!));
  assert.equal(gap!.value.status, "WITHHELD");
  assert.match(gap!.value.reason!, /2 of 3 held positions had no price on 2025-01-02/);
  assert.deepEqual([gap!.unpriced, gap!.held, gap!.priced_value], [2, 3, { amount: 400, currency: "EUR" }]);
  assert.deepEqual(w.warnings, ["a gap"]);
});

test("A TRADE WITH NO RATE WITHHOLDS WHAT THE CHART DOES NOT DRAW AND KEEPS THE VALUE LINE", () => {
  const w = wire(perf({ tradesWithheld: "a trade has no rate" }));
  const points = w.points as unknown as Point[];
  for (const x of points) {
    assert.deepEqual([x.invested.status, x.invested.reason], ["WITHHELD", "a trade has no rate"]);
    assert.deepEqual([x.index.status, x.index.reason], ["WITHHELD", "a trade has no rate"]);
  }
  assert.equal(points[2]!.value.status, "KNOWN");
});

test("A WINDOW WITH UNDER TWO DAYS IS EMPTY AND SAYS SO, NEVER THE WHOLE HISTORY", () => {
  const w = wire(perf(), "day");
  assert.deepEqual(w.points, []);
  assert.match(w.points_withheld!, /not enough days of history/i);
});
