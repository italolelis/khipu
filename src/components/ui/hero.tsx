import type { ReactNode } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import { pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { TONE_TEXT } from "@/components/ui/tone";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The one figure a screen exists to answer, and its change.

   Every view opened with six equal stat tiles, which is the same as opening
   with none: six things at one weight have no hierarchy, and the figure that
   matters has to fight five siblings. Linear's word for it is the right one —
   "don't compete for attention you haven't earned".

   Three rules, all from the research in docs/concepts/design.md, and all enforced by the
   shape of the props rather than by discipline:

   THE CHANGE SITS ON THE SAME LINE. Finanzfluss puts the gain "rechts daneben"
   — to the right of the total — and Range and Vyzer both do the same. A delta
   in a tile underneath is a second figure competing with the first, not an
   annotation of it.

   THE DELTA CARRIES ITS OWN LABEL, and it is not optional. `delta.of` says
   what moved and over what period. A percentage with no denominator and no
   window is the single most common way a finance UI lies without anyone
   deciding to: the net-worth heading gets the portfolio's percentage and
   nobody notices for a year.

   NEUTRAL INK ON THE NUMBER. Apple's practice throughout: colour is for
   direction and status, never magnitude. The Apple Card balance is plain; the
   delta chips in Stocks are coloured. Proportional figures, not tabular — a
   lone number has no neighbour to align to and tabular spacing reads as a
   typewriter at 46px.
--------------------------------------------------------------------------- */

export type HeroDelta = {
  amount: number;
  pct?: number;
  currency: string;
  /**
   * What moved, and over what window — "portfolio, past year".
   *
   * Required. A delta whose subject is assumed to be the hero's subject is
   * how a portfolio's return ends up printed under a net-worth heading.
   */
  of: string;
  /** Inverts the colouring, for figures where down is good. */
  goodWhenDown?: boolean;
};

/** The mark a withheld figure wears. Not a zero and not a blank; see `Stat`. */
const WITHHELD = "–";

type HeroCommon = {
  label: string;
  /**
   * The `note` is a pure provenance line: a day, a source's name, an as-of stamp. Only
   * then is it set in the mono (ADR-0039: mono for dates and provenance, never prose,
   * never an amount). Absent, which is nearly every note, it is a sentence in the sans.
   */
  provenance?: boolean;
  /** Anything that belongs beside the figure — a scope control, a period picker. */
  children?: ReactNode;
};

/**
 * A hero is a figure, a figure whose MOVEMENT is withheld, or a withheld figure.
 *
 * THE SAME UNION `Stat` CARRIES, for the same reason and with one addition. The
 * page's own headline had three ways to go quiet and all three were spelled with a
 * dash by whoever wrote the call site: an empty inventory, a count of nothing, and
 * a total in a currency that could not be converted. And separately the PORTFOLIO's
 * gain is withheld while coverage is partial — the value is fine, the delta is not
 * — which is why `deltaWithheld` exists rather than the movement simply vanishing
 * and a callout elsewhere carrying the explanation.
 */
type HeroProps<W extends string = string> = HeroCommon & (
  | {
    /** A `ReactNode` so an amount can arrive as `<Money>`, which privacy mode blurs. */
    value: ReactNode;
    withheld?: never;
    /** One quiet line under the number. Say what it is made of. */
    note?: ReactNode;
    delta?: HeroDelta;
    deltaWithheld?: never;
  }
  | {
    value: ReactNode;
    withheld?: never;
    note?: ReactNode;
    delta?: never;
    /** Why there is no movement to show beside a figure that is fine. */
    deltaWithheld: string;
  }
  | {
    value?: never;
    /**
     * WHY the headline figure is absent, and what would bring it back.
     *
     * The empty string is refused, like `Stat`'s: it satisfies "a string" and says
     * nothing, which is the silence it exists to replace. Missed here on the first
     * pass — the guard was written for `Stat` and not carried across, and the type
     * gate is what noticed.
     */
    withheld: W extends "" ? never : W;
    note?: never;
    delta?: never;
    deltaWithheld?: never;
  }
);

export function Hero<W extends string = string>({
  label, value, delta, note, children, withheld, deltaWithheld, provenance,
}: HeroProps<W>) {
  const up = (delta?.amount ?? 0) >= 0;
  const good = delta?.goodWhenDown ? !up : up;
  const Arrow = up ? TrendingUp : TrendingDown;
  /* PRESENCE, NOT TRUTHINESS — `withheld=""` is a string the type now refuses and
     a truthiness test would render as a silent blank anyway. Same as `Stat`. */
  const absent = withheld !== undefined;

  return (
    <section className="flex flex-col gap-1.5 pt-1" data-withheld={absent ? "" : undefined}>
      {/* Label above the number, so the number terminates the reading.

          AND IT IS THE PAGE'S `h1`. It was a `<p>`, and the actual heading was
          an `<h1>` inside the app bar — which only two pages ever passed a title
          to, so most screens had NO h1 at all and the two that did put it in the
          chrome rather than the content. Moving the title out of the app bar is
          what surfaced it: three tests failed looking for a heading that had
          never really been on the page it named. The hero label is what the page
          is about, which is the definition of its heading. */}
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-[13px] font-medium text-muted-foreground">
          {label}
        </h1>
        {children}
      </div>

      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        {/* THE ONE FIGURE ON THE PAGE ALLOWED TO WIN, and now the only thing set in
            the display face. 46px was already the rule — docs/concepts/design.md measured every
            page's biggest figure at 16 to 46px and landing anywhere from y=81 to
            y=314 before the page contract fixed both — and the serif is what stops
            it being merely the largest instance of the body text.

            PROPORTIONAL DIGITS, NOT `tnum`. Register gave this figure `tnum` ("one rule:
            every figure is tabular") and Schibsted Grotesk's tabular set gives the comma
            and the point a digit's advance, so at 46px every thousands separator printed
            as a hole: "€3 , 608". Found by looking at the screens, on every page. A lone
            figure has no column to align to, which is what the rule was for. The Stat
            tile keeps `tnum` (22px, and beside tiles that are read as a row). */}
        <span
          data-slot="hero-value"
          className={cn(
            "font-display text-[46px] leading-none font-semibold tracking-tight",
            absent && "text-muted-foreground",
          )}
        >
          {absent ? WITHHELD : value}
        </span>

        {/* THE MOVEMENT'S OWN ABSENCE, said where the movement goes. The portfolio
            withholds its gain while any position is unpriced — comparing a
            partly-priced total against a full cost base is simply wrong — and the
            reasoning lived in a callout above, which a reader can collapse. */}
        {deltaWithheld && (
          <span className="flex items-baseline gap-1.5 text-[14px] text-muted-foreground">
            <span className="tnum">{WITHHELD}</span>
            <span data-slot="hero-delta-reason">{deltaWithheld}</span>
          </span>
        )}

        {delta && (
          /* THROUGH `tone.ts`, not a token read straight out of the stylesheet. This
             said `text-[var(--pos)]` on one branch and `text-destructive` on the
             other — two different ways of naming a colour in one ternary, and the
             second is not even the loss colour the rest of the app uses. */
          <span className={cn(
            "flex items-baseline gap-1.5 text-[14px]",
            good ? TONE_TEXT.pos : TONE_TEXT.neg,
          )}>
            <Arrow className="size-3.5 self-center" aria-hidden />
            <span className="tnum font-medium">
              {up ? "+" : ""}<Money n={delta.amount} currency={delta.currency} />
            </span>
            {delta.pct !== undefined && <span className="tnum">({pct(delta.pct)})</span>}
            <span className="text-muted-foreground">{delta.of}</span>
          </span>
        )}
      </div>

      {/* THE NOTE IS SANS, AND MONO IS THE EXCEPTION THE CALLER NAMES (`provenance`).
          It was mono for every note, on the argument that it was a row of machine-reported
          facts. Looking at the screens showed whole sentences ("20% of income, not spent
          or invested") and amounts set as log output, which ADR-0039 rules out: mono says
          "this was measured, not written", and most notes ARE written. A note that is only
          a day or a source's name is the voice the mono is for. */}
      {absent
        ? <p data-slot="hero-reason" className="text-[12.5px] text-muted-foreground">{withheld}</p>
        : note ? (
          <p data-slot="hero-meta"
            className={cn(
              "text-muted-foreground",
              provenance ? "font-mono text-[11.5px] tracking-tight" : "text-[12.5px]",
            )}>
            {note}
          </p>
        ) : null}
    </section>
  );
}
