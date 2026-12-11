"use client";
import { useMemo } from "react";
import { ChevronRight } from "lucide-react";
import { money, pct } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Money } from "@/components/ui/money";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilPieChart } from "@/components/evilcharts/charts/recharts-pie-chart";
import type { Slice } from "./Composition";
import { foldSlices } from "./donut-model";
import { useChartPrivacy } from "./privacy";

const { Pie, Tooltip } = EvilPieChart;

/* ---------------------------------------------------------------------------
   A donut, for "roughly what share of the whole" — EvilCharts' pie chart.

   NOT A REPLACEMENT FOR `Composition`, and docs/concepts/design.md § 6 is why. A length is
   read accurately and an angle is not, so the overview's "Where the money is"
   stays a bar: it is the first chart on the home screen and the comparison is
   the point. A donut earns a place where the reader wants the SHAPE of a total
   at a glance and the exact figures are right beside it — which this enforces:

   - at most six parts (`donut-model.ts` folds the rest into a named "Other");
   - a legend beside the ring with every amount and share, which navigates
     where a part has somewhere to go, exactly as `Composition`'s does;
   - the total in the hole is a label, never a page's hero figure — trapping the
     hero in a ring is the Vyzer mistake § 6 records.
--------------------------------------------------------------------------- */

const SIZE = 168;

export function Donut({
  slices, currency, total, centre, onNavigate, stacked = false,
}: {
  /** Ring above the legend, for a narrow card where side by side squeezes the names out. */
  stacked?: boolean;
  slices: Slice[];
  currency: string;
  /** The whole, when it is not the sum of the slices drawn. */
  total?: number;
  /** A word for the hole, under the total: "assets", "invested". */
  centre?: string;
  onNavigate?: (goTo: string) => void;
}) {
  const privateText = useChartPrivacy();
  const parts = useMemo(() => foldSlices(slices, "var(--muted-foreground)"), [slices]);
  /* A NEGATIVE SLICE IS NOT A PART OF THE RING, but it is part of the whole: a debit at a
     broker comes off what the reader owns. `foldSlices` leaves it out of the ring, and it
     is listed beside the legend so the figure in the hole is the sum of what is shown. */
  const owed = slices.filter((x) => x.value < 0);
  const sum = total ?? parts.reduce((n, x) => n + x.value, 0) + owed.reduce((n, x) => n + x.value, 0);
  const model = useMemo(() => ({
    // Named by index: EvilCharts builds a CSS gradient id from each name.
    data: parts.map((x, i) => ({ name: `p${i}`, value: x.value })),
    config: Object.fromEntries(parts.map((x, i) => [`p${i}`, {
      label: x.label, colors: { light: [x.color], dark: [x.color] },
    }])) as ChartConfig,
  }), [parts]);

  if (!parts.length || sum <= 0) {
    return <p className="py-6 text-center text-[12.5px] text-muted-foreground">Nothing to show yet.</p>;
  }

  return (
    <div className={cn("flex flex-col items-center gap-5", !stacked && "sm:flex-row sm:items-center")}>
      <div className="relative shrink-0" style={{ width: SIZE, height: SIZE }}>
        <div aria-hidden className="h-full w-full">
          <EvilPieChart data={model.data} config={model.config} dataKey="value" nameKey="name"
            className="aspect-square h-full w-full">
            <Pie innerRadius="64%" outerRadius="100%" paddingAngle={2} cornerRadius={4} />
            <Tooltip valueFormatter={(v) => privateText(`${money(v, currency)} · ${pct((v / sum) * 100, 0)}`)} />
          </EvilPieChart>
        </div>
        {/* THE TOTAL IS NOT `aria-hidden` WITH THE RING, because privacy mode makes it
            a tab stop that reveals it (khipu-private#369), and a focusable element inside a hidden
            subtree is announced as nothing. It is a figure the legend does not give,
            so a screen reader gaining it loses nothing. Its own pointer events, so a
            hover reaches the marker through the overlay that lets the ring's go by. */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="pointer-events-auto text-[15px] font-semibold tnum"><Money n={sum} currency={currency} /></span>
          {centre && <span className="text-[11px] text-muted-foreground">{centre}</span>}
        </div>
      </div>

      {/* The exact figures, every one. A donut without them is a picture. */}
      <ul data-slot="donut-legend" className="flex w-full min-w-0 flex-col gap-1.5 sm:max-w-md">
        {parts.map((x) => (
          <li key={x.label}>
            <button
              type="button"
              onClick={() => x.goTo && onNavigate?.(x.goTo)}
              title={x.note ? privateText(x.note) : undefined}
              className={cn(
                "flex w-full items-baseline gap-2 text-left text-[12.5px]",
                x.goTo ? "group cursor-pointer" : "cursor-default",
              )}
            >
              <span className="size-2 shrink-0 self-center rounded-[2px]" style={{ background: x.color }} aria-hidden />
              <span className="min-w-0 flex-1 truncate text-muted-foreground group-hover:text-foreground">{x.label}</span>
              <span className="font-semibold tnum"><Money n={x.value} currency={currency} /></span>
              <span className="w-10 text-right text-[11.5px] tnum text-muted-foreground">{pct((x.value / sum) * 100, 0)}</span>
              {x.goTo && <ChevronRight className="size-3 self-center text-muted-foreground/0 group-hover:text-muted-foreground" aria-hidden />}
            </button>
          </li>
        ))}
        {owed.map((x) => (
          <li key={x.label} className="flex w-full items-baseline gap-2 text-[12.5px]">
            <span className="size-2 shrink-0 self-center rounded-[2px] border border-muted-foreground/60" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{x.label}</span>
            <span className="font-semibold tnum"><Money n={x.value} currency={currency} /></span>
            <span className="w-10 text-right text-[11.5px] tnum text-muted-foreground">{pct((x.value / sum) * 100, 0)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
