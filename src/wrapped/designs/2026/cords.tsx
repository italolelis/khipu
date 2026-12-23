import type { CSSProperties, ReactNode } from "react";

/* ---------------------------------------------------------------------------
   The cord kit: every figure in the 2026 story is drawn the way a khipu kept it.

   ONE GRAMMAR, EVERY CARD. Pendants hang from a primary cord. A pendant's LENGTH
   is its size, proportional, never invented: a cord whose length cannot be
   defended is not drawn, and where a card has no size to show (the intro's
   months) every cord is the same length so none implies one. KNOTS SPELL a
   figure, one cluster per decimal place, each place on its own row across the
   fan, and every row carries its place label, so nothing has to be remembered
   from card to card.

   THE DRAWING IS DECORATION TO A SCREEN READER. The `<svg>` is `aria-hidden`; the
   card's `srList` says what it shows. Labels are HTML laid over the SVG at the
   same coordinates, so text stays real type at any size.

   MOTION IS CSS (`style.ts`): a cord draws along `pathLength="1"`, a knot cinches,
   each after its own `--d`. Reduced motion shows the end state, which is also
   the markup's own state, so a reader with no script or no motion loses nothing.
--------------------------------------------------------------------------- */

const STEP = 2.2; // knot to knot, in figure units

const delay = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;

/** A cord that draws itself, its ply a dashed twist in the surface's own tone. */
export function Cord({ d, color, w, at, ply }: { d: string; color: string; w: number; at: number; ply: string }) {
  return (
    <g className="wr-cord" style={delay(at)}>
      <path d={d} stroke={color} strokeWidth={w} fill="none" strokeLinecap="round" pathLength={1} />
      <path className="wr-ply" d={d} stroke={ply} strokeOpacity={0.35} strokeWidth={w * 0.42} fill="none" strokeDasharray=".9 1.4" />
    </g>
  );
}

export const Pendant = ({ x, y0, len, color, w, at, ply, sway = 0.7 }: {
  x: number; y0: number; len: number; color: string; w: number; at: number; ply: string; sway?: number;
}) => <Cord d={`M${x} ${y0} Q ${x + sway} ${y0 + len / 2} ${x} ${y0 + len}`} color={color} w={w} at={at} ply={ply} />;

export const Primary = ({ x1, y, x2, color, ply, at = 0 }: {
  x1: number; y: number; x2: number; color: string; ply: string; at?: number;
}) => <Cord d={`M${x1} ${y} C ${(x1 + x2) / 2} ${y - 1.2} ${(x1 + x2) / 2} ${y + 1.2} ${x2} ${y}`} color={color} w={1.8} at={at} ply={ply} />;

/** An unfinished cord, frayed: the cutoff's month, still being spun. */
export const Fray = ({ x, y, color }: { x: number; y: number; color: string }) => (
  <g className="wr-fray" stroke={color} strokeWidth={0.7} strokeLinecap="round">
    <path d={`M${x} ${y} l-1.4 3.2`} /><path d={`M${x} ${y} l0 3.8`} /><path d={`M${x} ${y} l1.4 3.2`} />
  </g>
);

export type KnotRows = { y: number[]; mid: number[]; end: number };

/**
 * Where each decimal place sits, the SAME height on every pendant.
 *
 * On a khipu the highest place is nearest the primary cord and a place reads
 * across the whole fan like a ledger column. Clusters measured from each cord's
 * own end would put the thousands of one cord level with the hundreds of the
 * next, and one key could no longer label them all. Each row is as tall as its
 * biggest digit.
 */
export function knotRows(yStart: number, digitLists: number[][]): KnotRows {
  const y: number[] = [], mid: number[] = [];
  let at = yStart;
  for (let p = 0; p < (digitLists[0]?.length ?? 0); p++) {
    const tallest = Math.max(1, ...digitLists.map((ds) => ds[p] ?? 0));
    y[p] = at;
    mid[p] = at + ((tallest - 1) * STEP) / 2;
    at += tallest * STEP + 4;
  }
  return { y, mid, end: at };
}

export function Knots({ x, rows, digits, color, ring, at, w = 1.2 }: {
  x: number; rows: KnotRows; digits: number[]; color: string; ring: string; at: number; w?: number;
}) {
  return (
    <>
      {digits.flatMap((dg, p) => Array.from({ length: dg }, (_, j) => (
        <ellipse key={`${p}-${j}`} className="wr-knot" style={delay(at + 0.06 * j + 0.12 * p)}
          cx={x} cy={(rows.y[p] ?? 0) + j * STEP} rx={w * 0.95 + 0.55} ry={STEP * 0.42}
          fill={color} stroke={ring} strokeWidth={0.35} />
      )))}
    </>
  );
}

/**
 * A figure's place values, and the unit its knots count in.
 *
 * TWO PLACES, CHOSEN BY THE LARGER FIGURE. The prototype always knotted tens of
 * thousands and thousands, so a year above €99,999 lost its leading digit and the
 * knots spelled a different number from the caption. The unit now follows the
 * magnitude: €52,400 knots 5 and 2 in 10,000s and 1,000s; €152,000 knots 1 and 5
 * in 100,000s and 10,000s. The caption carries the exact figure; the knots spell
 * its first two digits, and "How we know" says so.
 */
export function placesFor(max: number): { unit: number; labels: [string, string] } {
  const digits = Math.max(1, String(Math.round(Math.abs(max))).length);
  const unit = 10 ** Math.max(0, digits - 2);
  return { unit, labels: [`${(unit * 10).toLocaleString("en-GB")}s`, `${unit.toLocaleString("en-GB")}s`] };
}

export const digitsOf = (n: number, unit: number): number[] =>
  String(Math.round(Math.abs(n) / unit)).padStart(2, "0").slice(-2).split("").map(Number);

/** The SVG drawn to scale, with HTML labels laid over it at the same coordinates. */
export function Figure({ w, h, children, labels = [] }: {
  w: number; h: number; children: ReactNode;
  labels?: { x: number; y: number; t: string; a?: string }[];
}) {
  return (
    <div className="wr-figure" style={{ aspectRatio: `${w} / ${h}` }}>
      <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true" focusable="false">{children}</svg>
      {labels.map((l, i) => (
        <span key={`${i}-${l.t}`} aria-hidden="true" className={`wr-fl ${l.a ?? ""}`}
          style={{ left: `${(l.x / w) * 100}%`, top: `${(l.y / h) * 100}%` }}>{l.t}</span>
      ))}
    </div>
  );
}
