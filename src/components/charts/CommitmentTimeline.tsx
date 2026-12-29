"use client";
import { useState } from "react";
import { ReferenceDot, Tooltip as RechartsTooltip } from "recharts";
import { moneyCompact, monthLabel } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { niceDomain } from "@/lib/chart-scale";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilBarChart } from "@/components/evilcharts/charts/recharts-bar-chart";
import { cn } from "@/lib/utils";
import { Dt } from "@/components/ui/date-text";
import { useChartPrivacy } from "./privacy";

/* ---------------------------------------------------------------------------
   What is already spoken for, month by month, and when you lose the choice.

   THIS IS THE ONE CHART IN THE APP THAT LOOKS FORWARD. Everything else reports
   what happened; a committed-spend view answers the question a cashflow report
   only implies — of next month's money, how much is decided before I decide
   anything. That is why the axis carries months that have not happened, and why
   every label says so.

   Two encodings, and they are deliberately different KINDS of mark:

     BARS are money — the charges expected in that month. Length, because that
     is the comparison people read accurately.

     PINS are deadlines — the last day notice can be given. They are drawn ON
     the month they fall in, not as a second series, because a deadline has no
     magnitude and giving it one would invite reading it against the axis. A
     deadline in a month with a small bar can matter far more than a large bar.

   Not a dual axis, for the same reason: two measures of different scale get one
   axis each or they get different marks. Here they get different marks.

   A bar is drawn for a month with nothing in it too, at zero height, so the
   axis stays a continuous run of months rather than skipping to the next one
   with a charge — a gap would read as a missing month rather than a free one.
--------------------------------------------------------------------------- */

export type TimelineMonth = {
  month: string;
  total: number;
  charges: Array<{ name: string; date: string; amount: number }>;
};

export type TimelinePin = {
  /** YYYY-MM-DD, the last day to give notice. */
  date: string;
  name: string;
  /** What one further term costs if it slips, in `currency`; null when no price is known. */
  cost: number | null;
  /** The contract's own currency, which need not be the one the bars are in. */
  currency: string;
  urgent: boolean;
};

const HEIGHT = 160;

/**
 * Bars stop widening past this.
 *
 * Twelve months across a full-width card gives each one about 80px, and a
 * committed-spend series is nearly FLAT by nature — the same subscriptions bill
 * every month — so at full width it rendered as one solid slab of colour with
 * hairlines in it. Nothing was wrong with the data; the mark was simply far too
 * heavy for what it says. Capping the width and centring each bar in its slot
 * turns the same figures back into a series, and leaves room for the deadline
 * pins to be seen against the surface rather than against a wall of fill.
 */
const MAX_BAR = 30;

const { Bar, Grid, XAxis, YAxis } = EvilBarChart;

/* A projection, mixed toward the surface rather than full-strength brand: it
   should not out-weigh the figures on the page that actually happened. */
const CONFIG = {
  total: {
    label: "Due",
    colors: {
      light: ["color-mix(in oklab, var(--brand) 78%, transparent)"],
      dark: ["color-mix(in oklab, var(--brand) 78%, transparent)"],
    },
  },
} satisfies ChartConfig;

/** A deadline: a diamond clear of the bar it sits on, never part of its height. */
function Pin({ cx, cy, urgent }: { cx?: number; cy?: number; urgent: boolean }) {
  if (cx === undefined || cy === undefined) return <g />;
  const y = cy - 9;
  return (
    <path
      d={`M${cx},${y - 4.5} L${cx + 4.5},${y} L${cx},${y + 4.5} L${cx - 4.5},${y} Z`}
      fill={urgent ? "var(--neg)" : "var(--chart-4)"}
      stroke="var(--background)" strokeWidth={2}
    />
  );
}

export function CommitmentTimeline({
  months, pins, currency,
}: {
  months: TimelineMonth[];
  pins: TimelinePin[];
  currency: string;
}) {
  const privateText = useChartPrivacy();
  const [hover, setHover] = useState<number | null>(null);
  if (!months.length) return null;

  const peak = Math.max(...months.map((m) => m.total), 1);
  const top = niceDomain(0, peak).hi;

  const pinsByMonth = new Map<string, TimelinePin[]>();
  for (const pin of pins) {
    const key = pin.date.slice(0, 7);
    pinsByMonth.set(key, [...(pinsByMonth.get(key) ?? []), pin]);
  }

  const active = hover === null ? null : months[hover]!;

  return (
    <div className="flex flex-col gap-2">
      {/* A bar for every month, an empty one included, so the axis stays a
          continuous run of months rather than skipping to the next charge. */}
      <div style={{ height: HEIGHT }}>
        <EvilBarChart
          data={months.map((m) => ({ month: m.month, total: m.total }))}
          config={CONFIG}
          className="aspect-auto h-full w-full"
          barRadius={4}
          chartProps={{
            margin: { top: 16, right: 4, bottom: 0, left: 0 },
            onMouseMove: (state) => {
              const i = Number(state?.activeTooltipIndex);
              setHover(Number.isInteger(i) ? i : null);
            },
            onMouseLeave: () => setHover(null),
          }}
        >
          <Grid />
          {/* Just the month initial at this density: twelve three-letter
              labels collide below about 600px and rotating them is worse. */}
          <XAxis dataKey="month" interval={0}
            tickFormatter={(m: string) => monthLabel(`${m}-01`).slice(0, 1)} />
          {/* Two labels, zero and the top: a committed series is nearly flat,
              and a full set of gridlines would be the loudest thing on it. */}
          <YAxis domain={[0, top]} ticks={[0, top]} width={44}
            tickFormatter={(n: number) => privateText(moneyCompact(n, currency))} />
          <Bar dataKey="total" barProps={{ dataKey: "total", maxBarSize: MAX_BAR }} />
          {/* Hover drives the fixed panel below, never a box over the bars. */}
          <RechartsTooltip content={() => null} cursor={{ fill: "var(--muted)", opacity: 0.4 }} />
          {months.map((m) => {
            const monthPins = pinsByMonth.get(m.month) ?? [];
            return monthPins.length ? (
              <ReferenceDot key={`pin-${m.month}`} x={m.month} y={m.total}
                shape={(p: { cx?: number; cy?: number }) =>
                  <Pin cx={p.cx} cy={p.cy} urgent={monthPins.some((x) => x.urgent)} />} />
            ) : null;
          })}
        </EvilBarChart>
      </div>

      {/* The detail sits BELOW at a fixed height rather than floating over the
          bars. A tooltip that covers the neighbouring bars removes the
          comparison the chart exists for, and one that reflows the page as it
          appears makes the whole card jump on hover. */}
      <div className="min-h-[62px] rounded-lg bg-surface-2 px-3 py-2 text-[11.5px]">
        {active ? (
          <>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-semibold">{monthLabel(`${active.month}-01`)}</span>
              <span className="tabular-nums"><Money n={active.total} currency={currency} /> due</span>
              <span className="text-muted-foreground">
                · {active.charges.length} charge{active.charges.length === 1 ? "" : "s"}
              </span>
            </div>
            <p className="mt-0.5 truncate text-muted-foreground">
              {active.charges.length
                ? active.charges.map((c) => `${c.date.slice(8)} ${c.name}`).join(" · ")
                : "Nothing expected."}
            </p>
            {(pinsByMonth.get(active.month) ?? []).map((p) => (
              <p key={`${p.date}-${p.name}`} className={cn("mt-0.5", p.urgent ? "text-[var(--neg)]" : "text-[var(--chart-4)]")}>
                Decide by <Dt iso={p.date} /> — {p.name}
                {p.cost === null ? "." : <>, or <Money n={p.cost} currency={p.currency} /> more.</>}
              </p>
            ))}
          </>
        ) : (
          <p className="text-muted-foreground">
            Hover a month for what is due in it. Every figure here is predicted from the billing
            rhythm — none of it has happened yet.
          </p>
        )}
      </div>
    </div>
  );
}
