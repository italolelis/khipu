import type { ValuePoint, YearReturns } from "@/lib/returns";

/* ---------------------------------------------------------------------------
   WHAT A CURVE WAS ACTUALLY BUILT FROM, summarised so it can be stated.

   THE DEFECT THIS FIXES IS AN ASYMMETRY, NOT A GAP. Every figure here has been
   computed and carried for as long as the value curve has existed: `unpriced` and
   `held` sit on each `ValuePoint` and on each `YearReturns`, and the performance
   warnings already name the accounts whose positions cannot be rebuilt. But all of
   it reaches the screen only when something is WRONG — an amber callout on failure
   and nothing at all on success. So "no warning" and "not checked" look identical,
   and the second is the one a reader should worry about.

   These two functions are the smallest thing that closes it: they count, and they
   never decide. `Stamp` renders the count in both directions, including the case
   where the answer is "nothing was missing" — which is a finding rather than the
   absence of one.

   COUNTING IS THE ONLY ARITHMETIC HERE, deliberately. No coverage percentage is
   derived, no threshold is applied, and no day is judged. `COVERAGE_WARN` already
   exists for the one place a threshold belongs — deciding whether a single figure
   in the returns matrix wears a glyph — and a second opinion about what counts as
   enough coverage would be a second answer to one question.
--------------------------------------------------------------------------- */

export type Coverage = {
  /** How many points the figure was built from. */
  points: number;
  /** The newest date covered, so a stale figure cannot read as a current one. */
  asOf?: string;
  /** Points where at least one held security had no usable price. */
  incomplete: number;
  /**
   * The single worst point, for the reader who wants to know how bad it got.
   *
   * The WORST rather than an average, because an average of a ratio over two
   * thousand days is a number nobody can act on: "3% of holdings unpriced on a
   * typical day" hides a day where two thirds of the portfolio was missing.
   */
  worst?: { date: string; unpriced: number; held: number };
};

const EMPTY: Coverage = { points: 0, incomplete: 0 };

/** Coverage of a value or growth curve, from the points it is drawn from. */
export function coverageOfPoints(points: readonly ValuePoint[]): Coverage {
  if (!points.length) return EMPTY;
  let incomplete = 0;
  let worst: Coverage["worst"];

  for (const p of points) {
    /* `unpriced` IS ABSENT WHEN THE DAY WAS WHOLE rather than zero — it is on the
       wire for two thousand days — so presence is the test and a truthiness check
       would agree by accident. `held` is only carried on days that have an
       `unpriced` to divide, which is why both are required before comparing. */
    if (p.unpriced === undefined || !p.held) continue;
    incomplete++;
    if (!worst || p.unpriced / p.held > worst.unpriced / worst.held) {
      worst = { date: p.date, unpriced: p.unpriced, held: p.held };
    }
  }

  return {
    points: points.length,
    // The points are chronological, so the last is the newest. Asserted by the
    // curve's own construction rather than re-sorted here.
    asOf: points.at(-1)!.date,
    incomplete,
    ...(worst ? { worst } : {}),
  };
}

/**
 * Coverage of the monthly matrix, from the years it lists.
 *
 * A YEAR IS THE POINT HERE, not a month, and that is the honest unit for this
 * table: a `YearReturns` carries the year's own worst-case `unpriced` and `held`
 * already, and counting months would mean re-deriving what the row above the
 * months already states.
 */
export function coverageOfYears(rows: readonly YearReturns[]): Coverage {
  if (!rows.length) return EMPTY;
  let incomplete = 0;
  let worst: Coverage["worst"];

  for (const r of rows) {
    if (r.unpriced === undefined || !r.held) continue;
    incomplete++;
    if (!worst || r.unpriced / r.held > worst.unpriced / worst.held) {
      worst = { date: String(r.year), unpriced: r.unpriced, held: r.held };
    }
  }

  return {
    points: rows.length,
    /* The newest year, and the rows arrive newest-first — the matrix renders them
       in that order and its test asserts the first row is the newest. */
    asOf: String(rows[0]!.year),
    incomplete,
    ...(worst ? { worst } : {}),
  };
}
