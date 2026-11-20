"use client";

import { CurveBars } from "@/components/equity/CurveBars";
import { Dt } from "@/components/ui/date-text";
import { Callout } from "@/components/ui/section";
import { EmployerCards } from "@/components/equity/EmployerCards";
import { unitCount } from "@/lib/format";
import { Money } from "@/components/ui/money";
import type { EquityPresentation } from "@/lib/equity-present";

/* ---------------------------------------------------------------------------
   Every grant from every employer, on one axis.

   THE VIEW THE COMPARABLE OPENS WITH, and the reason it is worth having: a
   reader with grants from two employers, or two grants from one, has no way to
   answer "what does all of this come to" by reading two records. The per-grant
   record stays the place where a figure can be checked; this is the place where
   they add up.

   ONE TILE, NOT TWO, AND THE HERO IS THE OTHER ONE. The comparable puts
   "currently vested" and "by end of vesting" side by side, and the first draft
   copied that — which printed the Scenario total a second time, on a page whose
   whole layout exists so there is exactly one figure at the top. The hero above
   already says what has vested; what this card adds is the figure the hero cannot
   carry, because it rests on a second assumption.

   AND THAT ASSUMPTION IS IN THE LABEL. What has vested is arithmetic over dates
   that have passed; what it comes to by the end of vesting assumes the reader
   stays employed for years. The comparable prints its version as "Estimated value
   by end of vesting" with no condition attached and a share price 4.255× the one
   on file folded in silently.

   THE CURVE RISES BECAUSE UNITS VEST. Nothing else moves. Its chart climbs for
   years past full vesting, which no schedule can explain — only a rising price,
   applied where nobody can see it. Here the last bar IS the end of the last
   schedule, and the caption says which price every bar was drawn at.
--------------------------------------------------------------------------- */

export function AllGrantsCurve({ data }: { data: EquityPresentation }) {
  const { curve, curveExcluded, curveIfYouStay, baseCurrency } = data;
  const last = curve.at(-1);

  /* THE LAST BAR AGAINST THE TILE ABOVE IT. They are the same figure by
     construction — except where a hand-typed schedule does not add up to the
     award, and then the chart is short by units that have no tranche to arrive
     in. Two numbers on one card that quietly disagree is worse than either being
     absent, so the gap is named. */
  const shortfall = last && curveIfYouStay !== null
    ? Math.round((curveIfYouStay - last.value) * 100) / 100
    : 0;

  if (!last) return null;

  return (
    /* NO `Section`, AND THAT IS THE POINT OF MOVING IT. This draws the figure the
       hero already states, inside the hero's own card — a title and a blurb here
       would restate what the two lines above it just said, which is exactly what
       it looked like as a card further down the page. */
    <div className="flex flex-col gap-3 border-t border-border pt-4">
      {/* THE SPLIT ABOVE THE DRAWING, because the chart is every company at once
          and the cards are what say whose. */}
      <EmployerCards data={data} />

      {curveExcluded.length > 0 && (
        /* NAMED, NOT COUNTED, and above the chart rather than under it. A reader
           comparing this to the table has to be able to find the difference, and a
           caveat below the drawing is one they have already read past. */
        <Callout variant="warn">
          {curveExcluded.length === 1
            ? `${curveExcluded[0]!.employer} is not in this chart: ${curveExcluded[0]!.why}.`
            : `${curveExcluded.length} grants are not in this chart — ${curveExcluded
                .map((e) => `${e.employer} (${e.why})`).join("; ")}.`}
        </Callout>
      )}

      <CurveBars points={curve} currency={baseCurrency}>
        By <Dt iso={last.on} />, {unitCount(last.units)} units across every grant
        would come to <strong><Money n={last.value} currency={baseCurrency} /></strong> at the prices
        on file today. The bars rise because units vest; nothing here assumes any
        company grows. Solid is what has already happened.
        {Math.abs(shortfall) > 0.01 && (
          <>
            {" "}That is <Money n={Math.abs(shortfall)} currency={baseCurrency} />{" "}
            {shortfall > 0 ? "short of" : "beyond"} the tile above, because the
            schedules on file account for {shortfall > 0 ? "fewer" : "more"} units
            than were granted — the grant record says which.
          </>
        )}
      </CurveBars>
    </div>
  );
}
