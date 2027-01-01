"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Money } from "@/components/ui/money";
import { SPEND_BUCKET_OPTIONS, LEFT_OVER } from "@/lib/buckets";
import { money, monthLabel } from "@/lib/format";
import type { FlowMonth } from "@/lib/overview-charts";
import { cn } from "@/lib/utils";
import { monthColumns, type ColumnPart, type MonthColumn } from "./month-columns-model";
import { Swatch } from "./PartsBar";
import { useChartPrivacy } from "./privacy";

/* ---------------------------------------------------------------------------
   A run of months, one column each. The model says what a column is; this draws it.

   THE LEGEND IS THE READOUT. Pointing at a month, or tabbing to it, puts that month's
   name and four amounts into the legend, in the place the colours are already explained.
   A box that follows the pointer covers the neighbouring months, and on a phone it is
   under the finger.

   ONE AXIS, ONE UNIT. The gridlines are rules behind the columns and nothing more.

   WITH `hrefOf` EACH COLUMN IS A LINK TO ITS MONTH and the chosen one stands out: on
   Cashflow this is how a month is picked, so there is no second control for it.
--------------------------------------------------------------------------- */

const PART: Record<ColumnPart, { label: string; color: string }> = {
  ...(Object.fromEntries(SPEND_BUCKET_OPTIONS.map((b) => [b.value, { label: b.flow, color: b.color }])) as
    Record<Exclude<ColumnPart, "left">, { label: string; color: string }>),
  left: { label: LEFT_OVER.label, color: LEFT_OVER.color },
};
const ORDER: ColumnPart[] = ["fixed", "variable", "invest", "left"];

/* THE AXIS NAMES THE YEAR ONCE A WINDOW PASSES TWELVE MONTHS: past that the same initial
   comes round twice, so each January says its year and the rest keep one letter. */
const short = (month: string) => monthLabel(month).split(" ")[0]!.slice(0, 3);
const tick = (month: string) => month.endsWith("-01") ? `${short(month)} ${month.slice(2, 4)}` : short(month)[0]!;

const said = (c: MonthColumn, currency: string) => {
  const of = (k: ColumnPart) => money(c.parts.find((p) => p.key === k)?.amount ?? 0, currency);
  return `${monthLabel(c.month)}: ${money(c.income, currency)} came in, ${of("fixed")} fixed, ${of("variable")} day-to-day, `
    + `${of("invest")} invested, ${c.incomeAt === undefined ? `${of("left")} left over` : `${money(-c.left, currency)} more went out than came in`}`;
};

export function MonthColumns({ months, currency, selected, hrefOf, height = 200 }: {
  months: FlowMonth[]; currency: string;
  /** The month the page is about. The others step back. */
  selected?: string;
  hrefOf?: (month: string) => string;
  height?: number;
}) {
  const privateText = useChartPrivacy();
  const [over, setOver] = useState<string | null>(null);
  const model = useMemo(() => monthColumns(months), [months]);
  const long = months.length > 12;
  const read = model.columns.find((c) => c.month === over);
  const anyShort = model.columns.some((c) => c.incomeAt !== undefined);

  return (
    <div className="flex flex-col gap-4" onPointerLeave={() => setOver(null)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); }}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
        <div aria-hidden className="-my-2.5 flex flex-col-reverse justify-between text-sm text-muted-foreground"
          style={{ height: height + 20 }}>
          {model.ticks.map((t) => <span key={t} className="tnum">{privateText(money(t, currency))}</span>)}
        </div>
        <div className="relative" style={{ height }}>
          <div aria-hidden className="absolute inset-0 flex flex-col justify-between">
            {model.ticks.map((t) => <span key={t} className="h-px bg-border" />)}
          </div>
          <ol className="absolute inset-0 flex">
            {model.columns.map((c) => {
              const chosen = c.month === selected;
              const quiet = over ? over !== c.month : selected !== undefined && !chosen;
              const column = (
                <span className={cn("relative mx-auto flex h-full w-full max-w-7 flex-col-reverse transition-opacity", quiet && "opacity-40")}>
                  {c.parts.map((p, i) => (
                    <span key={p.key} data-part={p.key}
                      className={cn("block min-h-[3px]", i === c.parts.length - 1 ? "rounded-t-[4px]" : "border-t-2 border-background")}
                      style={{ height: `${p.height}%`, background: PART[p.key].color, backgroundClip: "padding-box" }} />
                  ))}
                  {c.incomeAt !== undefined && (
                    <span data-slot="income-line" className="absolute -inset-x-1 h-1 translate-y-1/2 border-y border-background bg-foreground"
                      style={{ bottom: `${c.incomeAt}%`, height: 4 }} />
                  )}
                </span>
              );
              const label = (
                <span className={cn("absolute inset-x-0 top-full mt-2 text-center text-sm whitespace-nowrap",
                  chosen ? "font-semibold" : "text-muted-foreground")}>
                  <span className={cn(chosen && "border-b-2 border-brand pb-0.5")}>
                    {/* ONE LETTER ON A PHONE, except the month the page is about: twelve names of
                        three letters do not fit 300px, and one does. */}
                    {long ? tick(c.month) : chosen ? short(c.month) : <>
                      <span className="max-sm:hidden">{short(c.month)}</span>
                      <span className="sm:hidden">{short(c.month)[0]}</span>
                    </>}
                  </span>
                </span>
              );
              return (
                <li key={c.month} data-month={c.month} className="relative min-w-0 flex-1 px-0.5"
                  onPointerEnter={() => setOver(c.month)} onClick={() => setOver(c.month)}>
                  {hrefOf
                    ? (
                      <Link href={hrefOf(c.month)} prefetch={false} scroll={false} aria-label={said(c, currency)} aria-current={chosen ? "true" : undefined}
                        onFocus={() => setOver(c.month)}
                        className="block h-full rounded-sm">
                        <span aria-hidden className="block h-full">{column}{label}</span>
                      </Link>
                    )
                    : <><span className="sr-only">{said(c, currency)}</span><span aria-hidden className="block h-full">{column}{label}</span></>}
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      {/* READ OUT LIKE ANYTHING ELSE. With amounts hidden each figure here is a tab stop, and a
          tab stop inside something hidden from a screen reader is a stop that says nothing. */}
      <div data-slot="months-legend"
        className="mt-6 flex flex-wrap items-baseline gap-x-6 gap-y-2 text-base max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-4">
        <span className="min-w-28 text-muted-foreground max-sm:col-span-2">
          {read ? monthLabel(read.month) : hrefOf ? "Pick a month" : "Each month"}
        </span>
        {ORDER.map((k) => {
          const amount = read?.parts.find((p) => p.key === k)?.amount;
          return (
            <span key={k} className="flex items-center gap-2">
              <Swatch color={PART[k].color} />
              <span>{PART[k].label}</span>
              {read && <span className="font-semibold"><Money n={amount ?? 0} currency={currency} /></span>}
            </span>
          );
        })}
        {anyShort && (
          <span className="flex items-center gap-2 max-sm:col-span-2">
            <span className="h-0.5 w-4 bg-foreground" />
            <span>{read && read.incomeAt !== undefined ? "Came in" : "What came in, where more went out"}</span>
            {read && read.incomeAt !== undefined && <span className="font-semibold"><Money n={read.income} currency={currency} /></span>}
          </span>
        )}
      </div>
    </div>
  );
}
