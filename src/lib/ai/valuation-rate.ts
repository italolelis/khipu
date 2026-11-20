/* ---------------------------------------------------------------------------
   Turning a per-square-metre rate into a valuation.

   WHY THIS EXISTS, AND IT IS NOT TIDINESS. The valuation prompt says in capitals
   not to compute a per-square-metre figure or multiply anything out, because
   "Arithmetic is never done by a model" is one of this project's
   non-negotiables. The first live call ignored it completely: all three figures
   were exact area multiplications and the basis narrated the multiplication.

   And the part that made it a defect rather than an untidiness — the central
   estimate and the low end used rates the basis quotes, while the HIGH end used
   a rate the basis never mentions. A range whose upper bound cannot be traced to
   the prose that is supposed to justify it, on the screen whose whole purpose is
   that every number traces to something the reader can check.

   AN INSTRUCTION A MODEL IGNORES IS NOT A CONTROL. So the shape changes rather
   than the wording: the model reports the RATE it read, this multiplies by an
   area the app already holds, and every figure on screen is then arithmetic this
   codebase performed over a number the model was willing to name. Divide any of
   them back by the area and you get a rate the model reported — which is exactly
   the property the old shape could not promise.

   PURE. Rates in, money out, no clock and no network, because every way this can
   be wrong is arithmetic over three numbers.
--------------------------------------------------------------------------- */

export type RateInput = {
  /** The central per-square-metre figure the source states. */
  ratePerSqm: number | null;
  ratePerSqmLow?: number | null;
  ratePerSqmHigh?: number | null;
  /** The property's floor area. Without it there is no multiplication to do. */
  areaSqm: number | null;
};

export type RateValuation = {
  value: number;
  low: number | null;
  high: number | null;
  /** Bounds that were refused, and why, so the screen can say so. */
  dropped: string[];
};

/**
 * A per-square-metre rate above this is a total in the wrong field.
 *
 * `MAX_VALUE` in the validator stopped being the effective guard the moment the
 * value became a MULTIPLICATION: a total mistakenly reported as a rate is
 * multiplied by the area and lands comfortably under a billion looking entirely
 * plausible. Residential rates are four figures in every market this app has a
 * pack for; a hundred thousand per square metre is a parsing error.
 */
const MAX_RATE = 100_000;

/** A positive, finite figure, or null. Everything here is money or a rate. */
const usable = (n: number | null | undefined): number | null =>
  typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;

/**
 * A value, and a range, from the rate the model reported.
 *
 * Null when there is nothing to multiply — no rate, or no area. Returning the
 * rate itself as a price would be wrong by two orders of magnitude and would
 * read as a bargain rather than as an error.
 */
export function valuationFromRate(input: RateInput): RateValuation | null {
  const rate = usable(input.ratePerSqm);
  const area = usable(input.areaSqm);
  if (rate === null || area === null) return null;
  if (rate > MAX_RATE) return null;

  const dropped: string[] = [];
  const at = (r: number | null | undefined, label: "low" | "high"): number | null => {
    const v = usable(r);
    if (v === null) return null;
    /* A BOUND ON THE WRONG SIDE OF THE CENTRE IS A CONTRADICTION IN THE REPLY,
       and swapping the two would invent an answer the model did not give. The
       centre survives because it is the figure with a source behind it; the
       bound goes, and `dropped` says which. */
    if (label === "low" && v > rate) {
      dropped.push(`the low rate of ${v} was above the central ${rate}, so the low end was dropped`);
      return null;
    }
    if (label === "high" && v < rate) {
      dropped.push(`the high rate of ${v} was below the central ${rate}, so the high end was dropped`);
      return null;
    }
    return Math.round(v * area);
  };

  return {
    // Whole currency: a home is not priced to the cent, and carrying cents here
    // would put a false precision on a figure that is already an estimate.
    value: Math.round(rate * area),
    low: at(input.ratePerSqmLow, "low"),
    high: at(input.ratePerSqmHigh, "high"),
    dropped,
  };
}

/**
 * Did the model multiply by the floor area itself, having been asked not to?
 *
 * THE AREA IS IN THE PROMPT AND CANNOT SENSIBLY BE REMOVED — "a 70 m² flat in
 * a mid-sized German city" is how a model finds a comparable at all, so the description carries
 * it. Which means the only thing stopping the model multiplying into `value` is
 * the instruction telling it not to, and the whole argument for this file is
 * that an instruction a model ignores is not a control.
 *
 * So the path back to the defect gets a detector rather than a hope. A stated
 * total for a comparable property essentially never divides by this property's
 * floor area to a round rate; a multiplication always does. When it does, the
 * figure is kept — it may well be right, and dropping it would lose the whole
 * answer — and the reader is told its provenance is the model's arithmetic
 * rather than a total anybody published.
 */
export function looksMultipliedOut(
  value: number | null, areaSqm: number | null,
): number | null {
  const v = usable(value), area = usable(areaSqm);
  if (v === null || area === null) return null;
  const rate = v / area;
  // Round to the cent, not to the euro: a genuine total dividing to exactly
  // 2,850.00 per m² is the coincidence this is looking for.
  return Math.abs(rate - Math.round(rate * 100) / 100) < 1e-9 && rate > 1
    ? Math.round(rate * 100) / 100
    : null;
}
