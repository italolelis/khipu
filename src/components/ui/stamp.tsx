import { Dt } from "@/components/ui/date-text";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   WHAT THIS WAS BUILT FROM, said whether or not anything was missing.

   RENDERED ALWAYS, WHICH IS THE ENTIRE POINT. The app already warned when a curve
   was built from incomplete data and said nothing when it was not, so "no warning"
   and "not checked" looked the same — and a reader cannot tell those apart, which
   makes every clean chart slightly less trustworthy than it deserves to be. This
   states the clean case out loud, in one line, so silence means "not checked"
   nowhere in the app.

   IT REMOVES NOTHING. Where coverage is incomplete the existing amber callout still
   names the accounts whose positions cannot be rebuilt — that is a warning worth
   interrupting for. This is the constant case, and it is small print by design: a
   second banner saying the same thing louder would train a reader to skim both.

   NOT A `Callout`, and that is the reason. `Callout` is the primitive for something
   the reader may need to act on, and it has a variant and an icon and a collapsible
   title to prove it. Nothing here is actionable — it is provenance, in the register
   of a footnote, which is also why it is 11px and muted rather than tinted.
--------------------------------------------------------------------------- */

export function Stamp({
  covers, points, asOf, incomplete = 0, worst, className,
}: {
  /** The unit, plural. "days", "years", "months". */
  covers: string;
  /** How many of them. */
  points: number;
  /** The newest date or period covered. An ISO date renders through `Dt`. */
  asOf?: string;
  /** How many of them were missing a price. Zero is a statement, not a silence. */
  incomplete?: number;
  /** The worst one, when there was one. */
  worst?: { date: string; unpriced: number; held: number };
  className?: string;
}) {
  /* FLAT PROPS, SO A `Coverage` SPREADS STRAIGHT IN — `<Stamp covers="days"
     {...coverageOfPoints(pts)} />`. The first version took a nested `gaps` object,
     which meant every call site computed the coverage twice to fill two props.
     Flat also keeps `ui/` ignorant of `lib/coverage`: this component knows about
     counts and dates, not about what the app means by a priced holding. */
  /* AN ISO DATE GOES THROUGH `Dt` AND A YEAR DOES NOT. The date sweep in
     `smoke.spec.ts` fails any `YYYY-MM-DD` that reaches the screen outside a
     `<time>`, and it is right to: the reader's chosen format applies everywhere the
     app writes a date. "2026" is not a date in that sense and has no format to
     obey, so it is printed as itself. */
  const stamp = asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf);

  return (
    <p
      data-slot="stamp"
      className={cn("text-[11px] leading-relaxed text-muted-foreground", className)}
    >
      Built from <span className="tnum">{points.toLocaleString()}</span> {covers}
      {asOf && <> to {stamp ? <Dt iso={asOf} /> : <span className="tnum">{asOf}</span>}</>}
      {" · "}
      {incomplete === 0
        ? "every holding priced on every one of them"
        : <>
            <span className="tnum">{incomplete.toLocaleString()}</span>{" "}
            {incomplete === 1 ? `${singular(covers)} had` : `${covers} had`} a holding
            without a price
            {worst && <>
              , worst <span className="tnum">{worst.unpriced}</span> of{" "}
              <span className="tnum">{worst.held}</span>
            </>}
          </>}
    </p>
  );
}

/** "days" → "day". Enough for the three units this takes. */
const singular = (unit: string) => (unit.endsWith("s") ? unit.slice(0, -1) : unit);
