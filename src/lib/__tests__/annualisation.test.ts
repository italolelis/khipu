import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { annualisedVol, MIN_ANNUALISATION_SPAN, TRADING_DAYS } from "../returns";

/* ---------------------------------------------------------------------------
   Annualisation counts what the series observed, instead of assuming a year.

   THE FIGURE WAS RIGHT FOR A REASON NOBODY WROTE DOWN. Volatility was scaled by
   √252 — a trading year — and that was correct only because of two facts a long
   way from the arithmetic: a security does not move at a weekend, and this app
   drops a day with no move from the series. So a calendar year of securities
   yielded roughly 252 observations, and the constant matched what was there by
   coincidence rather than by construction.

   A COIN MOVES ON A SUNDAY. The moment one is in the curve the same calendar
   year yields roughly 365 observations, still annualised as if there were 252,
   and the reported figure comes out about a sixth too low. There is no shape to
   that failure: no NaN, no dash, no empty tile. A plausible percentage in the
   tile the reader is about to rebalance on.

   So the constant is replaced by the observed density — how many observations
   the series actually holds, over the period it actually spans. The two tests
   that matter are opposite in sign:

     no weekend observations   the figure the constant produced, unchanged. This
                               is what makes the change safe to make at all.
     an observation every day  proportionally higher, by exactly the ratio the
                               old constant was wrong by.

   The second is also the mutation guard: put `252` back where the count goes
   and it turns red.
--------------------------------------------------------------------------- */

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const round = (n: number, dp = 4) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Every calendar day in `[from, to]`, inclusive. */
function calendarDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += DAY) out.push(iso(t));
  return out;
}

/**
 * The shape of a real trading calendar: weekdays, less the days an exchange is
 * shut.
 *
 * THE HOLIDAYS ARE NOT DECORATION. Weekdays alone come to 261 in a year, and
 * 261 is not 252 — the nine-day gap between them is exactly the public holidays
 * every exchange keeps, and it is the whole reason the constant was 252 in the
 * first place. A fixture of bare weekdays would sit 1.7% above the constant and
 * the safety property below would read as broken when it is the fixture that is
 * wrong. Dropping one weekday in 28 lands on 252.2 a year, which is a trading
 * calendar to within a rounding error.
 */
function tradingDays(from: string, to: string): string[] {
  const weekdays = calendarDays(from, to)
    .filter((d) => { const wd = new Date(d).getUTCDay(); return wd !== 0 && wd !== 6; });
  return weekdays.filter((_, i) => i % 28 !== 27);
}

/** Those dates, alternating ±1% — deterministic, and its deviation is 1%. */
const dated = (dates: string[]) =>
  dates.map((date, i) => ({ date, r: i % 2 ? -0.01 : 0.01 }));

/**
 * What the hardcoded constant produced, for the same returns.
 *
 * A DELIBERATE SECOND COPY of arithmetic that is normally forbidden a second
 * copy. The property under test is "the same figure as before", so before has
 * to be written down somewhere that a change to the implementation cannot move.
 */
function underTheConstant(returns: number[]): number {
  if (returns.length < 2) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((a, b) => a + (b - mean) ** 2, 0) / (returns.length - 1);
  return Math.sqrt(variance) * Math.sqrt(252) * 100;
}

test("THE SAFETY PROPERTY: a series with no weekend observations reports what it reported before", () => {
  /* The criterion that makes this change shippable: nothing that trades on a
     trading calendar is rescaled by it. Three years of one, ±1% a day. The
     observed density comes out at 252.2 rather than exactly 252, because a
     trading year is not exactly 252 days either — so the claim is equality at
     the precision the tile prints, plus a bound an order of magnitude tighter.

     WHAT THIS DOES NOT PROMISE. A broad portfolio is not on a trading
     calendar: it can observe about 260 days a year, not 252, because many
     instruments across several exchanges with FX underneath leave almost no
     weekday quiet, so the holidays that make 261 weekdays into 252 trading days
     never arrive. Its reported volatility would move by a couple of percent —
     the constant's 2% error surfacing, not this fixture's guarantee failing. Recorded in `GLOSSARY.md` under Observation. */
  const days = tradingDays("2020-01-01", "2022-12-31");
  assert.equal(days.length, 756, "three years of a trading calendar");

  const observed = annualisedVol(dated(days));
  const before = underTheConstant(dated(days).map((o) => o.r));

  assert.equal(round(observed, 1), round(before, 1),
    `the tile would change from ${round(before, 1)}% to ${round(observed, 1)}%`);
  assert.ok(Math.abs(observed / before - 1) < 0.002,
    `and it does not merely round the same: ${observed} vs ${before}`);
});

test("A SERIES THAT MOVES EVERY DAY IS ANNUALISED AS ONE, which is the sixth the constant was losing", () => {
  /* Crypto's whole effect on this figure. Same daily deviation as the trading
     calendar above, observed on Saturdays and Sundays too — so a year of it
     holds 365 observations, not 252, and the annualised figure is higher by
     exactly √(365.25/252).

     THE MUTATION GUARD. Put the constant back where the observation count goes
     and this ratio collapses to 1. */
  const days = calendarDays("2020-01-01", "2022-12-31");
  const observed = annualisedVol(dated(days));
  const before = underTheConstant(dated(days).map((o) => o.r));

  assert.equal(round(observed / before, 4), round(Math.sqrt(365.25 / TRADING_DAYS), 4));
  assert.ok(observed / before > 1.19, `about a sixth low is the size of the bug: ${observed / before}`);
});

test("the two calendars disagree, and that disagreement is the entire point", () => {
  /* Stated as one assertion rather than inferred from the two above: the same
     ±1% daily move is a calmer year on a trading calendar than on a calendar
     one, because there are fewer moves in the year. Under the old constant
     these two were identical, and that identity was the bug. */
  const trading = annualisedVol(dated(tradingDays("2020-01-01", "2022-12-31")));
  const every = annualisedVol(dated(calendarDays("2020-01-01", "2022-12-31")));
  assert.ok(every > trading * 1.15, `${every} should be well clear of ${trading}`);
});

test("A SERIES TOO SHORT TO SPAN A PERIOD FALLS BACK, rather than dividing by zero or inventing a density", () => {
  /* Ten moves inside a week is not evidence that the market trades 500 times a
     year, and every observation landing on one date is a division by zero. Both
     are answered the same way: below a month of span there is no density to
     read, so the assumed trading year stands — which is also exactly what this
     series reported before the change. */
  const oneDate = Array.from({ length: 10 }, (_, i) => ({ date: "2024-03-01", r: i % 2 ? -0.01 : 0.01 }));
  const v = annualisedVol(oneDate);
  assert.ok(Number.isFinite(v), `a zero span must not divide by zero: ${v}`);
  assert.equal(round(v, 9), round(underTheConstant(oneDate.map((o) => o.r)), 9));

  const oneWeek = dated(calendarDays("2024-03-01", "2024-03-07"));
  assert.equal(round(annualisedVol(oneWeek), 9), round(underTheConstant(oneWeek.map((o) => o.r)), 9));

  // Nothing to measure between is not a volatility of zero percent by accident;
  // it is the same answer the function has always given.
  assert.equal(annualisedVol([{ date: "2024-03-01", r: 0.01 }]), 0);
  assert.equal(annualisedVol([]), 0);
});

test("the span threshold is where it says it is, not a day either side", () => {
  // Counted inclusively: first and last day both belong to the period spanned.
  const spanning = (n: number) =>
    dated(calendarDays("2024-01-01", iso(Date.parse("2024-01-01") + (n - 1) * DAY)));
  const under = spanning(MIN_ANNUALISATION_SPAN - 1);
  const over = spanning(MIN_ANNUALISATION_SPAN);

  assert.equal(round(annualisedVol(under), 9), round(underTheConstant(under.map((o) => o.r)), 9),
    "just short of the threshold, the assumed year still stands");
  assert.ok(annualisedVol(over) > underTheConstant(over.map((o) => o.r)) * 1.15,
    "just past it, a series moving every day is annualised as one");
});

test("dropping a day nobody looked at no longer moves the figure", () => {
  /* A PROPERTY THE OLD CONSTANT DID NOT HAVE, and worth pinning because it
     removes a judgement call from the number. `compareRisk` and
     `computePerformance` both drop days on which nothing moved; under √252 that
     rule was load-bearing, because leaving the zeros in deflated the deviation
     while the annualisation stayed put. Counting observations cancels it: the
     zeros add nothing to the sum of squares and nothing to the period spanned,
     so they raise the count and lower the deviation in the same proportion.

     The figure is now a property of the moves and the calendar they happened
     on, rather than of how the day set was filtered on the way in. */
  const days = calendarDays("2020-01-01", "2022-12-31");
  const moves = dated(days);
  // Every fifth day, nothing happened. Once kept as a zero, once dropped.
  const kept = moves.map((o, i) => (i % 5 === 4 ? { ...o, r: 0 } : o));
  const dropped = kept.filter((o) => o.r !== 0);

  assert.ok(Math.abs(annualisedVol(kept) / annualisedVol(dropped) - 1) < 0.005,
    `${annualisedVol(kept)} vs ${annualisedVol(dropped)}`);
});

/* ---------------------------------------------------------------------------
   And one rule a running test cannot check. Prior art: `react-hazards.test.ts`.
--------------------------------------------------------------------------- */

const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== "__tests__") sourceFiles(path, out);
    } else if (/\.tsx?$/.test(path)) out.push(path);
  }
  return out;
}

test("ONLY ONE PLACE ANNUALISES, because two would be two answers to the same question", () => {
  /* The portfolio's own volatility and each side of the benchmark comparison all
     go through `annualisedVol`. They did not always: this arithmetic was once
     written twice, the two copies were fed different day sets, and the same stat
     row printed two different figures for "your volatility". A second copy now
     would additionally be a copy that still believes in a trading year.

     Detected as its shape — a square root taken of a period count. */
  const annualising = /Math\.sqrt\(\s*(?:252\b|365\.25|TRADING_DAYS|[A-Za-z_$][\w$]*(?:PerYear|PER_YEAR))/;
  const offenders = sourceFiles(SRC)
    .filter((f) => !f.endsWith(join("lib", "returns.ts")))
    .filter((f) => annualising.test(readFileSync(f, "utf8")))
    .map((f) => f.replace(SRC, "src"));

  assert.deepEqual(offenders, [],
    `annualisation belongs to returns.ts alone:\n${offenders.join("\n")}`);
});
