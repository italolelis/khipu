"use client";
import { money, pct } from "@/lib/format";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilBarChart } from "@/components/evilcharts/charts/recharts-bar-chart";
import { useChartPrivacy } from "./privacy";

const { Bar, XAxis, YAxis, Tooltip } = EvilBarChart;

/* A slice narrower than this is drawn at this, so it stays visible and
   hoverable; the tooltip label carries the true figure for exactly that
   reason — the drawn length is not the value for the smallest parts. */
const MIN_SHARE = 0.012;

/* ---------------------------------------------------------------------------
   THE ONE STACKED ROW, drawn once and shared (#113 review).

   `Composition` (where the money is) drew this inline, and Cashflow's "Where every
   euro went" drew its own from `div`s with a flex-grow each, which is the
   composition bar ADR-0007 retired: AGENTS.md has `components/charts/` as the only
   place a chart is built, so the second copy is the thing that drifts. This is the
   bar alone, with no legend, because the two callers want different ones: a legend
   that navigates for the assets, four columns of rows for the month.

   `onLeave` lets a caller that highlights a legend row clear it when the pointer
   leaves the bar. The `sr-only` list is the chart's figures without its drawing
   (Recharts lays out in the browser, so the server's markup holds no geometry);
   a caller that already prints every part's figure beside the bar passes none.
--------------------------------------------------------------------------- */

export type BarPart = { key: string; label: string; value: number; color: string };

export function CompositionBar({
  parts, sum, currency, height = 36, onLeave,
}: {
  /** Only parts with a positive value; the caller filters, because it knows why one is absent. */
  parts: BarPart[];
  /** What the bar adds up to: the parts' sum, or a total the caller states. */
  sum: number;
  currency: string;
  height?: number;
  onLeave?: () => void;
}) {
  const privateText = useChartPrivacy();
  return (
    <div style={{ height }}>
      <EvilBarChart
        data={[Object.fromEntries([["row", "parts"], ...parts.map((x, i) => [`s${i}`, Math.max(x.value, sum * MIN_SHARE)])])]}
        config={Object.fromEntries(parts.map((x, i) => [`s${i}`, {
          label: privateText(`${x.label} — ${money(x.value, currency)} · ${pct((x.value / sum) * 100, 0)}`),
          colors: { light: [x.color], dark: [x.color] },
        }])) as ChartConfig}
        layout="horizontal"
        stackType="stacked"
        barRadius={0}
        className="aspect-auto h-full w-full"
        chartProps={{ margin: { top: 0, right: 0, bottom: 0, left: 0 }, onMouseLeave: onLeave }}
        barCategoryGap={0}
      >
        <XAxis type="number" hide domain={[0, "dataMax"]} />
        <YAxis type="category" dataKey="row" hide />
        {parts.map((x, i) => (
          <Bar key={x.key} dataKey={`s${i}`} radius={Math.min(6, height / 2)} enableHoverHighlight />
        ))}
        <Tooltip valueFormatter={() => ""} />
      </EvilBarChart>
    </div>
  );
}
