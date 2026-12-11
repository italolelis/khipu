"use client";
import { useMemo } from "react";
import { money, monthLabel } from "@/lib/format";
import { niceDomain } from "@/lib/chart-scale";
import { SPEND_BUCKET_OPTIONS } from "@/lib/buckets";
import type { SpendBucket } from "@/lib/schema";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilComposedChart } from "@/components/evilcharts/charts/recharts-composed-chart";
import type { FlowMonth } from "@/lib/overview-charts";
import { useChartPrivacy } from "./privacy";

const { Bar, Line, Grid, Tooltip, XAxis, YAxis } = EvilComposedChart;

/* ---------------------------------------------------------------------------
   Closed months, a window of them: what came in, and the three ways it went out.

   STACKED BUCKETS AGAINST AN INCOME LINE, so the gap between the top of a bar
   and the line is that month's surplus — the one reading of a year that a
   single typical month cannot give. CLOSED MONTHS ONLY, the same ones the
   health score reads (`lib/overview-charts.ts`), so nothing here is hatched:
   a month still running, or one a broken bank left short, is not on it.

   One axis, one unit — euros — so income and spending may share it. Spend
   anchors at zero (docs/concepts/design.md § Charts).
--------------------------------------------------------------------------- */

const STACK = "spend";
/** Income's line, and what any tile tied to it wears (the overview's money in). */
export const INCOME_COLOR = "var(--foreground)";

/* THE AXIS NAMES THE YEAR ONCE A WINDOW PASSES TWELVE MONTHS. A month's initial
   alone read J F M A M J J A S O N D, which is a year; across the timeframe's
   longer windows it read the same letters twice with nothing to say which year —
   the "Mar … Mar … Mar" `PeriodFilter` was rebuilt to stop. So past twelve, each
   January is "Jan 26" and the other months keep their initial. */
const tick = (long: boolean) => (m: string) =>
  long && m.endsWith("-01") ? `Jan ${m.slice(2, 4)}` : monthLabel(m).slice(0, 1);
const SEGMENTS: Array<{ key: SpendBucket; label: string; color: string }> =
  SPEND_BUCKET_OPTIONS.map((b) => ({ key: b.value as SpendBucket, label: b.label, color: b.color }));

export function MonthlyFlow({ months, currency }: { months: FlowMonth[]; currency: string }) {
  const privateText = useChartPrivacy();
  const model = useMemo(() => {
    const peak = Math.max(...months.map((m) => Math.max(m.fixed + m.invest + m.variable, m.income)), 1);
    const nice = niceDomain(0, peak);
    const step = nice.hi / nice.count;
    const config: ChartConfig = {
      ...Object.fromEntries(SEGMENTS.map((s) => [s.key, { label: s.label, colors: { light: [s.color], dark: [s.color] } }])),
      income: { label: "Income", colors: { light: [INCOME_COLOR], dark: [INCOME_COLOR] } },
    };
    /* A MONTH NO SPENDING SOURCE REACHES KEEPS ITS PLACE ON THE AXIS BUT HAS NO BARS: a
       bar of nothing reads as a month of no spending, and what is missing is the data.
       Its income (a broker's dividends) is real and stays on the line. */
    const uncovered = new Set(months.filter((m) => m.uncovered).map((m) => m.month));
    return {
      uncovered,
      rows: months.map(({ uncovered: gap, ...m }): Record<string, string | number | null> => ({
        ...m,
        ...(gap ? { fixed: null, variable: null, invest: null } : {}),
        income: m.income > 0 ? m.income : null,
      })),
      top: nice.hi, ticks: Array.from({ length: nice.count + 1 }, (_, k) => step * k), config,
    };
  }, [months]);

  /* TWO MONTHS OR NO CHART: an income line through one point is a dot, not a
     reading. Said for any window since the overview's timeframe arrived —
     "Last month" is always one, and its figures are the tiles above. */
  if (months.length < 2) {
    return (
      <p className="py-6 text-center text-[12.5px] text-muted-foreground">
        {months.length === 1
          ? "One closed month: its figures are the tiles above. The chart needs two to draw."
          : "No closed month to draw yet."}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {SEGMENTS.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="size-2 rounded-[2px]" style={{ background: s.color }} aria-hidden />{s.label}
          </span>
        ))}
        <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="h-0.5 w-3.5 rounded-full bg-foreground" aria-hidden /> Income
        </span>
        {model.uncovered.size > 0 && (
          <span className="text-[11px] text-muted-foreground">
            No bars where there is no bank data: a gap in the data, not a month of no spending.
          </span>
        )}
      </div>
      <div style={{ height: 200 }} aria-hidden>
        <EvilComposedChart data={model.rows} config={model.config} className="aspect-auto h-full w-full"
          chartProps={{ margin: { top: 6, right: 4, bottom: 0, left: 0 } }} barCategoryGap={6}>
          <Grid />
          <XAxis dataKey="month" interval={0} tickFormatter={tick(months.length > 12)} />
          <YAxis domain={[0, model.top]} ticks={model.ticks} width={64}
            tickFormatter={(n: number) => privateText(money(n, currency))} />
          {SEGMENTS.map((s, i) => (
            <Bar key={s.key} dataKey={s.key} radius={i === SEGMENTS.length - 1 ? 4 : 0}
              barProps={{ dataKey: s.key, stackId: STACK }} />
          ))}
          <Line dataKey="income" strokeVariant="solid" />
          <Tooltip valueFormatter={(n) => privateText(money(n, currency))} labelFormatter={(m) => monthLabel(String(m)) + (model.uncovered.has(String(m)) ? " — no bank data" : "")} />
        </EvilComposedChart>
      </div>
      {/* The months as a list, for a screen reader and for the server's markup —
          in the words the tiles above use: spent is fixed and day-to-day, and
          invested is its own figure, never folded into what was spent. */}
      <ol className="sr-only">
        {months.map((m) => (
          <li key={m.month}>
            {monthLabel(m.month)}: income {money(m.income, currency)},
            {m.uncovered
              ? " no bank data for this month"
              : <> spent {money(m.fixed + m.variable, currency)}, invested {money(m.invest, currency)}</>}
          </li>
        ))}
      </ol>
    </div>
  );
}
