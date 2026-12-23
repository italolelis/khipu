import type { Surface } from "@/wrapped/types";

/* ---------------------------------------------------------------------------
   The 2026 palette: earth dyes on undyed cotton, the colours a khipu's cords were.

   EACH CARD OWNS A SURFACE, and every text colour on it was checked against that
   surface: ≥4.5:1 for body text, ≥3:1 for the big figures. Ochre carries no
   cream cord for that reason (1.9:1). Taken from the prototype
   (`prototype/wrapped-designs`, `prototypes/wrapped/cards.js`), whose contrast
   pass these numbers come from. A later card adds its surface here rather than
   picking a colour in its own file.
--------------------------------------------------------------------------- */

const C = {
  cream: "#F3EAD9", ink: "#2A211B", terraDeep: "#9E3B1B", ochre: "#D9A13B",
  ochreText: "#8A5A10", gold: "#E8B04A", indigo: "#2E3A6B", sage: "#7C8B5A",
  sageDeep: "#46512F", rose: "#E9B3A2", coral: "#EE8A62",
} as const;

export const SURFACES = {
  cream: { bg: C.cream, fg: C.ink, muted: "#5A4C40", accent: C.terraDeep, cords: [C.terraDeep, C.indigo, C.sageDeep, C.ochreText] },
  indigo: { bg: C.indigo, fg: C.cream, muted: "#C9C3D9", accent: C.gold, cords: [C.cream, C.gold, C.coral] },
  ochre: { bg: C.ochre, fg: C.ink, muted: "#4A3520", accent: C.terraDeep, cords: [C.ink, C.terraDeep, C.indigo, "#6B3E14", C.sageDeep] },
  terra: { bg: C.terraDeep, fg: C.cream, muted: "#F6D9B8", accent: C.gold, cords: [C.cream, C.gold] },
  sage: { bg: C.sageDeep, fg: C.cream, muted: "#D9E0B8", accent: C.gold, cords: [C.cream, C.coral] },
  rose: { bg: C.rose, fg: C.ink, muted: "#5A3328", accent: C.terraDeep, cords: [C.ink, C.terraDeep, C.indigo] },
  ink: { bg: C.ink, fg: C.cream, muted: "#B8AC9A", accent: C.gold, cords: [C.cream, C.gold] },
} as const satisfies Record<string, Surface>;
