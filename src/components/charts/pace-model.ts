import { niceDomain } from "@/lib/chart-scale";

/* ---------------------------------------------------------------------------
   This month's day-to-day spending against a typical month's, as two lines.

   THE TYPICAL LINE IS STRAIGHT because it stands for a pace and not for a record: a
   typical month's total, spread evenly. The projection is the same straight line the
   heading is worked out from (`monthPace`), so the drawing cannot say something the
   sentence above it does not.
--------------------------------------------------------------------------- */

export type PaceModel = {
  ticks: number[];
  lo: number; hi: number;
  /** In a 1000 × 200 box. */
  actual: string;
  projection?: string;
  typical: string;
  /** Where the two end labels sit, in percent from the top, kept a label apart. */
  labels: { course: number; typical: number };
  /** Today, in percent from the left. */
  today: number;
};

const W = 1000, H = 200;
/** Two lines of 14/20 and 16/24, and air, as a percentage of the plot's height. */
const APART = 25;

export function paceModel({ byDay, typical, days, projected }: {
  /** The running total to each day so far, the 1st first. */
  byDay: number[]; typical: number; days: number;
  /** Where the month ends at this pace. Absent when it is too early to say. */
  projected?: number;
}): PaceModel | null {
  if (!byDay.length || days <= 0) return null;
  const spent = byDay.at(-1)!;
  const end = projected ?? spent;
  const nice = niceDomain(Math.min(0, ...byDay), Math.max(typical, end, ...byDay, 1));
  const step = (nice.hi - nice.lo) / nice.count;
  /* Drop a whole empty step at the top, as the month columns do. */
  const count = Math.max(1, Math.ceil((Math.max(typical, end, ...byDay) - nice.lo) / step - 1e-9));
  const lo = nice.lo, hi = nice.lo + step * count;
  const r = (n: number) => Math.round(n * 100) / 100;
  const x = (day: number) => r((day / days) * W);
  const y = (v: number) => r(H - ((v - lo) / (hi - lo)) * H);

  const pct = (v: number) => (y(v) / H) * 100;
  let course = pct(end), usual = pct(typical);
  const gap = Math.abs(course - usual);
  if (gap < APART) {
    /* Pushed apart around their middle, the higher figure staying above. */
    const mid = (course + usual) / 2, sign = end >= typical ? -1 : 1;
    course = mid + (sign * APART) / 2;
    usual = mid - (sign * APART) / 2;
    const over = Math.max(0, -Math.min(course, usual)) - Math.max(0, Math.max(course, usual) - 100);
    course += over; usual += over;
  }

  return {
    ticks: Array.from({ length: count + 1 }, (_, i) => lo + step * i), lo, hi,
    actual: `M0 ${y(0)}` + byDay.map((v, i) => `L${x(i + 1)} ${y(v)}`).join(""),
    ...(projected !== undefined && byDay.length < days
      ? { projection: `M${x(byDay.length)} ${y(spent)}L${W} ${y(projected)}` } : {}),
    typical: `M0 ${y(0)}L${W} ${y(typical)}`,
    labels: { course, typical: usual },
    today: (byDay.length / days) * 100,
  };
}
