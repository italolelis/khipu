"use client";
import { Money } from "@/components/ui/money";
import { ReferenceLine } from "recharts";
import type { ChartConfig } from "@/components/evilcharts/ui/recharts-chart";
import { EvilBarChart } from "@/components/evilcharts/charts/recharts-bar-chart";

const { Bar, XAxis, YAxis } = EvilBarChart;

/* ---------------------------------------------------------------------------
   Spend against a budget, where going over is the interesting part.

   THE BAR USED TO BE CAPPED AT THE BUDGET, which meant it stopped encoding
   anything at exactly the moment it mattered. Spending €3,000 against a €400
   budget and €99 against a €90 budget both drew a full-width red slab. Eight
   times over and a tenth over looked the same, and the budget marker was pinned
   at 100% where the full bar hid it. The reader could only recover the
   difference by reading the numbers — which is to say the chart was decoration.

   So the track runs to `OVERFLOW` of the budget, not to the budget. The budget
   sits at a fixed tick two thirds along, under-spending fills less than that,
   and an overspend visibly runs past it. A small overrun now looks small.

   BEYOND THE TRACK, THE NUMBER TAKES OVER. Nothing can encode 782% in a bar
   that also has to make 106% legible, so past the end the bar is clipped with a
   hard edge and the multiple is printed instead. A truncated bar that says
   "7.8×" is honest; a full bar that says nothing is not.

   Thin, because the design system says thin and because thirteen 19px slabs is a
   wall of colour. The row is now about 44px rather than 73, which is four more
   categories on a screen.
--------------------------------------------------------------------------- */

/** The track's right edge, as a multiple of the budget. */
const OVERFLOW = 1.5;
/** Where the budget sits along the track. */

export function BudgetBar({
  label, budget, actual, currency, note,
}: {
  label: string;
  budget: number;
  actual: number;
  currency: string;
  /** Optional second line, e.g. what is already committed against it. */
  note?: string;
}) {
  const ratio = budget > 0 ? actual / budget : 0;
  const over = actual - budget;
  const clipped = ratio > OVERFLOW;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2 text-[12.5px]">
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="tnum font-medium"><Money n={actual} currency={currency} /></span>
        <span className="w-[5.5rem] text-right tnum text-[11.5px]"
          style={{ color: over > 0 ? "var(--neg)" : "var(--pos)" }}>
          {over > 0 ? "+" : "−"}<Money n={Math.abs(over)} currency={currency} />
        </span>
      </div>

      <div className="flex items-center gap-2">
        {/* The track runs to OVERFLOW × budget; the fill is clipped at its end
            and the multiple printed beside it. The budget is a reference line
            the bar can visibly run past. */}
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2">
          <EvilBarChart
            data={[{ row: label, spent: budget > 0 ? Math.min(actual, budget * OVERFLOW) : 0 }]}
            config={{
              spent: { label, colors: { light: [over > 0 ? "var(--neg)" : "var(--pos)"], dark: [over > 0 ? "var(--neg)" : "var(--pos)"] } },
            } satisfies ChartConfig}
            layout="horizontal"
            barRadius={clipped ? 0 : 4}
            className="aspect-auto h-full w-full"
            chartProps={{ margin: { top: 0, right: 0, bottom: 0, left: 0 } }}
            barCategoryGap={0}
          >
            <XAxis type="number" hide domain={[0, Math.max(budget * OVERFLOW, 1)]} allowDataOverflow />
            <YAxis type="category" dataKey="row" hide />
            <Bar dataKey="spent" />
            <ReferenceLine x={budget} stroke="var(--foreground)" strokeOpacity={0.5} />
          </EvilBarChart>
        </div>

        <span className="w-[7.5rem] shrink-0 text-right text-[11px] tnum text-muted-foreground">
          {/* The multiple only where the bar cannot say it. Below the overflow
              the length already carries it, and a number on every row would be
              noise on the ones that are fine. */}
          {clipped
            ? <>{ratio.toFixed(1)}× of <Money n={budget} currency={currency} /></>
            : <>of <Money n={budget} currency={currency} /></>}
        </span>
      </div>

      {note && <p className="text-[11px] leading-snug text-muted-foreground">{note}</p>}
    </div>
  );
}
