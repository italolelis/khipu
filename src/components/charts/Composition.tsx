"use client";
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { money, pct } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilBarChart } from "@/components/evilcharts/charts/recharts-bar-chart";
import { Money, WithAmounts } from "@/components/ui/money";
import { useChartPrivacy } from "./privacy";

const { Bar, XAxis, YAxis, Tooltip } = EvilBarChart;

/* A slice narrower than this is drawn at this, so it stays visible and
   hoverable; the tooltip label carries the true figure for exactly that
   reason — the drawn length is not the value for the smallest parts. */
const MIN_SHARE = 0.012;

/* ---------------------------------------------------------------------------
   A single stacked bar: where the money is.

   Chosen over a donut deliberately. The question here is "what proportion of
   the whole is each part, and how do the parts compare" — a length judgement,
   which people read accurately, rather than an angle judgement, which they do
   not. A donut also wastes its centre and forces a legend for slices too thin
   to label.

   One bar rather than several because there is exactly one whole. Small parts
   stay visible via a minimum width and the hover layer, instead of being folded
   into "Other" where they would stop being clickable.
--------------------------------------------------------------------------- */

export type Slice = {
  label: string; value: number; color: string; note?: string;
  /**
   * Where this slice lives in full.
   *
   * Plum's best idea, and the cheapest to copy: a composition bar whose rows
   * are each a chevron into their own screen answers "how much" and "where is
   * it" in one glance and about 200px, with no chart and no accordion. A
   * legend that only highlights on hover is a legend; a legend that navigates
   * is the whole breakdown.
   */
  goTo?: string;
};

export function Composition({
  slices, currency, total, debt, net, onNavigate,
}: {
  slices: Slice[]; currency: string; total?: number;
  /** Handed the slice's `goTo` when a row is clicked. */
  onNavigate?: (tab: string) => void;
  /** Drawn as a claim against the bar rather than a slice of it. */
  debt?: number;
  /** Assets minus debt. Shown as the figure that actually belongs to you. */
  net?: number;
}) {
  const privateText = useChartPrivacy();
  const [hover, setHover] = useState<number | null>(null);
  const live = slices.filter((s) => s.value > 0);
  const sum = total ?? live.reduce((s, x) => s + x.value, 0);
  if (!live.length || sum <= 0) {
    return <p className="py-6 text-center text-[12.5px] text-muted-foreground">Nothing to show yet.</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      {/* ONE ROW, one series per part, stacked to the whole. */}
      <div style={{ height: 36 }}>
        <EvilBarChart
          data={[Object.fromEntries([["row", "assets"], ...live.map((x, i) => [`s${i}`, Math.max(x.value, sum * MIN_SHARE)])])]}
          config={Object.fromEntries(live.map((x, i) => [`s${i}`, {
            label: privateText(`${x.label} — ${money(x.value, currency)} · ${pct((x.value / sum) * 100, 0)}`),
            colors: { light: [x.color], dark: [x.color] },
          }])) as ChartConfig}
          layout="horizontal"
          stackType="stacked"
          barRadius={0}
          className="aspect-auto h-full w-full"
          chartProps={{ margin: { top: 0, right: 0, bottom: 0, left: 0 }, onMouseLeave: () => setHover(null) }}
          barCategoryGap={0}
        >
          <XAxis type="number" hide domain={[0, "dataMax"]} />
          <YAxis type="category" dataKey="row" hide />
          {live.map((x, i) => (
            <Bar key={x.label} dataKey={`s${i}`} radius={6} enableHoverHighlight />
          ))}
          <Tooltip valueFormatter={() => ""} />
        </EvilBarChart>
      </div>

      {/* Debt is a CLAIM on the bar above, not a slice of it.
          Showing gross assets beside a net-worth tile with no visible
          liability reads as a contradiction: two large numbers, no explanation
          of the gap. The under-bar makes the gap the point. */}
      {debt !== undefined && debt > 0 && (
        <div className="flex flex-col gap-1">
          <div style={{ height: 10 }}>
            <EvilBarChart
              data={[{ row: "debt", debt: Math.min(debt, sum), rest: Math.max(sum - debt, 0) }]}
              config={{
                debt: { label: privateText(`Owed — ${money(debt, currency)}`), colors: { light: ["var(--neg)"], dark: ["var(--neg)"] } },
                rest: { label: "Yours", colors: { light: ["var(--surface-2)"], dark: ["var(--surface-2)"] } },
              } satisfies ChartConfig}
              layout="horizontal"
              stackType="stacked"
              barRadius={0}
              className="aspect-auto h-full w-full"
              chartProps={{ margin: { top: 0, right: 0, bottom: 0, left: 0 } }}
              barCategoryGap={0}
            >
              <XAxis type="number" hide domain={[0, sum]} />
              <YAxis type="category" dataKey="row" hide />
              <Bar dataKey="debt" radius={5} />
              <Bar dataKey="rest" radius={5} />
            </EvilBarChart>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-3 text-[11.5px]">
            <span className="text-muted-foreground">
              Owed <span className="font-semibold tnum text-[var(--neg)]"><Money n={debt} currency={currency} /></span>
            </span>
            {net !== undefined && (
              <span className="text-muted-foreground">
                Yours <span className="font-semibold tnum text-foreground"><Money n={net} currency={currency} /></span>
              </span>
            )}
            <span className="text-muted-foreground/70">
              {pct((debt / sum) * 100, 0)} of assets
            </span>
          </div>
        </div>
      )}

      {/* `data-slot`, so a test can read WHICH parts are in the bar rather
          than only that the bar has parts. A card that switches between
          several readings of one total can wire a tab to the wrong array
          and still render a plausible bar with a plausible legend. */}
      <div data-slot="composition-legend" className="flex flex-wrap gap-x-5 gap-y-1.5">
        {live.map((s, i) => (
          <button
            key={s.label}
            onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
            onClick={() => s.goTo && onNavigate?.(s.goTo)}
            aria-label={s.goTo ? `${s.label} — open ${s.goTo}` : undefined}
            className={cn(
              "flex items-baseline gap-1.5 text-left",
              s.goTo && "group cursor-pointer",
            )}
          >
            <span className="mt-1 size-2 shrink-0 rounded-[2px]" style={{ background: s.color }} aria-hidden />
            <span className="text-[11.5px] text-muted-foreground group-hover:text-foreground">{s.label}</span>
            <span className="text-[12px] font-semibold tnum"><Money n={s.value} currency={currency} /></span>
            <span className="text-[11px] text-muted-foreground/70">{pct((s.value / sum) * 100, 0)}</span>
            {s.goTo && (
              <ChevronRight className="size-3 self-center text-muted-foreground/0 group-hover:text-muted-foreground" aria-hidden />
            )}
          </button>
        ))}
      </div>

      {hover !== null && live[hover]?.note && (
        <p className="text-[11.5px] leading-relaxed text-muted-foreground"><WithAmounts text={live[hover]!.note!} /></p>
      )}
    </div>
  );
}
