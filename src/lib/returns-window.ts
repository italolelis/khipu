import type { BenchmarkSeries } from "./performance";
import type { ValuePoint } from "./returns";
import { RETURNS_SCOPE, type RangeKey } from "./time-range";

/* ---------------------------------------------------------------------------
   THE WINDOW BEHIND THE RETURNS CHARTS, apart from any component.

   The four shared keys and Returns' own "all". A window with under two points
   is `tooLittle` with nothing in it, NEVER the whole history under a short
   label: a one-day button that draws seven years is a lie the reader cannot see.

   THE CUTOFF IS A UTC DAY, spelled out, because the points are dated by the
   same calendar. An absent benchmark is `undefined`, not a line at 0 and not a
   0% comparison: "no data" and "no difference" are different sentences.
--------------------------------------------------------------------------- */

export type ReturnsKey = RangeKey | "all";

const DAYS: Record<RangeKey, number> = { day: 1, week: 7, month: 30, year: 365 };

/** All's own words; the other four come from `RETURNS_SCOPE`. */
const ALL_SCOPE = "the whole history";

export type RebasedPoint = { date: string; value: number };

export type ReturnsWindow = {
  /** The points inside the window; empty when `tooLittle`. */
  points: ValuePoint[];
  /** The TWR index rebased to 100 at the window's first point. */
  growth: RebasedPoint[];
  /** The benchmark rebased the same way, or absent when it has under two points here. */
  benchmark?: RebasedPoint[];
  /** The window's time-weighted return, as a percentage. 0 when `tooLittle`. */
  twr: number;
  /** The benchmark's return over the same window, or absent with it. */
  benchTwr?: number;
  scope: string;
  /** First day the window includes, YYYY-MM-DD. */
  cutoff: string;
  tooLittle: boolean;
};

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

const rebase = <T extends { date: string; index: number }>(xs: readonly T[]): RebasedPoint[] =>
  xs.map((x) => ({ date: x.date, value: (x.index / xs[0].index) * 100 }));

export function returnsWindow(
  points: readonly ValuePoint[],
  benchmark: BenchmarkSeries | undefined,
  key: ReturnsKey,
  now: Date,
): ReturnsWindow {
  const cutoff = key === "all" ? (points[0]?.date ?? "") : isoDay(now.getTime() - DAYS[key] * 86_400_000);
  const scope = key === "all" ? ALL_SCOPE : RETURNS_SCOPE[key];
  const inside = points.filter((x) => x.date >= cutoff);

  if (inside.length < 2) {
    return { points: [], growth: [], twr: 0, scope, cutoff, tooLittle: true };
  }

  const growth = rebase(inside);
  const bWindow = benchmark?.points.filter((x) => x.date >= inside[0].date) ?? [];
  const bench = bWindow.length > 1 ? rebase(bWindow) : undefined;

  return {
    points: inside,
    growth,
    benchmark: bench,
    twr: growth.at(-1)!.value - 100,
    benchTwr: bench ? bench.at(-1)!.value - 100 : undefined,
    scope,
    cutoff,
    tooLittle: false,
  };
}
