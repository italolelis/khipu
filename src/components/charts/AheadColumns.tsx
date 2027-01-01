"use client";
import type { CSSProperties } from "react";
import { WithAmounts } from "@/components/ui/money";
import { SERIES_COLOR } from "@/components/ui/tone";
import { money, moneyCompact, monthLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Months that have not happened: what is due, or expected to arrive, in each.

   AN OUTLINE WITH A TINT, NEVER A SOLID FILL. Everything else in the app reports what
   happened, and a projection drawn in the same solid colour is read as the same kind of
   fact. `ahead` is that mark, in one place, for every chart that looks forward.

   A MONTH WITH NOTHING IN IT KEEPS ITS PLACE, so the axis is a continuous run of months
   and an empty one reads as free and not as missing.
--------------------------------------------------------------------------- */

/** The fill of a month still to come. */
export const ahead = (color: string): CSSProperties => ({
  borderColor: color, background: `color-mix(in oklab, ${color} 28%, transparent)`,
});

export function AheadColumns({ months, currency, height = 120, color = SERIES_COLOR.portfolio, detail }: {
  /** `month` is YYYY-MM. */
  months: Array<{ month: string; amount: number }>;
  currency: string; height?: number; color?: string;
  /** What a month is made of, for its tooltip. Leave amounts out of it while privacy is on. */
  detail?: (month: string) => string | undefined;
}) {
  const peak = Math.max(...months.map((m) => m.amount), 1);
  return (
    <ol data-slot="ahead-columns" className="flex gap-1">
      {months.map((m) => {
        const name = monthLabel(`${m.month}-01`);
        return (
          <li key={m.month} data-month={m.month} title={detail?.(m.month)} className="flex min-w-0 flex-1 flex-col items-center gap-1">
            <span aria-hidden className="flex w-full items-end border-b border-border" style={{ height }}>
              {m.amount > 0 && (
                <span className="mx-auto block min-h-1 w-full max-w-7 rounded-t-[4px] border-2 border-b-0"
                  style={{ ...ahead(color), height: `${(m.amount / peak) * 100}%` }} />
              )}
            </span>
            <span className="text-sm text-muted-foreground">
              <span className="sr-only">{name}</span>
              <span aria-hidden>{name.slice(0, 1)}<span className="max-sm:hidden">{name.slice(1, 3)}</span></span>
            </span>
            {/* The figure under each month from `sm`: twelve of them do not fit a phone, where
                the row under the chart or the table below carries them. */}
            <span className={cn("text-sm tnum max-sm:sr-only", m.amount > 0 ? "font-medium" : "text-muted-foreground")}>
              <WithAmounts text={m.amount < 1000 ? money(m.amount, currency) : moneyCompact(m.amount, currency)} />
            </span>
          </li>
        );
      })}
    </ol>
  );
}
