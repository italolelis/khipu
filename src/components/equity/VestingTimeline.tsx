"use client";

import { Dt } from "@/components/ui/date-text";
import { SERIES_COLOR, TONE_VAR } from "@/components/ui/tone";
import { unitCount } from "@/lib/format";
import { timelineOf, vestingOf, type Grant } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   Four years, drawn, so the sentence under it does not have to be read.

   THIS SECTION RENDERED VESTING AS A TABLE OF COUNTS, and a reader asking "how
   far through am I" was handed a number and left to picture the years. The
   comparable everybody finds legible does one bar on a dated axis, and it is the
   highest-legibility mark on their page by a distance.

   THE AXIS IS TIME; THE FILL IS VESTING. They are different things and drawing
   them as one is the mistake worth avoiding: before a cliff a calendar-filled
   bar shows a year of progress on a grant the reader owns nothing of. The fill
   stops at the last tranche that LANDED, today gets its own mark, and the gap
   between them is the cliff — drawn rather than captioned.

   TWO MARKS AND NO MORE. A cliff flag and a today line. Every extra pin is a
   thing to decode, and the geometry is in `lib/equity` where it can be checked
   at a boundary rather than by eye.

   COLOUR COMES FROM `tone.ts`, AND THE FIRST VERSION DID NOT. It asked for
   a variable that did not exist, so the
   cliff marker rendered with no colour and was invisible on the one grant whose
   cliff is still ahead, which is the case this chart was drawn for. Found by
   looking at a screenshot and failing to find the mark.

   That is exactly the failure `tone.ts` opens by describing: a component that
   names a colour instead of asking for a meaning. It asks now.
--------------------------------------------------------------------------- */

export function VestingTimeline({ grant, asOf }: { grant: Grant; asOf: string }) {
  const t = timelineOf(grant, asOf);
  /* ONE CALL, NOT TWO. The reading and the geometry are two views of the same
     derivation, and computing the schedule twice under two names is how they
     come to disagree about which tranche is next. */
  const next = vestingOf(grant, asOf).next;

  /* NOTHING DRAWN RATHER THAN AN EMPTY TRACK. A bar at zero on an axis with no
     dates reads as "vested nothing"; the truth is that nobody has said. */
  if (!t) {
    return (
      <p className="text-base text-muted-foreground">
        No vesting schedule on file, so there is nothing to draw. Set the terms on the grant
        — a start, a cliff and a period — and the schedule is worked out from them.
      </p>
    );
  }

  const beforeCliff = t.cliffAt != null && t.todayAt < t.cliffAt;

  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="flex items-baseline justify-between text-sm">
        <span className="flex flex-col">
          <Dt iso={t.start} />
          <span className="text-sm text-muted-foreground">Vesting starts</span>
        </span>
        <span className="flex flex-col text-right">
          <Dt iso={t.end} />
          <span className="text-sm text-muted-foreground">Fully vested</span>
        </span>
      </figcaption>

      <div className="relative h-8">
        {/* THE TRACK, and what is not yet the reader's. */}
        <div className="absolute inset-x-0 top-3 h-2.5 rounded-full bg-surface-2" />

        {/* WHAT HAS LANDED. Zero-width before a cliff, which is correct and is
            the case the whole arrangement exists to show. */}
        <div
          className="absolute top-3 h-2.5 rounded-full"
          // What the reader owns, in the colour of things owned. Vesting is not a gain.
          data-series="portfolio"
          style={{ left: 0, width: `${t.vestedTo}%`, background: SERIES_COLOR.portfolio }}
        />

        {t.cliffAt != null && (
          /* THE CLIFF, marked whether it is ahead or behind. Behind, it explains
             the step in the bar; ahead, it is the date the reader came for. */
          <span
            className="absolute top-0 flex -translate-x-1/2 flex-col items-center"
            style={{ left: `${t.cliffAt}%` }}
            title="Cliff"
          >
            <span className="size-2 rounded-full" style={{ background: TONE_VAR.warn }} />
            <span className="h-6 w-px opacity-60" style={{ background: TONE_VAR.warn }} />
          </span>
        )}

        {/* TODAY. A line rather than a dot, because it is a boundary rather than
            an event, and the reader is reading everything else against it. */}
        <span
          className="absolute top-1 h-7 w-px -translate-x-1/2 bg-foreground"
          style={{ left: `${t.todayAt}%` }}
          title="Today"
        />
      </div>

      <div className="relative h-4 text-sm text-muted-foreground">
        {t.ticks.map((tick) => (
          <span
            key={tick.label}
            className="absolute tnum"
            /* Pulled back by its own share of its width, so the first year starts at the
               track's edge and the last ends at it. Centred, both hung outside the page. */
            style={{ left: `${tick.at}%`, transform: `translateX(-${tick.at}%)` }}
          >
            {tick.label}
          </span>
        ))}
      </div>

      {/* ONE LINE, AND IT SAYS THE THING THE PICTURE CANNOT: what happens next.
          A date on an axis is a position; "1,315 units on 1 February 2027" is the
          fact a reader writes down. */}
      <p className="text-sm text-muted-foreground">
        {t.complete
          ? "Fully vested."
          : beforeCliff
            ? <>Nothing vests until the cliff on <Dt iso={t.cliff!} />.</>
            : next
              ? <>Next: <Dt iso={next.vestsOn} /> · {unitCount(next.units)} units</>
              : <>Nothing further scheduled before <Dt iso={t.end} />.</>}
      </p>
    </figure>
  );
}
