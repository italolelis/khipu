import { BUCKETS, SPEND_BUCKETS, type Bucket, type SpendBucket } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Everything the app needs to know about a bucket, in one place.

   The list lived in six: a dropdown in the categories table, another in the
   rule dialog, colour maps in the cashflow view and the transaction table, the
   bar chart's series, and an enum in the AI schema. Adding `income` fixed four
   of them and silently missed the other two — the rule dialog went on offering
   exactly three hardcoded options, so a rule could never assign an income
   category no matter how many existed.

   That is the ordinary way a fourth case gets half-added: nothing errors, one
   screen simply keeps offering yesterday's choices. A list that must be
   extended in six places will be extended in five.

   `SPEND_BUCKETS` and `BUCKETS` stay in schema.ts because the Zod schemas need
   them and this module must not be imported there. This file adds only what is
   needed to DISPLAY them, so it stays free of any server import and can be
   used from a client component.
--------------------------------------------------------------------------- */

export type BucketMeta = {
  value: Bucket;
  label: string;
  /**
   * The word a reading of money already spent uses for it: "Invested", "Day-to-day".
   * `label` names the KIND a Category is filed under, where "Investment" and "Variable"
   * are right; a chart of last month's money says what happened to it. Cashflow and
   * the Overview's month-by-month chart both read this, so one sum does not carry two
   * names on two pages.
   */
  flow: string;
  /**
   * Chart colour, as a CSS custom property reference. Fixed is grey because it was
   * decided before the month began; the two that are a choice carry a hue. Income is
   * ink: it is the whole the others are parts of.
   */
  color: string;
  /** The darker step tied at the end of its cord (`charts/Cords.tsx`). */
  knot: string;
  /** One line, for a tooltip or a help string. */
  hint: string;
};

const META: Record<Bucket, BucketMeta> = {
  fixed: {
    value: "fixed", label: "Fixed", flow: "Fixed costs", color: "var(--flow-fixed)", knot: "var(--knot-fixed)",
    hint: "Contractual, cannot stop next month — rent, insurance, a lease.",
  },
  invest: {
    value: "invest", label: "Investment", flow: "Invested", color: "var(--flow-invested)", knot: "var(--knot-invested)",
    hint: "Builds net worth — savings plans, pension contributions, money into a broker.",
  },
  variable: {
    value: "variable", label: "Variable", flow: "Day-to-day", color: "var(--flow-daily)", knot: "var(--knot-daily)",
    hint: "Discretionary — groceries, dining, travel, shopping.",
  },
  income: {
    value: "income", label: "Income", flow: "Income", color: "var(--foreground)", knot: "var(--foreground)",
    hint: "Money coming IN — salary, dividends, rent received. Never counted as spending.",
  },
};

/** Every bucket, in the order they should be offered. */
export const BUCKET_OPTIONS: BucketMeta[] = BUCKETS.map((b) => META[b]);

/** Spending only — for anything that charts or totals outgoings. */
export const SPEND_BUCKET_OPTIONS: BucketMeta[] =
  SPEND_BUCKETS.map((b) => META[b] as BucketMeta & { value: SpendBucket });

export const bucketMeta = (b: string): BucketMeta =>
  META[b as Bucket] ?? { value: "variable", label: b, flow: b, color: "var(--muted-foreground)", knot: "var(--muted-foreground)", hint: "" };

export const bucketLabel = (b: string) => bucketMeta(b).label;
export const bucketColor = (b: string) => bucketMeta(b).color;

/**
 * What is left over is not a bucket, because nothing is filed under it: it is what
 * came in less everything that is. It is the fourth cord all the same, so its name and
 * colour live beside the other three.
 */
export const LEFT_OVER = {
  label: "Left over", color: "var(--flow-left)", knot: "var(--knot-left)",
} as const;

/** Does this bucket represent money going out? */
export const isSpend = (b: string): b is SpendBucket => b !== "income";

/** The vocabulary handed to a model, derived rather than restated. */
export const BUCKET_ENUM = [...BUCKETS];
