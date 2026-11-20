"use client";
import { useMemo } from "react";
import { LabelList } from "recharts";
import { money } from "@/lib/format";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilBarChart } from "@/components/evilcharts/charts/recharts-bar-chart";
import { useChartPrivacy } from "./privacy";

const { Bar, XAxis, YAxis, Tooltip } = EvilBarChart;

export type RankedRow = { label: string; amount: number; color: string; meta?: string };

/* ---------------------------------------------------------------------------
   Horizontal ranked bars, on EvilCharts' bar chart.

   Chosen over a pie or a treemap because precise magnitude comparison across
   many long-named categories is exactly what bars are for.

   ONE SERIES PER ROW, in one stack. EvilCharts colours a bar by its series, and
   a ranked list colours each row by what it is — a bucket, an account — so each
   row is its own series, valued only on its own category: every row draws one
   bar, in its own colour, at its own length. The tooltip skips the empty ones.

   `max` pins the scale when two lists must be read against each other.
--------------------------------------------------------------------------- */

const ROW = 26;
const key = (i: number) => `r${i}`;

export function RankedBars({
  rows, currency = "EUR", max,
}: { rows: RankedRow[]; currency?: string; max?: number }) {
  const privateText = useChartPrivacy();
  const model = useMemo(() => {
    const data = rows.map((r, i) => ({ label: r.label, [key(i)]: Math.abs(r.amount) }));
    const config: ChartConfig = Object.fromEntries(rows.map((r, i) => [key(i), {
      label: r.meta ?? r.label,
      colors: { light: [r.color], dark: [r.color] },
    }]));
    return { data, config };
  }, [rows]);

  if (!rows.length) return null;
  const peak = max ?? Math.max(...rows.map((r) => Math.abs(r.amount)), 1);
  const fmt = (n: number) => privateText(money(n, currency));

  return (
    <div>
    {/* The ranking as a list, for a screen reader and for the server's markup:
        the bars and their labels exist only once the browser has drawn them. */}
    <ol className="sr-only">
      {rows.map((r, i) => <li key={i}>{r.label}: {money(r.amount, currency)}</li>)}
    </ol>
    <div style={{ height: rows.length * ROW + 8 }} aria-hidden>
      <EvilBarChart
        data={model.data}
        config={model.config}
        layout="horizontal"
        stackType="stacked"
        barRadius={4}
        className="aspect-auto h-full w-full"
        chartProps={{ margin: { top: 0, right: 84, bottom: 0, left: 0 } }}
        barCategoryGap={5}
      >
        <XAxis type="number" domain={[0, peak]} hide />
        <YAxis dataKey="label" type="category" width={200} tickLine={false} axisLine={false}
          interval={0}
          tickFormatter={(l: string) => (l.length > 30 ? `${l.slice(0, 29)}…` : l)} />
        {rows.map((r, i) => (
          <Bar key={key(i)} dataKey={key(i)}
            barProps={{
              dataKey: key(i),
              // The figure at the bar's end, so the ranking is readable without
              // hovering — the length compares, the number states.
              children: (
                <LabelList dataKey={key(i)} position="right" offset={8}
                  className="fill-foreground text-[12px] font-semibold tnum"
                  formatter={(v: unknown) => (typeof v === "number" ? fmt(r.amount) : "")} />
              ),
            }} />
        ))}
        <Tooltip valueFormatter={fmt} />
      </EvilBarChart>
    </div>
    </div>
  );
}
