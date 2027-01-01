import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The logo: the cord mark, then the name. khipu-private#312.

   A khipu is a top cord with pendant cords hanging from it, and the record is
   IN the knots — so the mark is exactly that: one cord, three pendants of
   different lengths, a knot tied on each at a rising height. It reads as the
   object and as growth at once, which the old bar-chart favicon only did as a
   chart.

   THE KNOTS ARE BANDS WRAPPED ACROSS THE CORD, and that was the fix that made
   it work. Square knots sitting centred on the cords read as mixer sliders — an
   audio equaliser, not a ledger — and round beads drifted soft against an app
   whose whole visual language is grid. A band across the cord is what a knot
   looks like from the front.

   THE THREE KNOTS ARE THE THREE THINGS MONEY IS FREE TO DO (ADR-0048): spent day to
   day, invested, left over, in the colours every chart draws them in. The mark is a
   khipu of the reader's own month. Fixed costs are not on it, being the cord.

   THE i's TITTLE IS A KNOT. The name is drawn, not typed: a geometric monoline
   "khipu" whose only colour is the square over the i, in the brand indigo. It replaced a plain word with an oversized square after it; the square
   survives, moved to where a letter already had a mark.

   DRAWN AS SVG, NOT SET IN A FONT, so it is the same shape in every browser and
   at every weight, and sized in em so it scales with whatever text it sits in.
   Ink is `currentColor` and the knots are tokens, so both themes come from
   `globals.css` rather than from a second asset.

   AT 16px THE MARK IS CUT TO TWO CORDS — `public/favicon.svg`. Three cords,
   three knots and a top bar are more detail than sixteen pixels hold; a single
   knot on one cord was tried and read as a plus sign.

   The standalone files for places that cannot use this component (the README,
   Auth0's login screen) live in `public/brand/`, light and dark, and must change
   with it.
--------------------------------------------------------------------------- */

/** The cord mark alone: what the collapsed rail shows, and the favicon's source. */
export function CordMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn("h-[1.3em] w-auto shrink-0", className)}>
      <g fill="currentColor">
        <rect x="3.5" y="4.5" width="25" height="3" rx="1.5" />
        <rect x="7.2" y="6" width="3" height="16" rx="1.5" />
        <rect x="14.5" y="6" width="3" height="21.5" rx="1.5" />
        <rect x="21.8" y="6" width="3" height="19" rx="1.5" />
      </g>
      <rect x="5.2" y="15" width="7" height="3.6" rx="1.2" fill="var(--flow-daily)" />
      <rect x="12.5" y="20.5" width="7" height="3.6" rx="1.2" fill="var(--flow-invested)" />
      <rect x="19.8" y="10.5" width="7" height="3.6" rx="1.2" fill="var(--flow-left)" />
    </svg>
  );
}

export function Wordmark({
  className, markClassName, wordClassName,
}: {
  className?: string;
  markClassName?: string;
  /**
   * A hook on the NAME alone, so a caller can drop it and keep the mark.
   *
   * The collapsed sidebar has 56px, which holds the knots and not the name — and
   * the honest way to get that is a hook on this primitive rather than a second
   * hand-drawn mark in the chrome. A forked logo drifts from the real one within
   * two commits.
   */
  wordClassName?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-[0.32em]", className)}>
      <CordMark className={markClassName} />
      <svg
        viewBox="0 0 64 26" aria-hidden
        className={cn("h-[1.15em] w-auto shrink-0", wordClassName)}
        fill="none" stroke="currentColor" strokeWidth={2.6}
        strokeLinecap="round" strokeLinejoin="round"
      >
        <path d="M3 2.5V19.5" /><path d="M10.8 10L4 15L11 19.5" />
        <path d="M15 2.5V19.5" /><path d="M15 14.75a4.75 4.75 0 0 1 9.5 0V19.5" />
        <path d="M29.5 10.2V19.5" />
        <path d="M34.5 10.2V24.6" /><circle cx="39.25" cy="14.75" r="4.75" />
        <path d="M49 10.2V14.75a4.75 4.75 0 0 0 9.5 0V10.2" /><path d="M58.5 10.2V19.5" />
        <rect x="27.1" y="2.4" width="4.8" height="4.8" rx="0.8" className="fill-brand" stroke="none" />
      </svg>
      {/* The accessible name is the word, never "logo" or the shapes. */}
      <span className="sr-only">Khipu</span>
    </span>
  );
}
