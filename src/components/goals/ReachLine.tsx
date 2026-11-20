import { TONE_TEXT } from "@/components/ui/tone";
import { Fragment } from "react";
import { Money } from "@/components/ui/money";
import type { Reach } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   Whether this Goal fits its share of the one surplus, and by how much it does
   not.

   THE VERDICT IS THE SET'S, drawn on the card. `allocate` decided it against
   every other Goal; this only prints it. Amounts are formatted here, with the
   currency, because the reasons in `lib/goals/reach` carry no figures.

   A WITHHELD REACH SAYS WHY AND IS NEVER A "reachable". A Goal with no date has
   no Required funding to measure, and an unknown surplus is not a zero one.
--------------------------------------------------------------------------- */

const LABEL = {
  reachable: "Reachable",
  "at-risk": "At risk",
  unreachable: "Unreachable",
} as const;
const TONE = { reachable: "pos", "at-risk": "warn", unreachable: "neg" } as const;

export function ReachLine({ reach, currency }: { reach: Reach; currency: string }) {
  if ("withheld" in reach) {
    return (
      <p className="text-[11.5px] leading-relaxed text-muted-foreground" data-reach="withheld">
        Reachable: {reach.withheld}.
      </p>
    );
  }
  const fmt = (n: number) => <Money n={n} currency={currency} decimals />;
  return (
    <div className="flex flex-col gap-1 text-[11.5px] leading-relaxed" data-reach={reach.status}>
      <p className="text-muted-foreground">
        <strong className={`font-medium ${TONE_TEXT[TONE[reach.status]]}`}>
          {LABEL[reach.status]}
        </strong>
        {reach.status === "reachable"
          ? <> — {fmt(reach.available)} a month is available against the {fmt(reach.needed)} it needs.</>
          : <> — {fmt(reach.shortfall)} a month short: {fmt(reach.available)} available
              against {fmt(reach.needed)} needed.</>}
      </p>
      {reach.behindEmergency && (
        <p className="text-muted-foreground">
          The emergency fund comes first: with it built, this would fit.
        </p>
      )}
      {reach.consumesAll && (
        <p className="text-muted-foreground">
          Reachable only by taking all that is left, which leaves nothing for{" "}
          {reach.consumesAll.map((o, i) => (
            <Fragment key={`${o.name}-${i}`}>{i > 0 && ", "}{o.name} ({fmt(o.needed)} a month)</Fragment>
          ))}.
        </p>
      )}
    </div>
  );
}
