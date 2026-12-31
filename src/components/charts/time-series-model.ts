import { niceDomain } from "@/lib/chart-scale";

/* ---------------------------------------------------------------------------
   One or more lines over the same days, on ONE axis.

   PURE, so the paths are in the server's markup and a test reads them without a browser.
   Every x is a share of the width and every y a share of the height, in a 1000 × 1000 box
   the component stretches: strokes are drawn at their own width whatever the stretch.

   THE SERIES SHARE THE X-DOMAIN: index i is the same day in all of them, which is what
   lets one crosshair read them together.
--------------------------------------------------------------------------- */

export type Series = {
  key: string;
  label: string;
  color: string;
  points: Array<{ date: string; value: number }>;
};

export type TimeSeriesModel = {
  dates: string[];
  lo: number; hi: number;
  ticks: number[];
  lines: Array<Series & { path: string; last: { value: number; y: number } }>;
  /** The area between the first two lines: what one has over the other. */
  between?: string;
  /** Under the only line, to the floor of the chart. */
  under?: string;
  /** Three or four days to name under the chart, with where each stands. */
  marks: Array<{ date: string; x: number }>;
};

export const BOX = 1000;
const r = (n: number) => Math.round(n * 10) / 10;

/** Percent from the top. */
export const yOf = (m: Pick<TimeSeriesModel, "lo" | "hi">, value: number) => ((m.hi - value) / (m.hi - m.lo)) * 100;
/** Percent from the left. */
export const xOf = (n: number, i: number) => (n > 1 ? (i / (n - 1)) * 100 : 0);

export function timeSeries(series: Series[], baseline?: number): TimeSeriesModel | null {
  const live = series.filter((s) => s.points.length > 1);
  if (!live.length) return null;
  const longest = live.reduce((a, b) => (b.points.length > a.points.length ? b : a));
  const dates = longest.points.map((p) => p.date);
  const n = dates.length;

  const values = live.flatMap((s) => s.points.map((p) => p.value));
  if (baseline !== undefined) values.push(baseline);
  let min = Math.min(...values), max = Math.max(...values);
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  /* A VALUE LINE DOES NOT ANCHOR AT ZERO, a forced zero flattens every signal worth seeing
     (docs/concepts/design.md § Charts), but room left under a line that starts near zero is
     not room for a negative amount: nothing here has been below it, so neither is the axis. */
  const low = min >= 0 ? Math.max(0, min - span * 0.06) : min - span * 0.06;
  const nice = niceDomain(low, max + span * 0.04);
  const step = (nice.hi - nice.lo) / nice.count;
  const box = { lo: nice.lo, hi: nice.hi };

  const at = (i: number, v: number) => `${r((xOf(n, i) / 100) * BOX)} ${r((yOf(box, v) / 100) * BOX)}`;
  const run = (s: Series) => s.points.map((p, i) => at(i, p.value));

  const lines = live.map((s) => ({
    ...s, path: `M${run(s).join("L")}`,
    last: { value: s.points.at(-1)!.value, y: yOf(box, s.points.at(-1)!.value) },
  }));
  const [a, b] = live;
  const shared = b ? Math.min(a!.points.length, b.points.length) : 0;

  const count = Math.min(4, n);
  const marks = Array.from({ length: count }, (_, k) => {
    const i = Math.round((k / Math.max(count - 1, 1)) * (n - 1));
    return { date: dates[i]!, x: xOf(n, i) };
  });

  return {
    dates, ...box, lines, marks,
    ticks: Array.from({ length: nice.count + 1 }, (_, k) => nice.lo + step * k),
    ...(b ? { between: `M${run({ ...a!, points: a!.points.slice(0, shared) }).join("L")}L${run({ ...b, points: b.points.slice(0, shared) }).reverse().join("L")}Z` } : {}),
    ...(live.length === 1 ? { under: `M${run(a!).join("L")}L${r((xOf(n, a!.points.length - 1) / 100) * BOX)} ${BOX}L0 ${BOX}Z` } : {}),
  };
}

/** Labels at least `apart` percent from each other, moved as little as possible and kept in the box. */
export function spread(ys: number[], apart: number): number[] {
  const order = ys.map((y, i) => ({ y, i })).sort((p, q) => p.y - q.y);
  for (let k = 1; k < order.length; k++) {
    const gap = order[k]!.y - order[k - 1]!.y;
    if (gap < apart) {
      const push = (apart - gap) / 2;
      for (let j = 0; j < k; j++) order[j]!.y -= push;
      order[k]!.y += push;
    }
  }
  const past = Math.max(0, -(order[0]?.y ?? 0)) - Math.max(0, (order.at(-1)?.y ?? 0) - 100);
  const out = [...ys];
  for (const o of order) out[o.i] = o.y + past;
  return out;
}
