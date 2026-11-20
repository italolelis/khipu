"use client";

import { CurveBars } from "@/components/equity/CurveBars";
import { Dt } from "@/components/ui/date-text";
import { unitCount } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { valueOverTime, type Assumption, type Grant } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   The grant turned into money, one bar per vesting date.

   THE BARS RISE BECAUSE UNITS VEST. Nothing else moves: the price is held at
   whatever is on file, so the shape IS the vesting schedule and the height at the
   right-hand end is what the whole grant comes to under that one assumption.

   WHICH IS WHERE IT PARTS COMPANY WITH THE CHART IT IS MODELLED ON. That one's
   bars climb for six years past full vesting, which no schedule can explain —
   only a rising price, applied silently, with the multiple nowhere on the screen.
   Its two grants imply the same future share price, several times the one
   on file. A reader cannot tell which part of that bar is their contract and
   which is somebody's growth model.

   THE BARS ARE `CurveBars`, shared with the all-grants chart on /equity. What
   belongs to one grant is the caption and the reasons for having nothing to draw;
   the drawing itself is the same drawing, and keeping it one component is what
   stops the two pictures of the same money from drifting apart.
--------------------------------------------------------------------------- */

export function ScenarioCurve({ grant, assumption, asOf, baseCurrency }: {
  grant: Grant;
  assumption: Assumption | null;
  asOf: string;
  /** Only for the label — the bars are in the grant's own currency. */
  baseCurrency?: string;
}) {
  const points = valueOverTime(grant, assumption, asOf);

  if (!points.length) {
    /* THE REASON HAS TO BE THE RIGHT ONE. `valueOverTime` returns nothing for
       three different reasons and the first version blamed the schedule for all
       of them — including a currency clash, where the tile directly above was
       already giving the correct explanation. Two contradicting reasons in one
       card is worse than one missing chart. */
    const why = !assumption
      ? "Needs a share price. Nothing prices a private company — put your own figure on the employer and this draws."
      : assumption.currency !== grant.currency
        ? `The price is in ${assumption.currency} and this grant is in ${grant.currency}, so there is nothing to draw.`
        : "No vesting schedule on file, so there is nothing to draw over time.";
    return <p className="text-[12.5px] text-muted-foreground">{why}</p>;
  }

  const last = points.at(-1)!;

  return (
    <CurveBars points={points} currency={grant.currency}>
      {/* THE END OF THE CHART, SAID IN WORDS, because a bar's height is a
          comparison and this is the figure the reader came for. It is the same
          arithmetic as every other euro on this page — all units at the price on
          file — and it says so rather than implying a company that grew. */}
      By <Dt iso={last.on} />, {unitCount(last.units)} units would come to{" "}
      <strong><Money n={last.value} currency={grant.currency} /></strong> at the same{" "}
      <Money n={assumption!.sharePrice} currency={assumption!.currency} decimals /> a share.
      {" "}{assumption!.provisional
        ? "That is your what-if price, not one on file, and nothing is saved."
        : "Nothing here assumes the company grows."}
      {baseCurrency && baseCurrency !== grant.currency
        ? ` Shown in ${grant.currency}, not converted.`
        : ""}
    </CurveBars>
  );
}
