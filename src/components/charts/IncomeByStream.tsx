"use client";
import { useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { monthIncomeLink } from "@/lib/income-links";
import { money, monthLabel } from "@/lib/format";
import { niceDomain } from "@/lib/chart-scale";
import { slot } from "@/components/ui/tone";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilComposedChart } from "@/components/evilcharts/charts/recharts-composed-chart";
import { chartModel, type IncomeWindow } from "@/lib/income-flow";
import { useChartPrivacy } from "./privacy";

const { Bar, Grid, Tooltip, XAxis, YAxis } = EvilComposedChart;

/* ---------------------------------------------------------------------------
   Income month by month, split by Income stream (khipu-private#420).

   ONE AXIS, EUROS, ANCHORED AT ZERO: a stacked bar of one measure. A stream's
   colour is its place in `order`, the ranking over every month any window reads,
   so choosing another window repaints no stream (docs/concepts/design.md: fixed slots, never
   cycled). Seven streams have a slot each; the rest are ONE "Other streams"
   series in the eighth, and whatever is not a stream (unsorted, filed under a
   spending Category, not itemised) is one muted "Not a stream" series, so every
   bar still adds up to the month's income and nothing is dropped from the
   drawing. The figures exist without the drawing in the `sr-only` list, which is
   what tests read.
--------------------------------------------------------------------------- */

const SLOTS = 7;
const STACK = "income";
const tick = (long: boolean) => (m: string) =>
  long && m.endsWith("-01") ? `Jan ${m.slice(2, 4)}` : monthLabel(m).slice(0, 1);

export function IncomeByStream({ window: w, order, currency }: { window: IncomeWindow; order: string[]; currency: string }) {
  const privateText = useChartPrivacy();
  const router = useRouter();
  const model = useMemo(() => {
    const { series, rows } = chartModel(w, order, SLOTS);
    const colour = (s: { key: string; kind: string }) =>
      s.kind === "stream" ? slot(order.indexOf(s.key)) : s.kind === "other" ? slot(SLOTS) : "var(--muted-foreground)";
    const peak = Math.max(...rows.map((r) => series.reduce((n, s) => n + ((r[s.key] as number | undefined) ?? 0), 0)), 1);
    const nice = niceDomain(0, peak);
    const step = nice.hi / nice.count;
    const config: ChartConfig = Object.fromEntries(
      series.map((s) => [s.key, { label: s.label, colors: { light: [colour(s)], dark: [colour(s)] } }]),
    );
    return {
      series: series.map((s) => ({ ...s, color: colour(s) })), config,
      // A missing part is a zero in the stack, not a gap.
      rows: rows.map((r) => ({ ...Object.fromEntries(series.map((s) => [s.key, 0])), ...r })),
      top: nice.hi, ticks: Array.from({ length: nice.count + 1 }, (_, k) => step * k),
    };
  }, [w, order]);

  if (w.bars.length < 2) {
    return (
      <p className="py-6 text-center text-[12.5px] text-muted-foreground">
        {w.bars.length === 1 ? "One closed month: its streams are listed beside. The chart needs two to draw." : "No closed month to draw yet."}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="hidden flex-wrap gap-x-4 gap-y-1 sm:flex">
        {model.series.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="size-2 rounded-[2px]" style={{ background: s.color }} aria-hidden />{s.label}
          </span>
        ))}
      </div>
      {/* NOT DRAWN ON A PHONE: the bars repeat what the total, the streams and the
          chain already say, and cost 160px of a page that has a screen budget
          (the Overview's phone ceiling in `tests/smoke.spec.ts`). Every month stays
          reachable in the `sr-only` list below and on the All tab. */}
      <div style={{ height: 140 }} className="hidden sm:block" aria-hidden>
        <EvilComposedChart data={model.rows} config={model.config} className="aspect-auto h-full w-full"
          chartProps={{ margin: { top: 6, right: 4, bottom: 0, left: 0 } }} barCategoryGap={6}>
          <Grid />
          <XAxis dataKey="month" interval={0} tickFormatter={tick(w.bars.length > 12)} />
          <YAxis domain={[0, model.top]} ticks={model.ticks} width={64}
            tickFormatter={(n: number) => privateText(money(n, currency))} />
          {model.series.map((s, i) => (
            <Bar key={s.key} dataKey={s.key} radius={i === model.series.length - 1 ? 4 : 0}
              barProps={{
                dataKey: s.key, stackId: STACK, cursor: "pointer",
                /* A BAR LEADS TO ITS MONTH'S CREDITS on the All tab. The drawing is
                   `aria-hidden`; the same links are the `sr-only` list below, which is
                   what a keyboard, a screen reader and the tests use. */
                onClick: (d: { payload?: { month?: string } }) => {
                  const m = d.payload?.month;
                  if (m) router.push(monthIncomeLink(m));
                },
              }} />
          ))}
          <Tooltip valueFormatter={(n) => privateText(money(n, currency))} labelFormatter={(m) => monthLabel(String(m))} />
        </EvilComposedChart>
      </div>
      <ol className="sr-only" data-slot="income-months">
        {model.rows.map((r) => (
          <li key={String(r.month)}>
            <Link href={monthIncomeLink(String(r.month))}>{monthLabel(String(r.month))}</Link>: {model.series.map((s) => `${s.label} ${money(Number(r[s.key]), currency)}`).join(", ")}
          </li>
        ))}
      </ol>
    </div>
  );
}
