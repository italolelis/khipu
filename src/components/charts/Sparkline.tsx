"use client";
import { memo, useMemo } from "react";

/* ---------------------------------------------------------------------------
   A line with no axes, no grid and no tooltip — the shape of a series in a
   table cell.

   ITS DOMAIN IS ITS OWN MIN AND MAX, deliberately unlike `TimeSeries`. A
   sparkline answers "which way, and how steadily", never "how much", so the
   range is stretched to the cell and two rows are NOT on a common scale. That
   is the convention, and it is why one is never drawn without its figures
   beside it: the change in the next column is what says how much.

   ARIA-HIDDEN, because the row already says in words what the line draws.

   MEMOISED ON ITS POINTS. A table of thirty coins re-renders when any one of
   them trades; the twenty-nine whose array did not change keep their SVG.
--------------------------------------------------------------------------- */

function SparklineImpl<T>({ points, value, color, width = 112, height = 28 }: {
  /**
   * The caller's own array, passed as it is. Mapping it to numbers at the call
   * site would hand over a new array every render and the memo would never hit.
   */
  points: readonly T[];
  /** Read one point. Define it outside the component, for the same reason. */
  value: (p: T) => number;
  color: string;
  width?: number;
  height?: number;
}) {
  const path = useMemo(() => {
    if (points.length < 2) return null;
    const vs = points.map(value);
    let lo = Math.min(...vs), hi = Math.max(...vs);
    if (lo === hi) { lo -= 1; hi += 1; }
    /* Two pixels of air, so the stroke is whole where the line touches its own extremes. */
    const x = (i: number) => ((i / (vs.length - 1)) * width).toFixed(1);
    const y = (v: number) => (2 + ((hi - v) / (hi - lo)) * (height - 4)).toFixed(1);
    return `M${vs.map((v, i) => `${x(i)} ${y(v)}`).join("L")}`;
  }, [points, value, width, height]);

  return (
    <svg aria-hidden width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="inline-block align-middle"
      fill="none" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round">
      {path && <path d={path} style={{ stroke: color }} />}
    </svg>
  );
}

export const Sparkline = memo(SparklineImpl) as typeof SparklineImpl;
