import type { ReactNode } from "react";
import type { WrappedFacts } from "@/lib/wrapped/facts";
/* --- #158 --- */
import type { WrappedBenchmarks } from "@/lib/wrapped/benchmarks";
/* --- end #158 --- */

/* ---------------------------------------------------------------------------
   The contract between a year's design and the story player (#152, proposal § 10).

   THE PLAYER OWNS THE MECHANICS, THE DESIGN OWNS EVERYTHING VISUAL. The player
   (`components/wrapped/Player.tsx`) knows how to advance, pause, announce and
   close; it knows nothing about cords, colours or copy. A design is a folder
   under `src/wrapped/designs/<year>/` that turns one snapshot's facts into
   cards. A released year's folder is frozen (a later ticket pins its hash), so a
   snapshot drawn in 2027 looks the way it looked when it was wrapped.

   A CARD IS SKIPPED, NOT EMPTIED. A builder returns `null` when the facts it
   needs are not in the snapshot — an older facts version, or a figure the year
   cannot support (the travel card with no country recorded). A story with a
   blank card in it is a story that says nothing in a confident voice.

   EVERY CARD CARRIES ITS OWN SCREEN-READER LIST. The drawing is `aria-hidden`;
   `srList` is the card's figures as sentences, and it is what the render test
   reads. Nothing on the face may be missing from it.
--------------------------------------------------------------------------- */

/** A card's colours. Every text colour was checked against `bg`: ≥4.5:1 body, ≥3:1 large figures. */
export type Surface = {
  bg: string;
  fg: string;
  muted: string;
  accent: string;
  /** Cord colours, in the order a card uses them. Fixed slots, never cycled. */
  cords: readonly string[];
};

export type WrappedCard = {
  /** Stable across designs, so a later year's card of the same kind keeps its id. */
  id: string;
  /** What the live region announces: "Card 2 of 5: Money in, money out". */
  title: string;
  surface: Surface;
  /** The card's face. */
  body: ReactNode;
  /** The face's figures as sentences, for a screen reader. */
  srList: string[];
  /** The method and sources, behind "How we know". Also where a left-out line's reason goes. */
  how: string;
  /** How long it plays, in ms, when it is longer than the player's default. */
  dwell?: number;
  /* --- #160 --- */
  /** Whether the player offers Share on this card (proposal § 11: money, portfolio, personality, summary). */
  shareable?: boolean;
  /* --- end #160 --- */
};

/** What a card builder reads: the year and its frozen facts, never live data. */
export type CardInput = {
  year: number;
  facts: WrappedFacts;
  /* --- #153 --- */
  /** The Sources whose last sync failed when the year was wrapped, by name: stored on the snapshot, not in the facts. */
  syncFailures?: readonly string[];
  /* --- end #153 --- */
  /* --- #158 --- */
  /** The population figures frozen with the year (the money card's population line); absent means none. */
  benchmarks?: WrappedBenchmarks;
  /* --- end #158 --- */
};

export type CardBuilder = (input: CardInput) => WrappedCard | null;

export type WrappedDesign = {
  version: string;
  /** The design's stylesheet, scoped to its own class names. */
  css: string;
  /** The cards in story order; a builder that returns null is left out. */
  cards: readonly CardBuilder[];
};
