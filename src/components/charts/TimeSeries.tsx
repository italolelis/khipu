"use client";
import { useMemo } from "react";
import { ReferenceLine } from "recharts";
import { niceDomain } from "@/lib/chart-scale";
import { WithAmounts } from "@/components/ui/money";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilAreaChart } from "@/components/evilcharts/charts/recharts-area-chart";
import { useChartPrivacy } from "./privacy";

const { Area, Grid, Tooltip, XAxis, YAxis } = EvilAreaChart;

/* ---------------------------------------------------------------------------
   A multi-series line chart on ONE axis, drawn by EvilCharts over Recharts.

   One axis is the whole design constraint. Portfolio value in euros and a
   rebased growth index are different units, so they get two charts rather than
   two y-scales — a dual axis lets the author choose where the lines cross and
   is the single most misleading thing a chart can do. Recharts will happily
   draw a second `<YAxis>`; this component never passes one.

   THE DOMAIN IS OURS, NOT RECHARTS'. A value line does not anchor at zero —
   a forced zero flattens every signal worth seeing (docs/concepts/design.md § Charts) — and
   Recharts' `auto` domain picks its own padding and step, so `niceDomain`
   still decides the range and the four round ticks the axis prints.

   Every series is the same `<Area>`: the one marked `area` gets EvilCharts'
   gradient fill, the rest carry no fill at all, and a `dashed` series is drawn
   dashed — money paid in, against what it is worth. A legend whenever there
   is more than one series, so identity never rests on colour alone.
--------------------------------------------------------------------------- */

export type Series = {
  key: string;
  label: string;
  color: string;
  points: Array<{ date: string; value: number }>;
  /** Render as a filled area under the line. At most one series should be. */
  area?: boolean;
  /** Draw dashed — used for a reference line like money paid in. */
  dashed?: boolean;
};

type Props = {
  series: Series[];
  height?: number;
  /** Formats values in the tooltip and on the y-axis. */
  format: (n: number) => string;
  /** Drawn as a horizontal reference, e.g. 100 on a rebased index. */
  baseline?: number;
  /**
   * Formats the x value on the axis and in the tooltip. Without one the axis
   * prints the month and the tooltip the raw date, as every daily chart here does.
   */
  xFormat?: (date: string) => string;
  /**
   * A line whose data changes while it is on screen. The intro reveal is a
   * mask wiped across the chart, and replaying it on every arriving point
   * would redraw the whole line from the left several times a minute.
   */
  streaming?: boolean;
  /**
   * A level worth seeing against the line — what was paid, say. UNLIKE
   * `baseline` it does not stretch the domain: a cost 15% above a day's range
   * would flatten the day into a stripe to make room for one dashed line. It is
   * drawn only when it falls inside the range the line already needs, and the
   * caller says so in words when it does not.
   */
  marker?: { value: number; label: string };
};

export function TimeSeries({ series, height = 260, format, baseline, xFormat, streaming, marker }: Props) {
  const privateText = useChartPrivacy();
  const live = series.filter((s) => s.points.length > 1);

  const model = useMemo(() => {
    if (!live.length) return null;
    /* ONE ROW PER DATE, every series a column. The series share the x-domain —
       index i is the same date in all of them — which is what lets one tooltip
       read them together, and what Recharts needs: rows, not series. */
    const n = Math.max(...live.map((s) => s.points.length));
    const longest = live.find((s) => s.points.length === n)!;
    const rows = longest.points.map((p, i) => {
      const row: Record<string, string | number> = { date: p.date };
      for (const s of live) {
        const v = s.points[i]?.value;
        if (v !== undefined) row[s.key] = v;
      }
      return row;
    });

    const values = live.flatMap((s) => s.points.map((p) => p.value));
    if (baseline != null) values.push(baseline);
    let lo = Math.min(...values), hi = Math.max(...values);
    if (lo === hi) { lo -= 1; hi += 1; }
    const span = hi - lo;
    const nice = niceDomain(lo - span * 0.06, hi + span * 0.06);
    const step = (nice.hi - nice.lo) / nice.count;
    const ticks = Array.from({ length: nice.count + 1 }, (_, k) => nice.lo + step * k);

    const config: ChartConfig = Object.fromEntries(live.map((s) => [s.key, {
      label: s.label,
      // The palette slot, the same in both themes: `--chart-*` already carries
      // its own dark value, validated by `dataviz/scripts/validate_palette.js`.
      colors: { light: [s.color], dark: [s.color] },
    }]));
    return { rows, ticks, domain: [nice.lo, nice.hi] as [number, number], config };
  }, [live, baseline]);

  if (!model) return <div className="py-10 text-center text-[12.5px] text-muted-foreground">Not enough data yet.</div>;

  return (
    <div className="w-full">
      {/* Legend with the latest value, so identity never rests on colour alone
          and the figure the line ends on is legible without hovering.

          `format` RETURNS A STRING shared with the axis and tooltip. Their
          formatters mask currency amounts too; this ordinary-text legend and
          the marker's sentence use `WithAmounts` so they support a keyboard peek.
          A growth index's bare "120" is not money and stays readable. */}
      {live.length > 1 && (
        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          {live.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
              <span className="h-0.5 w-4 rounded-full" style={{ background: s.color }} aria-hidden />
              {s.label}
              <span className="font-semibold tnum text-foreground">
                <WithAmounts text={format(s.points.at(-1)!.value)} />
              </span>
            </span>
          ))}
        </div>
      )}

      {/* THE HEIGHT IS ON A WRAPPER, because Recharts' ResponsiveContainer
          measures its parent and EvilCharts' only default is `aspect-video` —
          without one of the two the chart measures zero and draws nothing. */}
      <div style={{ height }}>
      <EvilAreaChart
        data={model.rows}
        config={model.config}
        className="aspect-auto h-full w-full"
        chartProps={{ margin: { top: 8, right: 8, bottom: 0, left: 0 } }}
        animationType={streaming ? "none" : "left-to-right"}
      >
        <Grid />
        <XAxis dataKey="date" tickFormatter={(d: string) => (xFormat ? xFormat(d) : d.slice(0, 7))} minTickGap={48} />
        <YAxis domain={model.domain} ticks={model.ticks} tickFormatter={(n: number) => privateText(format(n))} width={72} />
        {marker && marker.value >= model.domain[0] && marker.value <= model.domain[1] && (
          <ReferenceLine y={marker.value} stroke="var(--muted-foreground)" strokeDasharray="4 4" />
        )}
        {baseline != null && (
          <ReferenceLine y={baseline} stroke="var(--muted-foreground)" strokeDasharray="3 3" strokeOpacity={0.7} />
        )}
        {live.map((s) => (
          <Area
            key={s.key}
            dataKey={s.key}
            variant="gradient"
            strokeVariant={s.dashed ? "dashed" : "solid"}
            strokeWidth={2}
            /* Only the series marked `area` is filled. Two stacked gradients
               would read as a stacked chart, which this is not. */
            areaProps={s.area ? undefined : { dataKey: s.key, fill: "none" }}
          />
        ))}
        <Tooltip valueFormatter={(n) => privateText(format(n))} labelFormatter={xFormat ? (l) => xFormat(String(l)) : undefined} />
      </EvilAreaChart>
      </div>
      {/* THE MARKER IS NAMED UNDER THE CHART, NOT ON IT. A label on the line sat
          wherever the price crossed it and was unreadable exactly then. And a
          marker OFF the chart is said, not dropped — a reader who expects the
          dashed line and finds none would conclude it is not there. */}
      {marker && (
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          {marker.value < model.domain[0] || marker.value > model.domain[1]
            ? <><WithAmounts text={marker.label.charAt(0).toUpperCase() + marker.label.slice(1)} />, is{" "}
                {marker.value > model.domain[1] ? "above" : "below"} the range drawn.</>
            : <>Dashed line: <WithAmounts text={marker.label} />.</>}
        </p>
      )}
    </div>
  );
}
