import assert from "node:assert/strict";
import { test } from "node:test";
import type { BenchmarkSeries } from "../performance";
import type { ValuePoint } from "../returns";
import { returnsWindow, type ReturnsKey } from "../returns-window";
import { RETURNS_SCOPE } from "../time-range";

/* Ahead of UTC on purpose: the cutoff is a UTC day, so a local-day slice would
   land a day off here and fail. node:test runs each file in its own process. */
process.env.TZ = "Pacific/Auckland";

const KEYS: ReturnsKey[] = ["day", "week", "month", "year", "all"];
const NOW = new Date("2026-10-04T12:00:00Z");
const CUTOFF: Record<ReturnsKey, string> = {
  day: "2026-10-03", week: "2026-09-27", month: "2026-09-04", year: "2025-10-04", all: "2025-01-01",
};

function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const points = (dates: string[]): ValuePoint[] =>
  dates.map((date, i) => ({ date, value: 1000 + i * 3, invested: 1000 + i, index: 100 * 1.001 ** i }));

const HISTORY = points(days("2025-01-01", "2026-10-04"));

function bench(dates: string[]): BenchmarkSeries {
  const pts = dates.map((date, i) => ({ date, index: 100 * 1.0005 ** i }));
  return { symbol: "IDX", label: "Index", points: pts, totalReturn: pts.at(-1)!.index - 100 };
}

const BENCH = bench(days("2025-01-01", "2026-10-04"));

function assertNoJunk(w: ReturnType<typeof returnsWindow>) {
  const nums = [w.twr, w.benchTwr, ...w.growth.map((g) => g.value), ...(w.benchmark ?? []).map((g) => g.value)];
  for (const n of nums.filter((x) => x !== undefined)) assert.ok(Number.isFinite(n), `finite, got ${n}`);
  assert.ok(!/NaN|undefined|Infinity/.test(w.scope));
}

test("each window starts at its explicit cutoff and its growth index starts at 100", () => {
  for (const key of KEYS) {
    const w = returnsWindow(HISTORY, BENCH, key, NOW);
    assert.equal(w.tooLittle, false, key);
    assert.equal(w.cutoff, CUTOFF[key], `${key} cutoff`);
    assert.equal(w.points[0].date, CUTOFF[key], `${key} first date`);
    assert.equal(w.points.at(-1)!.date, "2026-10-04");
    assert.equal(w.growth[0].value, 100, `${key} first rebased value`);
    assert.equal(w.growth.length, w.points.length);
    assertNoJunk(w);
  }
});

test("the window sizes are 2, 8, 31, 366 and the whole history", () => {
  assert.deepEqual(KEYS.map((k) => returnsWindow(HISTORY, BENCH, k, NOW).points.length), [2, 8, 31, 366, HISTORY.length]);
});

test("the window TWR is the index move from the window's first point", () => {
  const w = returnsWindow(HISTORY, BENCH, "week", NOW);
  const first = w.points[0].index;
  const last = w.points.at(-1)!.index;
  assert.ok(Math.abs(w.twr - (last / first - 1) * 100) < 1e-9);
  assert.equal(returnsWindow(HISTORY, BENCH, "all", NOW).twr, (HISTORY.at(-1)!.index / HISTORY[0].index - 1) * 100);
});

test("the benchmark is rebased to 100 at the window start with a finite TWR, for all five options", () => {
  for (const key of KEYS) {
    const w = returnsWindow(HISTORY, BENCH, key, NOW);
    assert.ok(w.benchmark, `${key} has a benchmark`);
    assert.equal(w.benchmark[0].value, 100, `${key} first benchmark value`);
    assert.equal(w.benchmark[0].date, CUTOFF[key]);
    assert.ok(w.benchTwr !== undefined && Number.isFinite(w.benchTwr), `${key} benchmark TWR`);
    assert.ok(Math.abs(w.benchTwr - (w.benchmark.at(-1)!.value - 100)) < 1e-9);
  }
});

test("no benchmark at all is absent, for all five options, never 0", () => {
  for (const key of KEYS) {
    const w = returnsWindow(HISTORY, undefined, key, NOW);
    assert.equal(w.benchmark, undefined, key);
    assert.equal(w.benchTwr, undefined, key);
    assertNoJunk(w);
  }
});

test("a benchmark with one point in the window is absent there and present where it has two", () => {
  const late = bench(["2026-10-04"]);
  const dayWindow = returnsWindow(HISTORY, late, "day", NOW);
  assert.equal(dayWindow.benchmark, undefined);
  assert.equal(dayWindow.benchTwr, undefined);
  const lateTwo = bench(["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"]);
  assert.ok(returnsWindow(HISTORY, lateTwo, "day", NOW).benchmark);
  assert.equal(returnsWindow(HISTORY, lateTwo, "all", NOW).benchmark![0].value, 100);
});

test("a Day window with under two points is the too-little state, never the whole history", () => {
  for (const history of [
    points(days("2025-01-01", "2026-10-01")), // stale: nothing on or after the cutoff
    points(days("2025-01-01", "2026-10-03")).slice(0, -1).concat(points(["2026-10-03"])), // one point in the window
    points(["2026-10-04"]),
  ]) {
    const w = returnsWindow(history, BENCH, "day", NOW);
    assert.equal(w.tooLittle, true);
    assert.deepEqual(w.points, []);
    assert.deepEqual(w.growth, []);
    assert.equal(w.benchmark, undefined);
    assert.equal(w.benchTwr, undefined);
    assert.equal(w.scope, RETURNS_SCOPE.day);
    assertNoJunk(w);
  }
});

test("the scope comes from the shared table, and All's own words are the whole history", () => {
  for (const key of KEYS.filter((k) => k !== "all")) {
    assert.equal(returnsWindow(HISTORY, BENCH, key, NOW).scope, RETURNS_SCOPE[key as Exclude<ReturnsKey, "all">]);
  }
  assert.equal(returnsWindow(HISTORY, BENCH, "all", NOW).scope, "the whole history");
});

test("an empty history is the too-little state for every option", () => {
  for (const key of KEYS) {
    const w = returnsWindow([], BENCH, key, NOW);
    assert.equal(w.tooLittle, true, key);
    assertNoJunk(w);
  }
});

test("the inputs are not mutated", () => {
  const before = structuredClone({ HISTORY, BENCH });
  for (const key of KEYS) returnsWindow(HISTORY, BENCH, key, NOW);
  assert.deepEqual({ HISTORY, BENCH }, before);
});
