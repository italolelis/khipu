/* ---------------------------------------------------------------------------
   Semantic tone → colour, in exactly one place.

   Before this file the same mapping existed four times — in the stat tile, the
   overview, the performance section and the advice card — and had already
   drifted: two of them coloured a warning differently. A colour literal in a
   component is a small decision that becomes a second visual language.

   Components ask for a MEANING ("this is a loss") and get a colour. They never
   name one.
--------------------------------------------------------------------------- */

export type Tone = "default" | "pos" | "neg" | "warn" | "muted";

/** Text colour classes. */
export const TONE_TEXT: Record<Tone, string> = {
  default: "",
  pos: "text-[var(--pos)]",
  neg: "text-[var(--neg)]",
  warn: "text-[var(--warn)]",
  muted: "text-muted-foreground",
};

/** Raw CSS variables, for inline styles and SVG fills. */
export const TONE_VAR: Record<Tone, string> = {
  default: "var(--foreground)",
  pos: "var(--pos)",
  neg: "var(--neg)",
  warn: "var(--warn)",
  muted: "var(--muted-foreground)",
};

export type Severity = "critical" | "high" | "medium" | "low";

/**
 * Severity maps onto tone rather than onto its own palette.
 *
 * Four severities and four tones would be two scales meaning the same thing,
 * and they would disagree the first time either changed.
 */
export const SEVERITY_TONE: Record<Severity, Tone> = {
  critical: "neg",
  high: "warn",
  medium: "default",
  low: "muted",
};

export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0, high: 1, medium: 2, low: 3,
};

/** Urgency on an action. Same scale, different vocabulary. */
export const HORIZON_TONE: Record<string, Tone> = {
  now: "neg",
  "this month": "warn",
  "this quarter": "default",
  "this year": "muted",
};

/* ---------------------------------------------------------------------------
   CHART COLOURS BELONG TO THINGS, NOT TO POSITIONS (ADR-0048).

   There was a `slot(i)` here: eight validated hues handed out by index. It was
   checked for colour blindness and it still told the reader nothing, because "the
   third series on this chart" is not something a colour can mean twice. The same pink
   was day-to-day spending on the Overview, property on Net worth and a salary on the
   income chart.

   So a chart asks for the colour of what it draws:

     where a month's money went   `lib/buckets.ts` (`bucketColor`, `LEFT_OVER_COLOR`)
     a part of what is owned      `OWNED_COLOR` below
     a ranked list                one colour, `SERIES_COLOR.portfolio`: the length is
                                  the data, and a second hue would be a second claim
     a line to compare against    `SERIES_COLOR.reference`

   Something none of these names is folded into "Other" or drawn as its own small
   chart, never given an invented hue.
--------------------------------------------------------------------------- */

/** One part of what is owned: its fill, and the text that can sit on it. */
export type Shade = { fill: string; on: string };

const own = (n: 1 | 2 | 3 | 4): Shade => ({ fill: `var(--own-${n})`, on: `var(--on-own-${n})` });

/**
 * What is owned, by how soon it could be used: cash today, investments in days,
 * property in months, a pension at retirement. One hue, light to dark in that order,
 * so the bar can be read without its legend.
 */
export const OWNED_COLOR = {
  cash: own(1),
  investments: own(2),
  property: own(3),
  pension: own(4),
} as const;

/**
 * Up to four parts of one whole that carry no colour of their own (employers paying
 * a salary, say), in a fixed order, then `OTHER_COLOR`. The same ramp: parts of one
 * thing are steps of one hue, and a label names each.
 */
export const PART_COLORS = [
  "var(--own-3)", "var(--own-1)", "var(--own-4)", "var(--own-2)",
] as const;

export const OTHER_COLOR = "var(--flow-fixed)";


/* ---------------------------------------------------------------------------
   Series colours, for the charts that appear on more than one screen.

   The portfolio's value-and-paid-in pair is drawn on both the overview and the
   Portfolio tab. They were green-and-grey in one place and blue-and-purple in
   the other, for the same two numbers.

   Apple's continuity rule: "a chart should retain its shape and any numbers
   apparent in an earlier view should be preserved… showing something different
   can be frustrating or disorienting." Same concept, same colour, everywhere —
   which means the pair lives here rather than in whichever component drew it
   first.
--------------------------------------------------------------------------- */
export const SERIES_COLOR = {
  /** Money at work. The same indigo as the Invested cord that feeds it. */
  portfolio: "var(--flow-invested)",
  /** What a line is read against: a benchmark, what was paid in, a typical month. */
  reference: "var(--reference)",
  /** The old names of `reference`, until Returns stops asking for them. */
  benchmark: "var(--reference)",
  invested: "var(--reference)",
} as const;

/* ---------------------------------------------------------------------------
   A BRIDGE, AND NOT PART OF THE DESIGN. The screens move to the colours above one pull
   request at a time, and the ones that have not moved yet still ask for a slot by its
   number or a tint by its name. The last pull request of ADR-0048 removes this block.
--------------------------------------------------------------------------- */
export const slot = (i: number) => `var(--chart-${(i % 8) + 1})`;

export const TONE_TINT = {
  warn: "bg-[color-mix(in_oklab,var(--warn)_9%,var(--card))]",
  brand: "bg-[color-mix(in_oklab,var(--brand)_6%,var(--card))]",
} as const;
