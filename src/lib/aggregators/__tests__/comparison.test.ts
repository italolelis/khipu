import assert from "node:assert/strict";
import { test } from "node:test";
import type { RouteComparison } from "@/domain/aggregator";
import {
  compareAccount, comparisonWindow, differences, verdict, PASS_MIN_COMPARISONS, PASS_MIN_DAYS,
} from "@/lib/aggregators/comparison";

/* ---------------------------------------------------------------------------
   THE COMPARISON'S ARITHMETIC (#85, ADR-0016 condition 2), PURE. What a run
   records for an account, which differences it names, and when the verdict
   passes. Figures are invented.
--------------------------------------------------------------------------- */

const line = (over: Partial<RouteComparison> = {}): RouteComparison => ({
  accountId: "a1", day: "2026-11-02", comparedOn: "2026-11-03",
  apiRows: 2, apiSum: -10, aggregatorRows: 2, aggregatorSum: -10,
  apiBalance: null, aggregatorBalance: null, ...over,
});

const names = new Map([["a1", "Current"], ["a2", "Savings"]]);

test("THE WINDOW IS THE LAST NINETY DAYS AT MOST, AND NO EARLIER THAN THE SYNC ASKED FOR", () => {
  assert.deepEqual(comparisonWindow("2026-12-09", undefined), { from: "2026-09-11", to: "2026-12-09" });
  assert.deepEqual(comparisonWindow("2026-12-09", "2026-01-01"), { from: "2026-09-11", to: "2026-12-09" });
  assert.deepEqual(comparisonWindow("2026-12-09", "2026-12-01"), { from: "2026-12-01", to: "2026-12-09" });
});

test("A RUN RECORDS ONLY THE DAYS EITHER FEED HAS ROWS ON, AND SKIPS DAYS ANOTHER ROUTE OWNS", () => {
  const out = compareAccount({
    accountId: "a1", comparedOn: "2026-12-09", from: "2026-12-01", to: "2026-12-09",
    api: new Map([["2026-12-02", { rows: 1, sum: -5 }], ["2026-12-03", { rows: 1, sum: -7 }]]),
    aggregator: [
      { date: "2026-12-02", amount: -5 }, { date: "2026-12-04", amount: 3 },
      { date: "2026-11-20", amount: 99 },
    ],
    ownedElsewhere: (day) => day === "2026-12-03",
    balance: { day: "2026-12-09", api: null, aggregator: null },
  });
  assert.deepEqual(out.map((l) => l.day), ["2026-12-02", "2026-12-04"],
    "no record for a quiet day, for another Route's day, or for a day before the window");
  assert.deepEqual(out[1], {
    accountId: "a1", day: "2026-12-04", comparedOn: "2026-12-09", apiRows: 0, apiSum: 0,
    aggregatorRows: 1, aggregatorSum: 3, apiBalance: null, aggregatorBalance: null, apiInternal: 0, aggregatorInternal: 0,
  });
});

test("SUMS ARE KEPT TO THE CENT, SO FLOATING POINT NEVER MAKES A DIFFERENCE", () => {
  const out = compareAccount({
    accountId: "a1", comparedOn: "2026-12-09", from: "2026-12-01", to: "2026-12-09",
    api: new Map([["2026-12-02", { rows: 3, sum: 0.1 + 0.2 }]]),
    aggregator: [{ date: "2026-12-02", amount: 0.3 }, { date: "2026-12-02", amount: 0 }, { date: "2026-12-02", amount: 0 }],
    ownedElsewhere: () => false,
    balance: { day: "2026-12-09", api: null, aggregator: null },
  });
  assert.equal(out[0]?.apiSum, 0.3);
  assert.deepEqual(differences(out[0]!), []);
});

test("A BALANCE IS RECORDED ON ITS DAY EVEN WHEN NO ROW FELL ON IT", () => {
  const out = compareAccount({
    accountId: "a1", comparedOn: "2026-12-09", from: "2026-12-01", to: "2026-12-09",
    api: new Map(), aggregator: [], ownedElsewhere: () => false,
    balance: { day: "2026-12-09", api: 250, aggregator: 250 },
  });
  assert.equal(out.length, 1);
  assert.equal(out[0]?.day, "2026-12-09");
  assert.deepEqual(differences(out[0]!), []);
});

test("A DIFFERENCE IS NAMED: ROWS, SUM, AND A BALANCE THE NEW ROUTE DID NOT MATCH OR DID NOT GIVE", () => {
  assert.deepEqual(differences(line()), []);
  assert.deepEqual(differences(line({ aggregatorRows: 1 })), ["rows"]);
  assert.deepEqual(differences(line({ aggregatorSum: -9.99 })), ["sum"]);
  assert.deepEqual(differences(line({ apiBalance: 100, aggregatorBalance: 100.01 })), ["balance"]);
  assert.deepEqual(differences(line({ apiBalance: 100, aggregatorBalance: 100 })), []);
  assert.deepEqual(differences(line({ apiBalance: 100, aggregatorBalance: null })), ["balance-withheld"],
    "the API gave a figure and the bank connection did not: switching would lose it");
  assert.deepEqual(differences(line({ apiBalance: null, aggregatorBalance: 100 })), [],
    "more than the old Route gave is not a difference");
});

/** One comparison per listed day, each with one clean line unless the day is in `bad`. */
const runs = (days: string[], bad: Record<string, Partial<RouteComparison>> = {}): RouteComparison[] =>
  days.map((d) => line({ comparedOn: d, day: d, ...(bad[d] ?? {}) }));

const NOV = ["2026-11-24", "2026-11-26", "2026-11-28", "2026-11-30"];
const DEC = ["2026-12-01", "2026-12-02", "2026-12-04", "2026-12-06", "2026-12-08", "2026-12-09"];

test("THE VERDICT NEEDS TEN COMPARISONS ON DISTINCT DAYS, OVER FOURTEEN, SPANNING A MONTH-END", () => {
  assert.equal(PASS_MIN_COMPARISONS, 10);
  assert.equal(PASS_MIN_DAYS, 14);
  const v = verdict(runs([...NOV, ...DEC]), names);
  assert.equal(v.passed, true);
  assert.equal(v.matching, 10);
  assert.equal(v.firstDay, "2026-11-24");
  assert.equal(v.lastDay, "2026-12-09");
  assert.equal(v.spanDays, 16);
  assert.equal(v.spansMonthEnd, true);
  assert.equal(v.differences, 0);
});

test("NINE COMPARISONS, A SHORT SPAN, OR NO MONTH-END EACH HOLD IT BACK, AND SAY WHICH", () => {
  const nine = verdict(runs([...NOV, ...DEC].slice(1)), names);
  assert.equal(nine.passed, false);
  assert.equal(nine.matching, 9);
  assert.equal(nine.needs.find((n) => n.key === "comparisons")?.met, false);

  const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06",
    "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
  const short = verdict(runs(days), names);
  assert.equal(short.matching, 10);
  assert.equal(short.spanDays, 10);
  assert.deepEqual(short.needs.filter((n) => !n.met).map((n) => n.key), ["span", "monthEnd"]);

  const noEnd = verdict(runs(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06",
    "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-20"]), names);
  assert.equal(noEnd.spanDays, 20);
  assert.deepEqual(noEnd.needs.filter((n) => !n.met).map((n) => n.key), ["monthEnd"]);
});

test("SEVERAL SYNCS ON ONE DAY ARE ONE COMPARISON, AND SEVERAL LINES ARE ONE RUN", () => {
  const v = verdict([
    line({ comparedOn: "2026-12-01", day: "2026-11-29" }), line({ comparedOn: "2026-12-01", day: "2026-11-30" }),
    line({ comparedOn: "2026-12-01", accountId: "a2", day: "2026-11-30" }),
  ], names);
  assert.equal(v.comparisons, 1);
  assert.equal(v.matching, 1);
});

test("A DIFFERENCE ENDS THE CLEAN STREAK: EVERY COMPARISON THAT COUNTS MUST MATCH", () => {
  const all = [...NOV, ...DEC];
  const v = verdict(runs(all, { "2026-11-30": { aggregatorRows: 1, day: "2026-11-27" } }), names);
  assert.equal(v.passed, false, "ten matched in total, but not ten since the difference");
  assert.equal(v.comparisons, 10);
  assert.equal(v.matching, 6);
  assert.equal(v.firstDay, "2026-12-01");
  assert.equal(v.differences, 1);
  assert.equal(v.lastDifference?.comparedOn, "2026-11-30");
  assert.equal(v.lastDifference?.sentence, "Current on 2026-11-27: 2 rows through the API and 1 through the bank connection.");
});

test("ONE ACCOUNT DIFFERING MAKES THE WHOLE COMPARISON A DIFFERENCE", () => {
  const v = verdict([
    line({ comparedOn: "2026-12-01" }),
    line({ comparedOn: "2026-12-01", accountId: "a2", aggregatorSum: -3, apiSum: -4 }),
  ], names);
  assert.equal(v.matching, 0);
  assert.equal(v.differences, 1);
  assert.match(v.lastDifference?.sentence ?? "", /^Savings on 2026-11-02: the sums are -4\.00 through the API and -3\.00 through the bank connection\.$/);
});

test("NO COMPARISON YET IS NOT A PASS, AND SAYS NOTHING WAS COMPARED", () => {
  const v = verdict([], names);
  assert.equal(v.passed, false);
  assert.equal(v.comparisons, 0);
  assert.equal(v.firstDay, null);
  assert.equal(v.lastDifference, null);
  assert.match(v.summary, /^Not compared yet/);
  assert.equal(verdict([], names, "Example Bank").summary, "Not compared yet: sync Example Bank to compare the bank connection with the API.");
  assert.doesNotMatch(v.summary, /bunq/);
});

test("THE SUMMARY STATES THE COUNTS", () => {
  const v = verdict(runs([...NOV, ...DEC]), names);
  assert.equal(v.summary, "Passed: 10 matching comparisons on distinct days over 16 days, spanning a month-end.");
  const part = verdict(runs(NOV), names);
  assert.equal(part.summary, "4 of 10 matching comparisons, over 7 of 14 days, no month-end yet.");
});
