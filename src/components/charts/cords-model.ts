/* ---------------------------------------------------------------------------
   Where a month's money went, laid out as cords off one trunk (ADR-0048).

   PURE, so the drawing is in the server's markup and a test can read its geometry
   without a browser. Every number is a height in a box `height` units tall; the
   component turns them into percentages, so one layout serves a phone and a desk.

   ONE SCALE. A cord is as thick as its money at both ends, and the trunk is as long as
   what came in, so the eye compares lengths of the same thing throughout.

   MORE OUT THAN IN. There is then no "left over" cord to draw, and the cords together
   are longer than the trunk. The part of them that nothing came in for is `short`: a
   second length under the trunk, drawn as an outline. Scaling the cords down to fit the
   trunk would hide the one fact that month has to tell.
--------------------------------------------------------------------------- */

export type CordAmount = { key: string; amount: number };

export type CordShape = {
  key: string;
  /** Where the cord leaves the trunk, and how thick it is. */
  from: number; thick: number;
  /** Where it arrives. */
  to: number;
  /** The knot tied at its end, a little longer than the cord is thick. */
  knot: { top: number; height: number };
  /** The middle of the space its label has. */
  centre: number;
};

export type CordsLayout = {
  height: number;
  trunk: { top: number; height: number };
  /** What went out beyond what came in, continuing the trunk. */
  short?: { top: number; height: number };
  cords: CordShape[];
};

/** How far a knot and the trunk reach past the cord they hold. */
const OVERHANG = 6;
/** Between two cords where they leave the trunk. */
const SEAM = 2;
/** Between two labels. */
const GAP = 16;
/** A label of two lines, 20/28 over 16/24. */
const LABEL = 48;
/** Room above the trunk for "Money in". */
const HEAD = 42;
/** A cord thinner than this would not be seen, however small its share. */
const HAIR = 1.5;

export function cordsLayout(moneyIn: number, amounts: CordAmount[], height = 330): CordsLayout | null {
  const parts = amounts.filter((a) => a.amount > 0);
  const out = parts.reduce((n, a) => n + a.amount, 0);
  if (!parts.length || !(moneyIn > 0)) return null;

  const seams = SEAM * (parts.length - 1);
  const slot = (amount: number, k: number) => Math.max(amount * k + 2 * OVERHANG, LABEL);
  const rightOf = (k: number) => parts.reduce((n, a) => n + slot(a.amount, k), 0) + GAP * (parts.length - 1);
  const leftOf = (k: number) => out * k + seams + 2 * OVERHANG + HEAD;

  /* The largest scale at which both sides fit. Both grow with k, so halving the range
     finds it; forty steps are far past a pixel. */
  let lo = 0, hi = height / out;
  for (let i = 0; i < 40; i++) {
    const k = (lo + hi) / 2;
    if (rightOf(k) <= height && leftOf(k) <= height) lo = k; else hi = k;
  }
  const k = lo;

  const trunkLength = out * k + seams + 2 * OVERHANG;
  const top = Math.max(HEAD, (height - trunkLength) / 2);
  /* Under a cent is rounding, not a shortfall. */
  const covered = Math.min(moneyIn, out);
  const short = out - covered > 0.005 ? (out - covered) * k : 0;

  let from = top + OVERHANG, y = (height - rightOf(k)) / 2;
  const cords = parts.map((a) => {
    const thick = Math.max(a.amount * k, HAIR);
    const space = slot(a.amount, k);
    const centre = y + space / 2;
    const cord: CordShape = {
      key: a.key, from, thick, to: centre - thick / 2, centre,
      knot: { top: centre - thick / 2 - OVERHANG, height: thick + 2 * OVERHANG },
    };
    from += thick + SEAM;
    y += space + GAP;
    return cord;
  });

  return {
    height,
    trunk: { top, height: trunkLength - short },
    ...(short ? { short: { top: top + trunkLength - short, height: short } } : {}),
    cords,
  };
}

/** The outline of a cord across a box `width` wide, thick at both ends and curved between. */
export function cordPath({ from, to, thick }: Pick<CordShape, "from" | "to" | "thick">, width = 1000): string {
  const [a, b] = [width * 0.42, width * 0.48];
  const n = (v: number) => Math.round(v * 100) / 100;
  return `M0 ${n(from)}C${a} ${n(from)} ${b} ${n(to)} ${width} ${n(to)}`
    + `V${n(to + thick)}C${b} ${n(to + thick)} ${a} ${n(from + thick)} 0 ${n(from + thick)}Z`;
}

/** The two lines that make a cord look plied, a third and two thirds across it. */
export function plyPaths({ from, to, thick }: Pick<CordShape, "from" | "to" | "thick">, width = 1000): string[] {
  /* Below this the lines would be most of the cord. */
  if (thick < 9) return [];
  const [a, b] = [width * 0.42, width * 0.48];
  return [thick / 3, (thick * 2) / 3].map((d) => {
    const [y0, y1] = [from + d, to + d].map((v) => Math.round(v * 100) / 100);
    return `M0 ${y0}C${a} ${y0} ${b} ${y1} ${width} ${y1}`;
  });
}
