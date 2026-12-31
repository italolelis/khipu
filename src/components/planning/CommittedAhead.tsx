"use client";
import { Fragment } from "react";
import { AheadColumns } from "@/components/charts/AheadColumns";
import { monthLabel } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { Section } from "@/components/ui/section";
import { OTHER_COLOR, TONE_TEXT } from "@/components/ui/tone";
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

   THE FIGURE IS NOT HERE (#118). The Committed tab's hero carries the typical month and
   its ladder the twelve-month total. What only this can say is the shape, the heaviest
   month and what the forecast could not convert, so the heading is the heaviest month
   when one stands out and the rest is the drawing.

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
  /* `|| excluded.length`, and it is not defensive. An all-excluded forecast has
     no month with a total, so the card returned null and took the named
     exclusions down with it — the one case where saying something matters most
     was the one case that rendered nothing at all. */
  if (!months.some((m) => m.total > 0) && !excluded.length) return null;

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
    <Section
      title={notable
        ? <>{monthLabel(`${heaviest.month}-01`)} is the heaviest month ahead, at <Money n={heaviest.total} currency={currency} /></>
        : "Month by month, ahead"}
      description={<>The next {months.length} months, from {sources.join(" and ").toLowerCase()} you have
        recorded. None of it has happened yet.</>}
    >
      <AheadColumns currency={currency} color={OTHER_COLOR} months={months.map((m) => ({ month: m.month, amount: m.total }))} />
      {/* BESIDE THE MONTHS, not on another page. The same rule NetWorth follows for an
          account in a currency with no rate: a total that left something out must say so
          where the total is, or the reader has no way to know the figure is short. */}
      {missing.length > 0 && (
        <p className={cn("text-base", TONE_TEXT.warn)}>
          {missing.length === 1 ? "One commitment is" : `${missing.length} commitments are`} not
          in these figures, because{" "}
          {[...new Set(missing.map((e) => e.reason))].join(", ")}:{" "}
          {missing.slice(0, 4).map((e, i) => (
            <Fragment key={`${e.sourceId}|${e.ref}`}>
              {i > 0 && ", "}{e.label} (<Money n={e.amount} currency={e.currency} />)
            </Fragment>
          ))}
          {missing.length > 4 ? `, and ${missing.length - 4} more` : ""}.
        </p>
      )}
    </Section>
  );
}
