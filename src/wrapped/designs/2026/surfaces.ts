import type { StageColours, Surface } from "@/wrapped/types";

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

/*
   THE CORDS, AGAINST THE PALETTE SCRIPT ("dataviz/scripts/validate_palette.js", AGENTS.md).
   Run on each surface's cords, once per surface, in the mode of its background: a
   story's surfaces are the same in both app themes, so each has one mode, not two.

   Every pair of cords that tells the reader two things apart PASSES the separation
   and contrast checks: money in against money out (cream and coral on indigo, ΔE
   23.8, CVD 21.1), the most visited country against the rest (cream and gold on
   indigo, 18.5 / 17.8), a month that rose against one that fell (cream and coral on
   sage, 23.8 / 21.1), the biggest and quietest month against the others (ink, terra
   and indigo on rose, 23.6 / 16.3), and the merchant's knots against their cord
   (gold and cream on terra, 18.5 / 17.8). All are 3:1 or more against their surface.

   What FAILS does not apply, and here is why. The lightness band and chroma floor
   fail on every surface, because the cream and ink cords are undyed and dark
   thread, deliberately near neutral: the checks are for a series palette drawn
   from ramps, and this is a set of dyes. Whole-surface adjacency fails where no
   card puts the two colours side by side to mean different things: the categories
   card's five ochre rows (worst #6B3E14 against sage, ΔE 7.7) are each named and
   ranked by position, the intro's months and the subscriptions' cords all mean the
   same thing, and colour identifies none of them.
*/

/* --- review of #160 --- */
/** The frame around the story: the dyes above, plus the stage's near-black. */
export const STAGE: StageColours = {
  backdrop: "#17120F", focus: C.gold,
  paper: C.cream, ink: C.ink, inkSoft: SURFACES.cream.muted, link: C.terraDeep,
  scrim: "#0F0B09", scrimSoft: SURFACES.ink.muted,
};
/* --- end review of #160 --- */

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
  /* --- #159 --- */
  squirrel: { hi: "#DB8A4C", base: "#C46A30", lo: "#8F451C" },
  squirrelBelly: { hi: "#FBF0DC", base: "#F0DCBA", lo: "#D3B98F" },
  acorn: { hi: "#C99A55", base: "#A87533", lo: "#7A5220" },
  acornCap: { base: "#6E5634", lo: "#4E3B22", line: "#8A6F47" },
  owl: { hi: "#E2B57A", base: "#C99556", lo: "#9A6A35" },
  owlFace: { hi: "#FFFBF3", base: "#F4EADB", lo: "#DCCDB6" },
  log: { hi: "#A88A62", base: "#8A6C47", lo: "#644B2E", cut: "#E2CB9C", ring: "#B8996A" },
  camel: { hi: "#EAC58C", base: "#D4A766", lo: "#A67C42" },
  blanket: { base: "#C4532C", lo: "#9E3B1B", step: C.gold },
  bee: { hi: "#F8CD5E", base: "#E9A936", lo: "#BD7E1C" },
  fuzz: { hi: "#8A6A48", base: "#6B4E33", lo: "#4A3422" },
  wing: { base: "#EAF1F2", lo: "#CFDDE2", line: "#A9BEC6" },
  petal: { hi: "#F4A884", base: "#EE8A62", lo: "#CC6840" },
  fox: { hi: "#F2994C", base: "#DE7630", lo: "#A9531A" },
  foxWhite: { hi: "#FFFAF0", base: "#F5E8D3", lo: "#D9C5A6" },
  sock: "#3B2A21",
  dolphin: { hi: "#AEBCCB", base: "#8C9DB0", lo: "#67788C" },
  dolphinBelly: { base: "#EDE8DD", lo: "#CFC8B9" },
  /* --- end #159 --- */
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
