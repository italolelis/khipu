import assert from "node:assert/strict";
import { test } from "node:test";
import { monthlyReturns } from "../returns";
import type { ValuePoint } from "../returns";

/* ---------------------------------------------------------------------------
   The monthly returns matrix.

   Eighty cells drawn from the same growth index that draws one tile today. That
   is the reason this file exists before the table does: a defect in the index
   currently shows up once, and is about to show up eighty times — so the
   arithmetic between the index and a cell has to be checked where it is
   cheapest, against literal arrays with no database and no clock. Same argument
   `outlook.ts` makes about itself.

   THE BUGS THIS AREA ACTUALLY HAS ARE ALL THE SAME BUG: a number appearing
   where there is no number. A month before the portfolio existed, a month that
   has not finished, a month computed from three of five holdings. Every one of
   them renders as a plausible percentage if nobody stops it, and a plausible
   percentage is indistinguishable from a measured one. So most of what is
   asserted below is about ABSENCE.
--------------------------------------------------------------------------- */

/** A point. `value` and `invested` are irrelevant here — the matrix is index. */
const pt = (date: string, index: number, unpriced?: number, held = 20): ValuePoint => ({
  date, value: 0, invested: 0, index, ...(unpriced ? { unpriced, held } : {}),
});

const round = (n: number, dp = 6) => Math.round(n * 10 ** dp) / 10 ** dp;

/**
 * Two years of month-end index values, plus an unfinished third month.
 *
 * 2024 runs the full twelve: +10%, +10%, -10%, then flat to December.
 * 2025 runs January (+10%) and two flat months, and then stops mid-April.
 */
function fixture(): ValuePoint[] {
  const points: ValuePoint[] = [pt("2024-01-01", 100)];
  const ends2024: Array<[string, number]> = [
    ["2024-01-31", 110], ["2024-02-29", 121], ["2024-03-31", 108.9],
    ["2024-04-30", 108.9], ["2024-05-31", 108.9], ["2024-06-30", 108.9],
    ["2024-07-31", 108.9], ["2024-08-31", 108.9], ["2024-09-30", 108.9],
    ["2024-10-31", 108.9], ["2024-11-30", 108.9], ["2024-12-31", 108.9],
  ];
  const ends2025: Array<[string, number]> = [
    ["2025-01-31", 119.79], ["2025-02-28", 119.79], ["2025-03-31", 119.79],
  ];
  for (const [d, i] of [...ends2024, ...ends2025]) points.push(pt(d, i));
  // Today. April has not finished, and 125 must not reach the screen.
  points.push(pt("2025-04-15", 125));
  return points;
}

test("a known index produces known months, newest year first", () => {
  const rows = monthlyReturns(fixture());

  assert.deepEqual(rows.map((r) => r.year), [2025, 2024]);

  const y24 = rows[1]!;
  assert.deepEqual(
    y24.months.map((m) => (m ? round(m.pct, 4) : m)),
    [10, 10, -10, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  );
});

test("A MONTH THAT HAS NOT FINISHED IS BLANK, not a partial figure wearing a month's name", () => {
  /* The competitor screen that prompted this spec prints a figure for the month
     in progress beside eleven finished ones. Twelve days of April set against a
     full March is not a comparison, and the reader has no way to see that from
     the cell. */
  const rows = monthlyReturns(fixture());
  const y25 = rows[0]!;

  assert.equal(y25.months[3], undefined, "April is in progress and must be absent");
  // Not merely absent from its own cell — the 125 must not have leaked into the
  // year figure or the cumulative column either.
  assert.equal(round(y25.total, 4), 10);
  assert.equal(round(y25.cumulative, 4), 19.79);
});

test("A MONTH BEFORE THE PORTFOLIO EXISTED IS BLANK, and its year does not exist at all", () => {
  const rows = monthlyReturns(fixture());
  assert.equal(rows.find((r) => r.year === 2023), undefined);
  // And within the first year, nothing is invented before the first point.
  const first = monthlyReturns([
    pt("2024-06-10", 100), pt("2024-06-30", 105), pt("2024-07-31", 105),
  ]);
  assert.deepEqual(
    first[0]!.months.map((m) => (m ? round(m.pct, 4) : m)),
    [undefined, undefined, undefined, undefined, undefined, 5, 0,
     undefined, undefined, undefined, undefined, undefined],
  );
});

test("BLANK AND ZERO ARE DIFFERENT FACTS, and the array says which is which", () => {
  /* The whole reason the slot is `undefined` rather than `0`. A flat month is a
     measurement; an absent month is the absence of one. Rendered as `0.0%` and
     `0.0%` they are indistinguishable, and the reader concludes the portfolio
     was flat for nine months it did not exist for. */
  const rows = monthlyReturns(fixture());
  const y25 = rows[0]!;
  assert.equal(y25.months[1]!.pct, 0, "February was measured and was flat");
  assert.equal(y25.months[3], undefined, "April was not measured");
  assert.notEqual(y25.months[1], y25.months[3]);
});

test("A PARTIAL YEAR COMPOUNDS WHAT HAPPENED AND SAYS SO; it is never annualised", () => {
  /* The failure this exists to prevent, verbatim from the spec: a competitor
     screen shows -100.00% for a year with seven months missing, because it
     extrapolated. Three months of +10%, 0%, 0% is +10% for the year so far, and
     the row has to admit that "the year so far" is what it means. */
  const rows = monthlyReturns(fixture());
  const y25 = rows[0]!, y24 = rows[1]!;

  assert.equal(y25.incomplete, true);
  assert.equal(round(y25.total, 4), 10);
  assert.equal(y24.incomplete, false, "2024 has all twelve months");
  assert.equal(round(y24.total, 4), 8.9);
});

test("THE FIRST YEAR IS INCOMPLETE TOO, however long ago it started", () => {
  /* Ten months of 2019 is not a year, and comparing it against a full one is
     the same error as comparing three months of 2025. The rule is about the
     COUNT of months in the row, not about whether the row is the last one. */
  const rows = monthlyReturns([
    pt("2024-10-05", 100), pt("2024-10-31", 110), pt("2024-11-30", 110),
    pt("2024-12-31", 110), pt("2025-12-31", 110),
  ]);
  assert.equal(rows.find((r) => r.year === 2024)!.incomplete, true);
});

test("the cumulative column at the end of a year IS the index at that date", () => {
  /* The one figure that ties the matrix to the chart above it. If these can
     drift, one screen contradicts another about the same portfolio. */
  const points = fixture();
  const rows = monthlyReturns(points);

  const dec24 = points.find((p) => p.date === "2024-12-31")!;
  assert.equal(round(rows[1]!.cumulative, 6), round((dec24.index / 100 - 1) * 100, 6));

  // And for the year in progress, it is the index at the last FINISHED month —
  // never at today, which would silently include the month left blank above.
  const mar25 = points.find((p) => p.date === "2025-03-31")!;
  assert.equal(round(rows[0]!.cumulative, 6), round((mar25.index / 100 - 1) * 100, 6));
});

test("A MONTH COMPUTED FROM SOME OF THE HOLDINGS IS FLAGGED, at its worst day", () => {
  /* The index skips any day on which a held security has no close, silently. A
     month reconstructed from three of five holdings is not the portfolio's
     month, and it looks exactly like one that is. The peak is what is reported,
     not the last day: a month with one bad day and thirty good ones still
     produced a figure that is not the whole portfolio. */
  const points = fixture();
  const feb = points.findIndex((p) => p.date === "2024-02-29");
  points.splice(feb, 0, pt("2024-02-10", 115, 3, 12), pt("2024-02-20", 118, 1, 40));

  const y24 = monthlyReturns(points)[1]!;
  assert.equal(y24.months[1]!.unpriced, 3);
  /* THE DENOMINATOR TRAVELS WITH ITS OWN NUMERATOR. Two bad days in this month:
     3-of-12 and 1-of-40. Taking the worst numerator from one and the held count
     from the other reports 3 of 40 — a quarter of the portfolio missing,
     rendered as under a tenth, which is the flag failing silently in the
     direction that hides the problem. */
  assert.equal(y24.months[1]!.held, 12);
  assert.equal(y24.months[0]!.unpriced, undefined, "January was fully priced");
  // The year figure inherits the worst month's gap, so a row cannot look
  // complete while one of its cells is not.
  assert.equal(y24.unpriced, 3);
  assert.equal(y24.held, 12);
});

test("nothing to say, said as nothing", () => {
  assert.deepEqual(monthlyReturns([]), []);
  assert.deepEqual(monthlyReturns([pt("2025-04-15", 100)]), [],
    "one unfinished month is no finished month");
});
