import Link from "next/link";
import type { ReactNode } from "react";
import { Money } from "@/components/ui/money";
import { SERIES_COLOR } from "@/components/ui/tone";
import { cn } from "@/lib/utils";

export type RankedRow = {
  label: ReactNode; amount: number;
  /** Absent for a list of one kind of thing, which is one colour: the length is the data. */
  color?: string;
  /** Read after the amount, quietly: a share, a count. */
  meta?: ReactNode;
  href?: string;
};

/* ---------------------------------------------------------------------------
   A ranked list with a bar on each row.

   Chosen over a pie or a treemap because comparing many long-named amounts precisely is
   exactly what a bar is for.

   ROWS OF TEXT WITH A BAR IN THEM, not a chart with labels round it (ADR-0048). The name
   and the amount are the row, in the server's markup and at the page's own text size,
   and the bar is as long as its share of the longest. Drawn by the chart library this
   measured the names in a fixed 200px and cut the long ones.

   `max` pins the scale when two lists must be read against each other, which is what
   makes rent and coffee comparable across Cashflow's groups.
--------------------------------------------------------------------------- */

export function RankedBars({ rows, currency = "EUR", max, className }: {
  rows: RankedRow[]; currency?: string; max?: number; className?: string;
}) {
  if (!rows.length) return null;
  const peak = max ?? Math.max(...rows.map((r) => Math.abs(r.amount)), 1);
  return (
    <ol data-slot="ranked-bars" className={cn("flex flex-col gap-3", className)}>
      {rows.map((r, i) => {
        const row = (
          <>
            <span className="min-w-0 text-pretty">{r.label}</span>
            {/* The amount rides at the bar's end, so its own width is taken off the bar's
                full length: the longest bar and its figure fit the row together. */}
            <span className="flex min-w-0 items-center gap-2">
              <span aria-hidden data-slot="bar" className="h-4 min-w-[3px] shrink rounded-r-[4px]"
                style={{ width: `${(Math.abs(r.amount) / peak) * 100}%`, background: r.color ?? SERIES_COLOR.portfolio }} />
              <span className="shrink-0 font-medium whitespace-nowrap">
                <Money n={r.amount} currency={currency} />
                {r.meta && <span className="ml-2 font-normal text-muted-foreground">{r.meta}</span>}
              </span>
            </span>
          </>
        );
        const cls = "grid grid-cols-[minmax(96px,2fr)_3fr] items-center gap-4 text-base sm:grid-cols-[minmax(120px,1fr)_minmax(0,2.6fr)]";
        return (
          <li key={i}>
            {r.href
              ? <Link href={r.href} className={cn(cls, "rounded-sm hover:[&>span:first-child]:underline")}>{row}</Link>
              : <div className={cls}>{row}</div>}
          </li>
        );
      })}
    </ol>
  );
}
