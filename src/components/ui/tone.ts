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
  warn: "text-[var(--chart-4)]",
  muted: "text-muted-foreground",
};

/** Raw CSS variables, for inline styles and SVG fills. */
export const TONE_VAR: Record<Tone, string> = {
  default: "var(--foreground)",
  pos: "var(--pos)",
  neg: "var(--neg)",
  warn: "var(--chart-4)",
  muted: "var(--muted-foreground)",
};

/**
 * A surface tinted toward a tone, as a class: a panel that is "of" a warning
 * without shouting one. Classes rather than variables because Tailwind has to
 * see each one whole at build time; the colour inside is still chosen here.
 */
export const TONE_TINT = {
  warn: "bg-[color-mix(in_oklab,var(--chart-4)_9%,var(--card))]",
  brand: "bg-[color-mix(in_oklab,var(--brand)_6%,var(--card))]",
} as const;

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

/**
 * Categorical chart slots, assigned in FIXED ORDER and never cycled.
 *
 * Colour follows the entity, not its rank: a filter that changes how many
 * series are visible must not repaint the survivors. Beyond eight, fold into
 * "Other" or facet — a ninth generated hue will not survive the CVD check.
 *
 * Validated for lightness band, chroma floor, adjacent-pair CVD separation and
 * surface contrast in both modes. Re-run the validator before changing any of
 * them; do not eyeball it.
 */
export const CHART_SLOTS = [
  "var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)",
  "var(--chart-5)", "var(--chart-6)", "var(--chart-7)", "var(--chart-8)",
] as const;

export const slot = (i: number) => CHART_SLOTS[i % CHART_SLOTS.length]!;

/* Bucket colours are NOT here. They live in `lib/buckets.ts`, beside the
   bucket list itself, because a colour and the thing it names must be added in
   one edit or they drift — this file used to carry a second copy that said
   variable was --chart-4 while the registry said --chart-3, and nothing read
   it. One registry, or eventually two answers. */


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
  portfolio: "var(--chart-1)",
  benchmark: "var(--chart-4)",
  invested: "var(--chart-7)",
} as const;
