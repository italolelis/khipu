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

/* --- #158 --- */
/* THE ANIMALS' MATERIALS (prototype `animals.js`): each material has exactly three
   tones, hi, base and lo, lit from the top left. A drawing in `animals/` takes its
   fills from here and nowhere else, so the eight agree on light the way a set must.
   A later animal adds its own materials below; it never edits another's. */
export const MATERIALS = {
  fur: { hi: "#B8743F", base: "#9A5A30", lo: "#6F3D1E" },
  belly: { hi: "#F1D6A6", base: "#E3BC85", lo: "#C99E66" },
  tail: { base: "#4A3A33", lo: "#33271F", line: "#64514A" },
  dark: "#33241C",
  pad: "#4A3328",
  tooth: { base: "#E9A43B", lo: "#C4832A" },
  stick: { base: "#9B7A4E", lo: "#765833", cut: "#E2C894" },
  leaf: { base: "#7C8B5A", lo: "#5C6A3E" },
  otter: { hi: "#A57A5A", base: "#8A6248", lo: "#5F4030" },
  otterFace: { base: "#E8D3B4", lo: "#CDB28E" },
  shell: { base: "#E0A84A", lo: "#B9832C", line: "#9A6A1E" },
  water: { back: "#5B7FA6", base: "#4C6F96", lo: "#3C5A7D", ripple: "#A9C3DA" },
  egg: { hi: "#FBF4E6", base: "#EFE2C8", lo: "#D6C3A0", speck: "#B8A17C" },
  straw: { hi: "#D2AE72", base: "#B98E55", lo: "#8E6A3A" },
  eye: "#1E1612",
  glint: "#FFF8EC",
  shadow: C.ink,
} as const;

/* The stepped-weave frame around an animal: terracotta band, gold steps, on cream.
   A woven border, not an emblem; the chakana it replaced is a sacred symbol. */
export const WEAVE = { band: "#C4532C", step: C.gold, ground: C.cream } as const;
/* --- end #158 --- */

/* --- #160 --- */
/* THE SHARE IMAGE: the ink surface, with the three cords the indigo card hangs
   (cream, gold, coral), each checked on ink: cream 13.2:1, gold 8.1:1, coral
   6.3:1, muted 7.1:1, so a value and its label read at the image's smallest size. */
export const SHARE = { ...SURFACES.ink, cords: SURFACES.indigo.cords } as const;
/* --- end #160 --- */
