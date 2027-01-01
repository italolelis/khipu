"use client";
import { useState } from "react";
import { money, monthLabel } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { niceDomain } from "@/lib/chart-scale";
import { cn } from "@/lib/utils";
import { Dt } from "@/components/ui/date-text";
import { OTHER_COLOR, TONE_TEXT, TONE_VAR } from "@/components/ui/tone";
import { ahead } from "./AheadColumns";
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

     DIAMONDS are deadlines — the last day notice can be given. They sit in a row of
     their own above the plot, on the month they fall in, because a deadline has no
     magnitude and a place on the axis would invite reading one off it.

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

export function CommitmentTimeline({
  months, pins, currency,
}: {
  months: TimelineMonth[];
  pins: TimelinePin[];
  currency: string;
}) {
  const privateText = useChartPrivacy();
  const [at, setAt] = useState<number | null>(null);
  if (!months.length) return null;

  const top = niceDomain(0, Math.max(...months.map((m) => m.total), 1)).hi;
  const pinsOf = (month: string) => pins.filter((p) => p.date.slice(0, 7) === month);
  const active = at === null ? null : months[at]!;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 pt-6 pb-8" onPointerLeave={() => setAt(null)}>
        {/* Two labels, zero and the top: a committed series is nearly flat,
            and a full set of gridlines would be the loudest thing on it. */}
        <div aria-hidden className="-my-2.5 flex flex-col-reverse justify-between text-sm text-muted-foreground"
          style={{ height: HEIGHT + 20 }}>
          <span className="tnum">{privateText(money(0, currency))}</span>
          <span className="tnum">{privateText(money(top, currency))}</span>
        </div>
        <ol className="relative flex border-y border-border" style={{ height: HEIGHT }}>
          {months.map((m, i) => {
            const due = pinsOf(m.month);
            const name = monthLabel(`${m.month}-01`);
            return (
              <li key={m.month} data-month={m.month} className="relative min-w-0 flex-1">
                <button type="button" onPointerEnter={() => setAt(i)} onFocus={() => setAt(i)} onClick={() => setAt(i)}
                  className={cn("flex h-full w-full items-end px-0.5", at !== null && at !== i && "opacity-40")}>
                  <span className="sr-only">
                    {name}: {money(m.total, currency)} due{due.length > 0 && `, and ${due.length} to decide by ${due.map((p) => p.date).join(", ")}`}
                  </span>
                  {/* A PROJECTION IS AN OUTLINE WITH A TINT, never the solid fill of a month
                      that happened: this is the one chart in the app that looks forward. */}
                  <span aria-hidden className="mx-auto block w-full max-w-7 rounded-t-[4px] border-2 border-b-0"
                    style={{ ...ahead(OTHER_COLOR), height: `${(m.total / top) * 100}%`, visibility: m.total > 0 ? undefined : "hidden" }} />
                </button>
                {due.length > 0 && (
                  <span aria-hidden data-slot="deadline" className="absolute -top-5 left-1/2 size-2.5 -translate-x-1/2 rotate-45 rounded-[2px]"
                    style={{ background: due.some((p) => p.urgent) ? TONE_VAR.neg : TONE_VAR.default }} />
                )}
                {/* Just the month's initial at this density: twelve three-letter
                    labels collide below about 600px and rotating them is worse. */}
                <span aria-hidden className={cn("absolute inset-x-0 top-full mt-2 text-center text-sm",
                  at === i ? "font-semibold" : "text-muted-foreground")}>{name.slice(0, 1)}</span>
              </li>
            );
          })}
        </ol>
      </div>

      {/* The detail sits BELOW at a fixed height rather than floating over the
          bars. A tooltip that covers the neighbouring bars removes the
          comparison the chart exists for, and one that reflows the page as it
          appears makes everything under it jump. */}
      <div className="min-h-12 text-base">
        {active ? (
          <>
            <p>
              <span className="font-semibold">{monthLabel(`${active.month}-01`)}</span>:{" "}
              <Money n={active.total} currency={currency} /> due in {active.charges.length} charge{active.charges.length === 1 ? "" : "s"}
            </p>
            <p className="truncate text-muted-foreground">
              {active.charges.length
                ? active.charges.map((c) => `${c.date.slice(8)} ${c.name}`).join(", ")
                : "Nothing expected."}
            </p>
            {pinsOf(active.month).map((p) => (
              <p key={`${p.date}-${p.name}`} className={p.urgent ? TONE_TEXT.neg : undefined}>
                Decide on {p.name} by <Dt iso={p.date} />
                {p.cost === null ? "." : <>, or pay <Money n={p.cost} currency={p.currency} /> more.</>}
              </p>
            ))}
          </>
        ) : (
          <p className="text-muted-foreground">Pick a month for what is due in it.</p>
        )}
      </div>
    </div>
  );
}
