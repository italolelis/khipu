"use client";
import { Money } from "@/components/ui/money";
import { SERIES_COLOR } from "@/components/ui/tone";
import { bucketColor } from "@/lib/buckets";
import { money } from "@/lib/format";
import { paceModel } from "./pace-model";
import { useChartPrivacy } from "./privacy";

/* ---------------------------------------------------------------------------
   A month still running, drawn against a typical one.

   DIRECT LABELS, NO LEGEND: each line's name and figure sit at its end, so the reader
   never matches a colour to a key. What has happened is solid and what is only a
   projection is dashed, which is the difference between a record and a guess.
--------------------------------------------------------------------------- */

export function Pace({ byDay, typical, days, projected, month, currency }: {
  byDay: number[]; typical: number; days: number; projected?: number;
  /** The month's short name, for the axis: "Dec". */
  month: string; currency: string;
}) {
  const privateText = useChartPrivacy();
  const m = paceModel({ byDay, typical, days, projected });
  if (!m) return null;
  const day = byDay.length;
  const ended = day >= days;
  const line = "absolute inset-x-0 -translate-y-1/2 text-sm text-muted-foreground";

  return (
    <div data-slot="pace" className="grid grid-cols-[auto_minmax(0,1fr)_104px] gap-x-3 sm:grid-cols-[auto_minmax(0,1fr)_124px]">
      <div aria-hidden className="-my-2.5 flex h-[180px] flex-col-reverse justify-between text-sm text-muted-foreground sm:h-[220px]">
        {m.ticks.map((t) => <span key={t} className="tnum">{privateText(money(t, currency))}</span>)}
      </div>
      <div aria-hidden className="relative h-[160px] sm:h-[200px]">
        <div className="absolute inset-0 flex flex-col justify-between">
          {m.ticks.map((t) => <span key={t} className="h-px bg-border" />)}
        </div>
        <svg viewBox="0 0 1000 200" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible"
          fill="none" strokeLinejoin="round" strokeLinecap="round">
          <path d={m.typical} vectorEffect="non-scaling-stroke" strokeWidth={2} style={{ stroke: SERIES_COLOR.reference }} />
          {m.projection && (
            <path d={m.projection} vectorEffect="non-scaling-stroke" strokeWidth={2} strokeDasharray="6 6" style={{ stroke: bucketColor("variable") }} />
          )}
          <path d={m.actual} vectorEffect="non-scaling-stroke" strokeWidth={3} style={{ stroke: bucketColor("variable") }} />
        </svg>
        <div className="absolute inset-x-0 top-full mt-2 flex justify-between text-sm whitespace-nowrap text-muted-foreground">
          <span>1 {month}</span><span>{days} {month}</span>
        </div>
        {/* Named only where it stands clear of the two ends. */}
        {m.today > 30 && m.today < 70 && (
          <span className="absolute top-full mt-2 -translate-x-1/2 text-sm font-semibold whitespace-nowrap" style={{ left: `${m.today}%` }}>
            Day {day}
          </span>
        )}
      </div>
      <dl className="relative h-[160px] sm:h-[200px]">
        <div className={line} style={{ top: `${m.labels.course}%` }}>
          <dt>{projected === undefined || ended ? "So far" : "On course for"}</dt>
          <dd className="text-base font-semibold text-foreground"><Money n={projected ?? byDay.at(-1)!} currency={currency} /></dd>
        </div>
        <div className={line} style={{ top: `${m.labels.typical}%` }}>
          <dt>Typical month</dt>
          <dd className="text-base font-semibold text-foreground"><Money n={typical} currency={currency} /></dd>
        </div>
      </dl>
      <span aria-hidden className="col-span-3 h-7" />
    </div>
  );
}
