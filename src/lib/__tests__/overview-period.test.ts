import assert from "node:assert/strict";
import { test } from "node:test";
import {
  choiceQuery, DEFAULT_CHOICE, parseChoice, phraseOf, PRESET_GROUPS, PRESET_LABEL, resolveChoice,
  totalsOfMonths, viewOf, type PeriodChoice,
} from "@/lib/overview-period";
import type { OverviewMonth } from "@/lib/overview-charts";

/* ---------------------------------------------------------------------------
   THE OVERVIEW'S TIMEFRAME: presets and custom ranges of months, resolved to the
   CLOSED months they cover. A running month, or one a broken bank left short,
   would read as a change in the finances, so it is never counted — and a window
   that reaches into one says so rather than quietly shrinking.
--------------------------------------------------------------------------- */

const TODAY = "2026-10-14";
/** Closed months Aug 2026 back to Jan 2025: September has ended but a bank holds it open. */
const closed = Array.from({ length: 20 }, (_, i) => new Date(Date.UTC(2026, 7 - i, 1)).toISOString().slice(0, 7));
const score = closed.slice(0, 12);

const resolved = (c: PeriodChoice) => {
  const r = resolveChoice(c, closed, TODAY, score);
  assert.ok("ids" in r, `${JSON.stringify(c)} withheld: ${JSON.stringify(r)}`);
  return r;
};
const withheld = (c: PeriodChoice, cl = closed) => {
  const r = resolveChoice(c, cl, TODAY, score);
  assert.ok("withheld" in r, `${JSON.stringify(c)} was not withheld`);
  return r.withheld;
};

test("THE LINK CARRIES THE CHOICE, AND ANYTHING UNREADABLE IS THE SCORE'S OWN WINDOW", () => {
  assert.deepEqual(parseChoice({}), DEFAULT_CHOICE);
  assert.deepEqual(DEFAULT_CHOICE, { preset: "12m" });
  assert.deepEqual(parseChoice({ period: "last-quarter" }), { preset: "last-quarter" });
  assert.deepEqual(parseChoice({ period: "bogus" }), DEFAULT_CHOICE);
  assert.deepEqual(parseChoice({ from: "2026-01", to: "2026-06" }), { from: "2026-01", to: "2026-06" });
  assert.deepEqual(parseChoice({ from: "2026-06", to: "2026-01" }), { from: "2026-01", to: "2026-06" }, "a backwards range is turned round");
  assert.deepEqual(parseChoice({ from: "2026-13", to: "2026-06" }), DEFAULT_CHOICE);
  assert.deepEqual(parseChoice({ period: ["3m", "6m"] }), { preset: "3m" });

  assert.deepEqual(choiceQuery(DEFAULT_CHOICE), {}, "the default leaves the URL clean");
  assert.deepEqual(choiceQuery({ preset: "last-year" }), { period: "last-year" });
  assert.deepEqual(choiceQuery({ from: "2026-01", to: "2026-06" }), { from: "2026-01", to: "2026-06" });
  for (const c of [{ preset: "6m" }, { from: "2025-03", to: "2025-09" }] as PeriodChoice[]) {
    assert.deepEqual(parseChoice(choiceQuery(c)), c, "a choice survives its own link");
  }
});

test("THE WINDOW READS AS WORDS IN A SENTENCE: 'over the last 12 months', 'over this year', 'over May–Jun 2026'", () => {
  assert.equal(phraseOf({ preset: "12m" }), "the last 12 months");
  assert.equal(phraseOf({ preset: "3m" }), "the last 3 months");
  assert.equal(phraseOf({ preset: "this-year" }), "this year");
  assert.equal(phraseOf({ preset: "last-month" }), "last month");
  assert.equal(phraseOf({ from: "2026-05", to: "2026-06" }), "May–Jun 2026");
});

test("THE PRESETS ARE THE PICKER'S THREE GROUPS, each with a label", () => {
  assert.deepEqual(PRESET_GROUPS, [["this-quarter", "this-year"], ["last-month", "last-quarter", "last-year"], ["3m", "6m", "12m"]]);
  for (const k of PRESET_GROUPS.flat()) assert.ok(PRESET_LABEL[k].length > 3);
});

test("THE DEFAULT IS THE SCORE'S YEAR EXACTLY, and the rolling windows count back from the newest closed month", () => {
  assert.deepEqual(resolved({ preset: "12m" }).ids, score);
  /* AND EXACTLY MEANS THE SCORE'S, NOT ITS OWN COUNT: where the score's year is
     not the newest twelve closed months, the default follows the score. */
  const scoresOwn = closed.slice(2, 12);
  const r = resolveChoice({ preset: "12m" }, closed, TODAY, scoresOwn);
  assert.ok("ids" in r && r.ids.join() === scoresOwn.join(), "the default window is the score's year, whatever it holds");
  assert.equal(resolved({ preset: "12m" }).span, "Sep 2025–Aug 2026");
  assert.deepEqual(resolved({ preset: "3m" }).ids, ["2026-08", "2026-07", "2026-06"]);
  assert.equal(resolved({ preset: "3m" }).span, "Jun–Aug 2026");
  assert.equal(resolved({ preset: "6m" }).span, "Mar–Aug 2026");
});

test("A CALENDAR WINDOW COUNTS ITS CLOSED MONTHS AND NAMES THE ONES STILL OPEN", () => {
  const year = resolved({ preset: "this-year" });
  assert.equal(year.span, "Jan–Aug 2026");
  assert.deepEqual(year.open, ["2026-09"], "September has ended and is not closed: said, not dropped silently");
  const quarter = resolved({ preset: "last-quarter" });
  assert.deepEqual(quarter.ids, ["2026-08", "2026-07"]);
  assert.deepEqual(quarter.open, ["2026-09"]);
  assert.equal(resolved({ preset: "last-year" }).span, "Jan–Dec 2025");
  assert.deepEqual(resolved({ preset: "last-year" }).open, []);
});

test("A WINDOW WITH NOTHING CLOSED IN IT SAYS WHY", () => {
  assert.match(withheld({ preset: "last-month" }), /Sep 2026 is not closed yet/);
  assert.match(withheld({ preset: "this-quarter" }), /no month of this quarter has ended yet/);
  assert.match(withheld({ from: "2026-09", to: "2026-09" }), /Sep 2026 is not closed yet/);
  assert.match(withheld({ from: "2023-01", to: "2023-06" }), /nothing is recorded for Jan–Jun 2023/);
  assert.match(withheld({ preset: "12m" }, []), /no month has closed yet/);
});

test("A RANGE THAT STARTS BEFORE WHAT IS READ SAYS SO, and never that nothing is recorded there", () => {
  const from = (c: PeriodChoice) => resolveChoice(c, closed, TODAY, score, "2025-01");
  const before = from({ from: "2024-02", to: "2024-04" });
  assert.ok("withheld" in before);
  assert.match(before.withheld, /Feb–Apr 2024 is out of reach/);
  assert.doesNotMatch(before.withheld, /nothing is recorded/);
  assert.deepEqual(before.beyond, ["2024-02", "2024-03", "2024-04"]);
  const across = from({ from: "2024-11", to: "2025-02" });
  assert.ok("ids" in across);
  assert.deepEqual(across.ids, ["2025-02", "2025-01"]);
  assert.deepEqual(across.beyond, ["2024-11", "2024-12"], "the months left out are named, not dropped");
  /* Every other window is untouched, a preset included. */
  for (const c of [{ preset: "last-year" }, { from: "2025-01", to: "2025-06" }] as PeriodChoice[]) {
    assert.deepEqual(from(c), resolveChoice(c, closed, TODAY, score));
  }
});

test("A CUSTOM RANGE IS ITS CLOSED MONTHS", () => {
  assert.equal(resolved({ from: "2026-02", to: "2026-04" }).span, "Feb–Apr 2026");
  const reach = resolved({ from: "2026-08", to: "2026-09" });
  assert.deepEqual(reach.ids, ["2026-08"]);
  assert.deepEqual(reach.open, ["2026-09"]);
  assert.deepEqual(resolveChoice({ from: "2026-10", to: "2026-12" }, closed, TODAY, score),
    { withheld: "no month of Oct–Dec 2026 has ended yet", short: "not over yet" }, "the running month and the future are not a window");
  const held = resolveChoice({ preset: "last-month" }, closed, TODAY, score);
  assert.ok("short" in held && held.short === "Sep 2026 not closed yet", "a preset's own line says why in a few words");
});

const m = (month: string, income: number, fixed: number, variable: number, invest: number,
  dayToDay: Array<[string, number]> = []): OverviewMonth =>
  ({ month, income, fixed, variable, invest, dayToDay: dayToDay.map(([label, amount]) => ({ label, amount })) });

test("A WINDOW'S VIEW SUMS ITS MONTHS AND NO OTHERS: the tiles' totals and both charts", () => {
  const months = [
    m("2026-08", 6_000, 1_800, 600, 1_200, [["Food", 400], ["Travel", 200]]),
    m("2026-07", 5_000, 1_800, 700, 0, [["Food", 700]]),
    m("2026-06", 9_000, 1_800, 500, 2_000, [["Travel", 500]]),
  ];
  const v = viewOf(months, ["2026-08", "2026-07"]);
  assert.deepEqual(v.year, {
    months: 2, ids: ["2026-08", "2026-07"], income: 11_000, fixed: 3_600, variable: 1_300, invest: 1_200, investedMonths: 1,
  });
  assert.deepEqual(v.flow.map((f) => f.month), ["2026-07", "2026-08"], "oldest first");
  assert.deepEqual(v.dayToDay, [{ label: "Food", amount: 1_100 }, { label: "Travel", amount: 200 }]);
  assert.deepEqual(totalsOfMonths(months.slice(0, 2)), v.year);
});
