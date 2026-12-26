"use client";
import type { ComponentType, ReactNode } from "react";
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

   AN ICON IS OPT-IN, AND IT TAKES THE TILE'S ACCENT. Where tiles name things a
   reader should tell apart at a glance — the overview's money in, spent,
   invested and left over — a glyph in a circle tinted with the tile's chart
   colour is quicker to find than a label, and it ties the tile to its series in
   the chart below the way the accent chip does. With an icon the chip is not
   drawn: one colour cue per tile, not two.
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
  /**
   * A glyph in a circle tinted with `accent`, to the left of the tile's text.
   * Replaces the chip. Decorative: the label still names the tile.
   */
  icon?: ComponentType<{ className?: string }>;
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
  label, value, note, tone = "default", accent, icon: Icon, badge, delta, children, withheld,
}: StatProps<W>) {
  /* PRESENCE, NOT TRUTHINESS, and the difference is the whole guarantee. Written
     as `withheld ? …` first, which made `withheld=""` — a string, so the type is
     satisfied — render an unmarked tile with no figure and no reason: exactly the
     silent blank the union exists to forbid, reachable while obeying it. An empty
     reason is still a bug, but now it is a LOUD one: the tile is marked, the mark
     is drawn, and the page-contract sweep fails it for saying nothing about why. */
  const absent = withheld !== undefined;

  /* THE TILE'S TEXT, wrapped in a column only when an icon sits beside it, so a
     tile without one keeps exactly the shape every existing sweep reads. */
  const content = (
    <>
      {/* NAMED, NOT COUNTED. A sweep that has to find the label and the figure
          reads `children[0]` and `children[1]` without these — and this session
          has already had one assertion silently read a column of chevrons because
          a new cell shifted every position by one. Position is not an identity. */}
      {/* The badge sits BESIDE the label's slot, not in it: a reader of the
          label — a test, a screen reader's name for the tile — should get the
          tile's name, not its name with a status glued on. */}
      <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
      <div
        data-slot="stat-label"
        className="flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground"
      >
        {accent && !Icon && <span className="size-2 shrink-0 rounded-[2px]" style={{ background: accent }} aria-hidden />}
        {Icon && <span className="shrink-0 sm:hidden" style={{ color: accent }} aria-hidden><Icon className="size-3.5" /></span>}
        {/* THE LABEL STAYS. A reader has to be able to see what the app is trying
            to tell them and cannot yet — a tile that drops its own name is
            indistinguishable from one that was never there. */}
        {/* WRAPPED, NEVER TRUNCATED. Two tiles to a row on a phone cut "Instalments
            outstanding" to "INSTALMENTS OUTST…" — a label with its end missing is
            the half-there tile the comment above refuses. */}
        {/* NO LINE-HEIGHT OF ITS OWN: `leading-snug` here made every tile a
            pixel shorter, and on /equity that pulled a sixteen-word sentence
            across the fold line — the word budget measured the change. */}
        <span className="min-w-0 break-words">{label}</span>
      </div>
      </div>
      {badge && <span data-slot="stat-badge" className="shrink-0">{badge}</span>}
      </div>

      <div
        data-slot="stat-value"
        className={cn(
        "mt-1.5 text-[22px] leading-tight font-semibold tracking-tight tnum",
        /* In a phone's list (see `StatRow`) the figure moves to the right of its
           label and note, across both lines, and steps down to 18px. */
        !Icon && "max-sm:group-data-[phone=list]/stats:col-start-2 max-sm:group-data-[phone=list]/stats:row-span-2 "
          + "max-sm:group-data-[phone=list]/stats:row-start-1 max-sm:group-data-[phone=list]/stats:mt-0 "
          + "max-sm:group-data-[phone=list]/stats:self-center max-sm:group-data-[phone=list]/stats:text-right "
          + "max-sm:group-data-[phone=list]/stats:text-[18px]",
        /* MUTED WHEN WITHHELD, whatever tone the caller asked for. A withheld
           figure is not good news or bad news; colouring it green or red would be
           a claim about a number that does not exist. */
        absent ? TONE_TEXT.muted : TONE_TEXT[tone],
      )}>
        {absent ? WITHHELD : value}
      </div>

      {absent ? (
        /* The reason gets its own name too, so a test can assert a SENTENCE is
           present rather than inferring one from how long the tile's text is —
           a heuristic any `children` would satisfy without a reason existing. */
        <div data-slot="stat-reason" className="mt-1 text-[11px] leading-snug text-muted-foreground">
          {withheld}
        </div>
      ) : delta ? (
        <div className={cn(
          "mt-1 flex flex-wrap items-center gap-1 text-[11.5px] font-medium tnum",
          TONE_TEXT[delta.amount >= 0 ? "pos" : "neg"],
        )}>
          {delta.amount >= 0 ? <TrendingUp className="size-3" /> : <TrendingDown className="size-3" />}
          <Money n={delta.amount} currency={delta.currency} signed />
          {delta.pct !== undefined && (
            <span className="text-muted-foreground">({pct(delta.pct)})</span>
          )}
          {delta.note && <span className="text-muted-foreground">{delta.note}</span>}
        </div>
      ) : note ? (
        <div className="mt-1 text-[11px] leading-snug text-muted-foreground">{note}</div>
      ) : null}

      {children}
    </>
  );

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
      /* WITH AN ICON, A SMALL ONE SITS IN THE LABEL ROW ON A PHONE and a full badge
         beside the text from `sm` up: two tiles to a row on a phone leave about
         ninety pixels beside a badge, which is less than a five-figure amount needs, and a
         badge stacked above the text made every row of tiles 40px taller. */
      className={cn("rounded-xl bg-surface-2 px-4 py-3.5", Icon && "sm:flex sm:items-start sm:gap-3",
        /* A LINE, NOT A SLAB, IN A PHONE'S LIST. Label and note on the left, the
           figure on the right: about 56px a tile where the stacked tile took 110.
           Not with an icon, whose text already sits in a column of its own. */
        !Icon && "max-sm:group-data-[phone=list]/stats:grid max-sm:group-data-[phone=list]/stats:grid-cols-[minmax(0,1fr)_auto] "
          + "max-sm:group-data-[phone=list]/stats:gap-x-3 max-sm:group-data-[phone=list]/stats:py-2.5")}
    >
      {Icon && (
        <span
          data-slot="stat-icon"
          aria-hidden
          className="mt-0.5 hidden size-9 shrink-0 items-center justify-center rounded-full sm:flex"
          style={{
            background: `color-mix(in oklab, ${accent ?? "var(--muted-foreground)"} 16%, transparent)`,
            color: accent ?? "var(--muted-foreground)",
          }}
        >
          <Icon className="size-4" />
        </span>
      )}
      {Icon ? <div className="min-w-0 flex-1">{content}</div> : content}
    </div>
  );
}

/* The grid that used to live here is now `StatRow` in ui/page.tsx, which counts
   its children instead of being told a column count. Every caller chose, and the
   choices did not match the content — two tiles in a three-column grid drew two
   wide slabs and a hole. Import `StatRow`, or better, hand the tiles to `Page`
   as its `stats` slot and let the contract place them. */
