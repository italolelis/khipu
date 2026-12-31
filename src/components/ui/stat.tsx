"use client";
import type { ReactNode } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import { pct } from "@/lib/format";
import { Money } from "./money";
import { TONE_TEXT, type Tone } from "./tone";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The headline figure.

   One component, because there were two: a `StatTile` and an almost-identical
   `Figure` written for the overview a fortnight later. They had already
   diverged on padding and on how a note was styled. Anything with a label, a
   value and a caption is this.

   A RULE ABOVE IT, NOT A BOX AROUND IT (ADR-0048). Four filled tiles in a row were
   four buttons that did nothing; a line across the top of each still says where one
   ends and the next begins, and the figures line up on the page's own left edge.

   NO ICON. There was a glyph in a tinted circle, for the overview's four money
   tiles, and the label beside it already said which was which. The chip stays: a
   square of the chart's own colour is what ties a figure to the mark that draws it.
--------------------------------------------------------------------------- */

export type Delta = {
  amount: number;
  pct?: number;
  currency: string;
  /** e.g. "since 2025-07-25". */
  note?: string;
};

/**
 * The mark a withheld figure wears.
 *
 * An en dash, and NOT A ZERO OR A BLANK. "Nothing yet" and "none" are different
 * facts and a zero says the second about the first — the distinction `AGENTS.md`
 * insists on in those words, and the one this component previously left to
 * whichever caller was writing a tile that day.
 */
const WITHHELD = "–";

/**
 * Everything a tile always has, whether or not it has a figure.
 */
type Common = {
  label: string;
  tone?: Tone;
  /** Small colour chip beside the label, to tie a figure to a chart series. */
  accent?: string;
  /** Not drawn any more (ADR-0048). Still accepted until the last two callers move. */
  icon?: unknown;
  /** Beside the label, right-aligned: a status the figure is judged at. */
  badge?: ReactNode;
  children?: ReactNode;
};

/** What a withheld reason may be: prose or markup, never a bare flag or nothing. */
type Reason = Exclude<ReactNode, boolean | null | undefined>;

/**
 * A tile is EITHER a figure OR a withheld figure with its reason — and the type
 * is what enforces that rather than a convention.
 *
 * WHY A UNION AND NOT AN OPTIONAL FIELD. The app already withheld figures before
 * this existed: the portfolio's gain under partial coverage, the money-weighted
 * return when the flows cannot support one. Each call site rendered its own em
 * dash, and the money-weighted tile printed one under a caption describing what
 * the figure WOULD have meant — so the screen said nothing about why it was
 * absent, and nothing could have caught that. A reason parameter that is merely
 * optional is a reason that gets left out on the next tile, in a hurry, by
 * someone who knows why and does not write it down. Here, omitting it does not
 * compile.
 */
type StatProps<W extends Reason = Reason> = Common & (
  | {
    /** A `ReactNode` so an amount can arrive as `<Money>`, which privacy mode blurs. */
    value: ReactNode;
    withheld?: never;
    /** Caption under the value. Ignored when `delta` is given. */
    note?: ReactNode;
    delta?: Delta;
  }
  | {
    value?: never;
    /**
     * WHY the figure is absent, and ideally what would bring it back — "needs
     * money in and money out", not "unavailable". Required, and the whole point.
     *
     * A `ReactNode` so a reason that names an amount ("— €40 still went to
     * assets") can carry it as `<Money>`, which privacy mode blurs.
     */
    withheld: W extends "" ? never : W;
    note?: never;
    delta?: never;
  }
);

export function Stat<W extends Reason = Reason>({
  label, value, note, tone = "default", accent, badge, delta, children, withheld,
}: StatProps<W>) {
  /* PRESENCE, NOT TRUTHINESS, and the difference is the whole guarantee. Written
     as `withheld ? …` first, which made `withheld=""` — a string, so the type is
     satisfied — render an unmarked tile with no figure and no reason: exactly the
     silent blank the union exists to forbid, reachable while obeying it. An empty
     reason is still a bug, but now it is a LOUD one: the tile is marked, the mark
     is drawn, and the page-contract sweep fails it for saying nothing about why. */
  const absent = withheld !== undefined;

  return (
    /* `data-slot`, like `page-hero`, `page-stats` and `callout`. A test that wants
       "the figure on the Time-weighted return tile" should not have to guess at
       the DOM shape around a label, and a rewrite of this markup should not
       silently break the assertion. */
    <div
      data-slot="stat"
      /* NAMED IN THE DOM, so a sweep over every route can find a tile that has
         gone quiet and check that it says why. A test cannot tell a withheld
         figure from a rendered en dash by looking at the text. */
      data-withheld={absent ? "" : undefined}
      /* A LINE, NOT A BLOCK, IN A PHONE'S LIST. Label and note on the left, the
         figure on the right: about 64px a tile where the stacked one took 110. */
      className={cn("min-w-0 border-t border-border pt-3",
        "max-sm:group-data-[phone=list]/stats:grid max-sm:group-data-[phone=list]/stats:grid-cols-[minmax(0,1fr)_auto] "
          + "max-sm:group-data-[phone=list]/stats:gap-x-4 max-sm:group-data-[phone=list]/stats:py-3")}
    >
      {/* NAMED, NOT COUNTED. A sweep that has to find the label and the figure
          reads `children[0]` and `children[1]` without these — and this session
          has already had one assertion silently read a column of chevrons because
          a new cell shifted every position by one. Position is not an identity. */}
      {/* The badge sits BESIDE the label's slot, not in it: a reader of the
          label — a test, a screen reader's name for the tile — should get the
          tile's name, not its name with a status glued on. */}
      <div className="flex items-center gap-2">
        <div data-slot="stat-label" className="flex min-w-0 flex-1 items-center gap-2 text-base">
          {accent && <span className="size-3 shrink-0 rounded-sm" style={{ background: accent }} aria-hidden />}
          {/* THE LABEL STAYS. A reader has to be able to see what the app is trying
              to tell them and cannot yet — a tile that drops its own name is
              indistinguishable from one that was never there. */}
          {/* WRAPPED, NEVER TRUNCATED. Two tiles to a row on a phone cut "Instalments
              outstanding" to "INSTALMENTS OUTST…" — a label with its end missing is
              the half-there tile the comment above refuses. */}
          <span className="min-w-0 break-words">{label}</span>
        </div>
        {badge && <span data-slot="stat-badge" className="shrink-0">{badge}</span>}
      </div>

      <div
        data-slot="stat-value"
        className={cn(
          "mt-1 text-2xl font-semibold tnum",
          /* In a phone's list (see `StatRow`) the figure moves to the right of its
             label and note, across both lines, and steps down to 20px. */
          "max-sm:group-data-[phone=list]/stats:col-start-2 max-sm:group-data-[phone=list]/stats:row-span-2 "
            + "max-sm:group-data-[phone=list]/stats:row-start-1 max-sm:group-data-[phone=list]/stats:mt-0 "
            + "max-sm:group-data-[phone=list]/stats:self-start max-sm:group-data-[phone=list]/stats:text-right "
            + "max-sm:group-data-[phone=list]/stats:text-xl",
          /* MUTED WHEN WITHHELD, whatever tone the caller asked for. A withheld
             figure is not good news or bad news; colouring it green or red would be
             a claim about a number that does not exist. */
          absent ? TONE_TEXT.muted : TONE_TEXT[tone],
        )}
      >
        {absent ? WITHHELD : value}
      </div>

      {absent ? (
        /* The reason gets its own name too, so a test can assert a SENTENCE is
           present rather than inferring one from how long the tile's text is —
           a heuristic any `children` would satisfy without a reason existing. */
        <div data-slot="stat-reason" className="mt-1 text-sm text-pretty text-muted-foreground">
          {withheld}
        </div>
      ) : delta ? (
        <div className={cn(
          "mt-1 flex flex-wrap items-center gap-1 text-sm font-medium tnum",
          TONE_TEXT[delta.amount >= 0 ? "pos" : "neg"],
        )}>
          {delta.amount >= 0 ? <TrendingUp className="size-3.5" /> : <TrendingDown className="size-3.5" />}
          <Money n={delta.amount} currency={delta.currency} signed />
          {delta.pct !== undefined && (
            <span className="font-normal text-muted-foreground">({pct(delta.pct)})</span>
          )}
          {delta.note && <span className="font-normal text-muted-foreground">{delta.note}</span>}
        </div>
      ) : note ? (
        <div className="mt-1 text-sm text-pretty text-muted-foreground">{note}</div>
      ) : null}

      {children}
    </div>
  );
}

/* The grid that used to live here is now `StatRow` in ui/page.tsx, which counts
   its children instead of being told a column count. Every caller chose, and the
   choices did not match the content — two tiles in a three-column grid drew two
   wide slabs and a hole. Import `StatRow`, or better, hand the tiles to `Page`
   as its `stats` slot and let the contract place them. */
