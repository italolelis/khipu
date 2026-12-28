/* ---------------------------------------------------------------------------
   WHICH CARDS "WHAT NEEDS YOU" HOLDS, in one place because two surfaces show the
   list: the Overview's banner and `GET /overview` (#201). A selection written
   twice would put one finding on the phone and another on the laptop.

   A GAP IN THE DATA IS ALWAYS AHEAD OF A MONEY FINDING (#105): a figure a
   stopped bank has left short is wrong until the bank is fixed, so every finding
   below it is advice drawn from numbers that may be false. Then the findings
   worth money, largest a year first, then what is severe, which is the order
   `lib/signals.ts` ranks them in.
--------------------------------------------------------------------------- */
import type { Overview } from "./signals";

/** How many cards the banner holds; the full ranked report is `GET /signals`. */
const CARDS = 4;

export function attentionOf({ signals, gaps }: Pick<Overview, "signals" | "gaps">) {
  const severe = signals.worthAttention.filter((s) => s.severity === "critical" || s.severity === "high");
  const shownGaps = gaps.slice(0, CARDS);
  return {
    gaps: shownGaps,
    findings: [...signals.worthMoney, ...severe].slice(0, CARDS - shownGaps.length),
    /** Every finding in the report, pressing or not: "nothing pressing" is not "nothing". */
    total: signals.worthMoney.length + signals.worthAttention.length,
  };
}
