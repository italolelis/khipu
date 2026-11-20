import type { Slice } from "./Composition";

/* ---------------------------------------------------------------------------
   Which slices a donut draws — pure, so the rule is tested without a ring.

   A DONUT IS FOR "ROUGHLY WHAT SHARE", NEVER FOR "WHICH IS BIGGER". docs/concepts/design.md
   § 6 argues the bar over the pie because a length is read accurately and an
   angle is not, and that still holds wherever the comparison is the point. So a
   donut here draws at most `DONUT_MAX` parts, largest first, with the exact
   figures in a legend beside it; past that the smallest fold into one "Other",
   which names what it holds and takes a colour no real part can own.
--------------------------------------------------------------------------- */

/** The most parts a ring is asked to carry. Six is where angles stop being told apart. */
export const DONUT_MAX = 6;

export function foldSlices(slices: Slice[], otherColor: string): Slice[] {
  const live = slices.filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
  if (live.length <= DONUT_MAX) return live;
  const kept = live.slice(0, DONUT_MAX - 1);
  const rest = live.slice(DONUT_MAX - 1);
  return [...kept, {
    label: `Other (${rest.length})`,
    value: rest.reduce((n, x) => n + x.value, 0),
    color: otherColor,
    note: rest.map((x) => x.label).join(", "),
  }];
}
