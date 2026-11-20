"use client";
import { memo, useMemo } from "react";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilAreaChart } from "@/components/evilcharts/charts/recharts-area-chart";

const { Area, XAxis, YAxis } = EvilAreaChart;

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
  const model = useMemo(() => {
    if (points.length < 2) return null;
    const vs = points.map(value);
    let lo = Math.min(...vs), hi = Math.max(...vs);
    if (lo === hi) { lo -= 1; hi += 1; }
    const config = { v: { label: "", colors: { light: [color], dark: [color] } } } satisfies ChartConfig;
    return { rows: vs.map((v, i) => ({ i, v })), domain: [lo, hi] as [number, number], config };
  }, [points, value, color]);

  if (!model) return <span aria-hidden className="inline-block" style={{ width, height }} />;

  return (
    <span aria-hidden className="inline-block align-middle" style={{ width, height }}>
      <EvilAreaChart
        data={model.rows}
        config={model.config}
        className="aspect-auto h-full w-full"
        chartProps={{ margin: { top: 2, right: 0, bottom: 2, left: 0 } }}
        animationType="none"
      >
        <XAxis dataKey="i" hide />
        <YAxis domain={model.domain} hide />
        {/* `solid` stated, because EvilCharts' default stroke is DASHED and a
            dashed sparkline reads as a projection rather than a record. */}
        <Area dataKey="v" variant="gradient" strokeVariant="solid" strokeWidth={1.5} />
      </EvilAreaChart>
    </span>
  );
}

export const Sparkline = memo(SparklineImpl) as typeof SparklineImpl;
