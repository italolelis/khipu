import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { mockNavigation, render, text } from "./render";

mockNavigation("/portfolio");

const { Performance, performanceStats } = await import("@/components/portfolio/Performance");
import type { Performance as Perf } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   A trade with no rate (khipu-private#162) takes its money out of the walk and leaves its
   quantity in, so the invested series, the rebased growth index and every
   window return built on them are wrong — while each point's VALUE stays right.
   The component must draw none of the broken figures and say why, where they
   would have been.
--------------------------------------------------------------------------- */

const REASON = "a USD trade on 2024-03-01 has no stored rate, so what you paid in cannot be totalled";

const point = (date: string, value: number, invested: number, index: number) =>
  ({ date, value, invested, index, held: 1, unpriced: 0 });

const perf = (over: Partial<Perf> = {}): Perf => ({
  points: [
    point("2024-01-01", 100, 100, 100),
    point("2024-06-01", 130, 100, 110),
    point("2024-12-01", 150, 100, 120),
  ],
  twr: 20, twrAnnualised: 20, mwr: { rate: 20 }, maxDrawdown: -5, volatility: 8,
  currentValue: 150, totalInvested: 100, absoluteGain: 50, dividendsReceived: 0,
  warnings: [], byMonth: [],
  benchmark: {
    symbol: "ACWI", label: "World index", totalReturn: 10,
    points: [
      { date: "2024-01-01", index: 100, traded: true },
      { date: "2024-12-01", index: 105, traded: true },
    ],
  },
  ...over,
} as unknown as Perf);

/** The reading as the page puts it together: its tiles, then its charts. */
const draw = (p: Perf) => render(createElement("div", null, performanceStats(p, "EUR"), createElement(Performance, { p, currency: "EUR" })));

test("a withheld trade draws no invested line, growth chart or benchmark badge, and says why", () => {
  const read = text(draw(perf({ tradesWithheld: REASON })));
  assert.match(read, /a USD trade on 2024-03-01 has no stored rate/);
  assert.doesNotMatch(read, /Value and money paid in|Paid in/);
  assert.doesNotMatch(read, /start at 100|starting at 100/);
  assert.doesNotMatch(read, /Your investments/);
  assert.doesNotMatch(read, /ahead of|behind/i);
  assert.doesNotMatch(read, /World index/);
  assert.doesNotMatch(read, /NaN/);
  /* The value is right on its own, so the value line stays. */
  assert.match(read, /Portfolio value/);
});

test("without the reason, the same data draws the invested series and the growth chart", () => {
  const read = text(draw(perf()));
  assert.match(read, /Value and money paid in/);
  assert.match(read, /Paid in/, "the line names itself");
  assert.match(read, /Ahead of World index by 15\.0% over/, "20 against 5, over the days both cover");
  assert.match(read, /Both start at 100/);
  assert.doesNotMatch(read, /no stored rate/);
});
