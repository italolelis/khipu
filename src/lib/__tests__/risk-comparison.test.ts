import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRisk, MIN_OVERLAP } from "../returns";

/* ---------------------------------------------------------------------------
   Volatility and drawdown, portfolio against benchmark.

   THE ONLY REASON THIS FUNCTION EXISTS IS THE INTERSECTION RULE, and the reason
   the rule needs a test rather than a comment is that breaking it produces an
   answer that looks exactly like the right one. "You: 24.1%. FTSE All-World:
   11.3%." is a sentence a reader will act on, and it is meaningless if the
   first figure covers March 2020 and the second does not. There is no shape to
   the wrong answer — no NaN, no dash, no missing tile — so nothing but an
   assertion will ever catch it.

   Hence the fixture below: a portfolio that lived through a violent year the
   benchmark has no prices for, and a calm stretch they share. Measured over
   what they share, they are identical. Measured naively, the portfolio looks
   twice as risky as the index it actually tracked.
--------------------------------------------------------------------------- */

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * A series from a list of daily returns, starting at 100 on `from`.
 *
 * Consecutive CALENDAR days, matching how `performance.ts` builds its index —
 * one point per day, including the ones nothing traded on.
 */
function series(from: string, returns: number[]): Array<{ date: string; index: number }> {
  const out = [{ date: from, index: 100 }];
  let t = Date.parse(from), index = 100;
  for (const r of returns) {
    t += DAY;
    index *= 1 + r;
    out.push({ date: iso(t), index });
  }
  return out;
}

/** Alternating ±`size`, `n` long. Deterministic, and its stddev is `size`. */
const zigzag = (n: number, size: number) =>
  Array.from({ length: n }, (_, i) => (i % 2 ? -size : size));

const round = (n: number, dp = 4) => Math.round(n * 10 ** dp) / 10 ** dp;

/**
 * A violent year the benchmark was not priced through, then a calm stretch it
 * was. The calm stretch is the only honest comparison in here.
 */
function fixture() {
  const violent = zigzag(400, 0.05);            // ±5% a day, for over a year
  const calm = zigzag(400, 0.01);               // ±1% a day
  const portfolio = series("2020-01-01", [...violent, ...calm]);
  // The benchmark's prices begin where the calm stretch does.
  const shared = portfolio[violent.length]!.date;
  const benchmark = series(shared, calm);
  return { portfolio, benchmark, shared };
}

test("BOTH FIGURES COME FROM THE DAYS BOTH SERIES COVER, never from either alone", () => {
  /* The criterion this ticket exists for. Over the shared stretch these two
     series are the same series, so every figure must match. Over their own
     full histories the portfolio is five times as volatile — and that number
     compares 2020 against a period that does not include it. */
  const { portfolio, benchmark } = fixture();
  const r = compareRisk(portfolio, benchmark, "An index")!;

  assert.ok(r, "a 400-day overlap is plenty to compare");
  assert.equal(round(r.portfolio.volatility), round(r.benchmark.volatility));
  assert.equal(round(r.portfolio.maxDrawdown), round(r.benchmark.maxDrawdown));

  /* And the figures are the CALM ones, not the violent ones. Asserted against
     the arithmetic rather than a literal: ±1% daily, annualised over the days
     the series actually observes. If the violent stretch leaked in, this is out
     by a factor of five.

     365.25 RATHER THAN 252, and the difference is the point of the
     annualisation change rather than an adjustment to make this pass. `series`
     builds one point per CALENDAR day and this fixture moves on every one of
     them — weekends included — so it is a series that trades every day and is
     now annualised as one. A trading calendar still lands on the old figure;
     `annualisation.test.ts` is where that property is pinned. */
  assert.equal(round(r.portfolio.volatility, 1), round(0.01 * Math.sqrt(365.25) * 100, 1));
});

test("the window is reported, so the comparison can be checked rather than trusted", () => {
  const { portfolio, benchmark, shared } = fixture();
  const r = compareRisk(portfolio, benchmark, "An index")!;
  assert.equal(r.from, shared);
  assert.equal(r.to, portfolio.at(-1)!.date);
  assert.equal(r.days, 400);
});

test("A DRAWDOWN OUTSIDE THE SHARED WINDOW IS NOT THE BENCHMARK'S FAULT, or the portfolio's", () => {
  /* Drawdown is a peak-to-trough over a period, so it inherits the same trap as
     volatility and one more: it must be rebased to the start of the overlap. A
     peak reached before the benchmark existed would otherwise measure every
     later day against a high the comparison cannot see. */
  const crash = [...zigzag(20, 0.01), -0.5, ...zigzag(379, 0.01)];
  const portfolio = series("2020-01-01", [...crash, ...zigzag(400, 0.01)]);
  const benchmark = series(portfolio[crash.length]!.date, zigzag(400, 0.01));

  const r = compareRisk(portfolio, benchmark, "An index")!;

  /* Measured over the whole portfolio the drawdown is the crash, near −50%.
     Measured over the overlap it is the zigzag's own slow bleed — a ±1% pair
     multiplies to 0.9999, so 200 of them drift down about 3%. The bound is set
     against the failure, not against the expected value: anything worse than
     −10% means the crash is in here. */
  assert.ok(r.portfolio.maxDrawdown > -10,
    `the 50% crash leaked into the shared window: ${r.portfolio.maxDrawdown}`);
  // The stronger claim: over the days they share these are the same series, so
  // a leak into one and not the other is caught even inside the bound above.
  assert.equal(round(r.portfolio.maxDrawdown), round(r.benchmark.maxDrawdown));
});

test("A THIN OVERLAP IS NO COMPARISON, and is reported as none rather than as a figure", () => {
  /* A standard deviation over a handful of days is noise wearing a percentage
     sign, and it would sit in a tile beside a figure drawn from seven years. */
  const portfolio = series("2020-01-01", zigzag(400, 0.01));
  const thin = series(portfolio.at(-10)!.date, zigzag(9, 0.01));
  assert.equal(compareRisk(portfolio, thin, "An index"), undefined);

  // And the boundary is where it says it is, not one day either side.
  const justUnder = series(portfolio.at(-MIN_OVERLAP)!.date, zigzag(MIN_OVERLAP - 1, 0.01));
  assert.equal(compareRisk(portfolio, justUnder, "An index"), undefined);
  const justOver = series(portfolio.at(-(MIN_OVERLAP + 2))!.date, zigzag(MIN_OVERLAP + 1, 0.01));
  assert.ok(compareRisk(portfolio, justOver, "An index"));
});

test("no benchmark at all is nothing, not zero", () => {
  const portfolio = series("2020-01-01", zigzag(400, 0.01));
  assert.equal(compareRisk(portfolio, [], "An index"), undefined);
  assert.equal(compareRisk([], [], "An index"), undefined);
});

test("A DAY NEITHER SERIES TRADED ON IS NOT AN OBSERVATION, and is dropped from both", () => {
  /* The portfolio index has a point for every CALENDAR day and the benchmark's
     closes are carried forward, so a weekend appears in both as a 0% move.
     `performance.ts` already drops them from the portfolio's own figure — this
     drops them from both, together, which is the only version of that rule that
     keeps the pair comparable.

     WHAT THE DROP IS FOR CHANGED WITH THE ANNUALISATION. It used to protect the
     √252 scaling, which assumed trading days and was deflated by every zero
     left in. Counting observations makes the figure invariant to that filtering
     — a zero adds nothing to the sum of squares and nothing to the period
     spanned (pinned in `annualisation.test.ts`) — so what the rule now decides
     is the DAY COUNT the reader is shown, and that it is the same count on both
     sides of the comparison. */
  const moves = zigzag(400, 0.01);
  const withRests = moves.flatMap((r, i) => (i % 5 === 4 ? [r, 0, 0] : [r]));
  const a = series("2020-01-01", withRests);
  const b = series("2020-01-01", withRests);

  const rested = compareRisk(a, b, "An index")!;
  const plain = compareRisk(
    series("2020-01-01", moves), series("2020-01-01", moves), "An index")!;
  assert.equal(rested.days, plain.days, "the rest days are not counted as observations");
  assert.equal(rested.days, 400);
  // Dropped from both or from neither: the two sides are the same series here,
  // so any one-sided filtering shows up as a disagreement.
  assert.equal(round(rested.portfolio.volatility, 6), round(rested.benchmark.volatility, 6));

  /* And the two are no longer the same FIGURE, which is the annualisation
     change visible from here: 400 moves spread across 560 calendar days is a
     calmer year than 400 moves in 400 days, because a year of the first holds
     fewer of them. Under the old constant these were identical, and that
     identity was the crypto bug in miniature. */
  assert.ok(rested.portfolio.volatility < plain.portfolio.volatility * 0.9,
    `${rested.portfolio.volatility} vs ${plain.portfolio.volatility}`);
});

test("A DAY THE INDEX TRADED AND DID NOT MOVE IS AN OBSERVATION, and is kept", () => {
  /* The distinction the whole day-set rule turns on. This benchmark was OPEN on
     every one of these days and simply closed flat on one in seven; those zeros
     are measurements, they are what a calm index looks like, and dropping them
     would report it as more volatile than it was. Contrast the test below,
     where the zero comes from a day nobody looked. */
  const moves = zigzag(400, 0.01);
  const p = series("2020-01-01", moves);
  const b = series("2020-01-01", moves.map((r, i) => (i % 7 === 0 ? 0 : r)));

  const r = compareRisk(p, b, "An index")!;
  assert.equal(r.days, 400, "no day was dropped for being one-sided");
  assert.ok(r.benchmark.volatility < r.portfolio.volatility,
    "a benchmark that sat out one day in seven is genuinely calmer");
});

test("the inputs are not touched", () => {
  // The caller hands over the arrays the chart is drawn from.
  const { portfolio, benchmark } = fixture();
  const before = JSON.stringify({ portfolio, benchmark });
  compareRisk(portfolio, benchmark, "An index");
  assert.equal(JSON.stringify({ portfolio, benchmark }), before);
});

test("A CARRIED CLOSE IS NOT AN OBSERVATION, and counting it as one flatters the index", () => {
  /* THE BUG THIS TICKET SHIPPED WITH, and the reason the intersection rule needs
     to be about coverage rather than about dates.

     `buildBenchmark` emits a point for every portfolio date and carries the last
     close forward, so intersecting by DATE matches everything and the guard does
     nothing at all. Every day the exchange was shut then enters the standard
     deviation as a 0% move — not because the index held still, but because
     nobody looked — and the benchmark comes out calmer than it ever was, on a
     screen whose entire purpose is to make that number trustworthy.

     Asserted as the difference the flag makes: the same series, once with its
     non-trading days marked and once without. If the flag is ignored, these two
     are equal and the test goes red. */
  const traded = zigzag(500, 0.02);
  // Every fifth day the exchange is shut: the index does not move, the
  // portfolio does. Marked on the POINT the flat return leads to.
  const shut = (i: number) => i % 5 === 4;
  const bReturns = traded.map((r, i) => (shut(i) ? 0 : r));

  const portfolio = series("2020-01-01", traded);
  const honest = series("2020-01-01", bReturns)
    .map((pt, i) => (i > 0 && shut(i - 1) ? { ...pt, carried: true as const } : pt));
  const naive = series("2020-01-01", bReturns);

  const withFlag = compareRisk(portfolio, honest, "An index")!;
  const without = compareRisk(portfolio, naive, "An index")!;

  assert.ok(withFlag.benchmark.volatility > without.benchmark.volatility,
    "marking the days nobody looked must not leave the index looking the same: "
    + `${withFlag.benchmark.volatility} vs ${without.benchmark.volatility}`);
  // And those days are gone from the count rather than silently reweighted.
  assert.ok(withFlag.days < without.days);
  assert.equal(withFlag.days, traded.length - traded.filter((_, i) => shut(i)).length);
});
