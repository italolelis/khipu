"use client";
import { Fragment } from "react";
import { CalendarClock } from "lucide-react";
import { money, monthLabel } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { usePrivacy } from "@/components/ui/privacy";
import { typicalMonth, type ExpectedMonth } from "@/lib/planning/outlook";
import type { ExcludedCharge } from "@/lib/planning/types";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   What is already spoken for, ahead of today.

   CASHFLOW LOOKS BACKWARDS AND THIS IS THE OTHER HALF. Every figure on that
   screen is a month that has happened; this is money already promised to
   contracts that have been signed. It cannot double-count: an expectation is
   only ever emitted for a date strictly after today, and everything before that
   already exists as a transaction. See lib/planning/types.ts.

   THE FIRST VERSION WAS A 400-PIXEL CARD CARRYING ONE NUMBER. Twelve unlabelled
   bars with no axis, month initials that read "J A S O N D J F M A M J" — two
   Js, two As, two Ms — and a full line of prose explaining that the first bar
   was empty. Prose explaining a bar that is not there is worse than not drawing
   the bar.

   So: the figure led, at the size of a figure, and the bars were a strip beside it
   — a shape, not a chart, which is all twelve near-identical months can honestly
   be — and every one carries its value on hover.

   THE FIGURE IS NOT HERE ANY MORE (#118). The Committed tab's hero carries the typical month and
   its ladder carries the twelve-month total, so the card printed both a second time: the tab
   opened on the same number twice, one card apart. What stays is what only a month-by-month
   strip can say: its shape, the heaviest month, and what the forecast could not convert. Where a month stands out it is
   labelled directly, because that is the only thing in the series worth reading
   off. About a third the height, and it now says what it costs without a
   paragraph.

   Nothing here knows what a subscription is; it renders whatever the planning
   sources returned.
--------------------------------------------------------------------------- */

export function CommittedAhead({
  months, excluded, currency, sources,
}: {
  months: ExpectedMonth[];
  /** Real charges that are in no month, because no rate could convert them. */
  excluded: ExcludedCharge[];
  currency: string;
  sources: string[];
}) {
  /* A BAR'S TOOLTIP CANNOT HOLD A MARKER, so with privacy on it names the month
     and drops the amount; the figures beside it are all `<Money>`. */
  const blurred = usePrivacy();
  /* `|| excluded.length`, and it is not defensive. An all-excluded forecast has
     no month with a total, so the card returned null and took the named
     exclusions down with it — the one case where saying something matters most
     was the one case that rendered nothing at all. */
  if (!months.some((m) => m.total > 0) && !excluded.length) return null;

  const peak = Math.max(...months.map((m) => m.total));
  const rest = months.slice(1);
  /* A median, computed and explained in `outlook.ts`, and used here only to decide whether a
     month stands out: it is the hero's figure now, not this card's. */
  const typical = typicalMonth(months);

  /* ONE LINE PER THING, NOT PER CHARGE. A monthly subscription with no rate is
     twelve excluded charges, and listing it twelve times read as twelve separate
     problems — "Swiss thing, Swiss thing, Swiss thing, and 8 more". That is the
     same failure `committedByCategory` fixes for the total, one figure over:
     twelve repayments are one commitment. Deduped on (sourceId, ref), which is
     the same key it uses. */
  const missing = [...new Map(excluded.map((e) => [`${e.sourceId}|${e.ref}`, e])).values()];
  // Worth naming only if it stands out; otherwise the strip is flat and saying
  // "the biggest month is average" is noise.
  const heaviest = rest.reduce((a, b) => (b.total > a.total ? b : a), rest[0] ?? months[0]!);
  const notable = heaviest.total > typical * 1.25;

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl bg-surface-2 px-4 py-3.5">
      <div className="flex items-center gap-2.5">
        <CalendarClock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div>
          <p className="text-[13px] font-medium">Month by month, ahead</p>
          <p className="mt-1 text-[11.5px] text-muted-foreground">
            The next {months.length} months, from {sources.join(" and ").toLowerCase()} you have
            recorded. None of it has happened yet.
          </p>

          {/* BESIDE THE TOTAL, not on another page. The same rule NetWorth
              follows for an account in a currency with no rate: a total that
              left something out must say so where the total is, or the reader
              has no way to know the figure is short. */}
          {missing.length > 0 && (
            <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--warn)]">
              {missing.length === 1 ? "One commitment is" : `${missing.length} commitments are`} not
              in this figure, because{" "}
              {[...new Set(missing.map((e) => e.reason))].join(", ")}:{" "}
              {missing.slice(0, 4).map((e, i) => (
                <Fragment key={`${e.sourceId}|${e.ref}`}>
                  {i > 0 && ", "}{e.label} (<Money n={e.amount} currency={e.currency} />)
                </Fragment>
              ))}
              {missing.length > 4 ? `, and ${missing.length - 4} more` : ""}.
            </p>
          )}
        </div>
      </div>

      <div className="ml-auto flex min-w-[13rem] flex-1 flex-col gap-1">
        <div className="flex h-8 items-end gap-[2px]">
          {months.map((m, i) => (
            <div
              key={m.month}
              className="group relative flex h-full flex-1 items-end"
              title={blurred ? monthLabel(`${m.month}-01`) : `${monthLabel(`${m.month}-01`)} — ${money(m.total, currency)}`}
            >
              <div
                className={cn("w-full rounded-[2px]", i === 0 && "opacity-45")}
                style={{
                  height: `${peak > 0 ? Math.max((m.total / peak) * 100, m.total > 0 ? 8 : 0) : 0}%`,
                  background: "color-mix(in oklab, var(--brand) 65%, transparent)",
                }}
              />
            </div>
          ))}
        </div>
        {/* One label, on the month worth naming. Twelve initials with two Js and
            two Ms in them told the reader nothing they could use. */}
        <p className="text-right text-[10.5px] text-muted-foreground">
          {notable
            ? <>Heaviest is {monthLabel(`${heaviest.month}-01`)} at <Money n={heaviest.total} currency={currency} /></>
            : `${monthLabel(`${months[0]!.month}-01`)} to ${monthLabel(`${months.at(-1)!.month}-01`)}`}
        </p>
      </div>
    </div>
  );
}
