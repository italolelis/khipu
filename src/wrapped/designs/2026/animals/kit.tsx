import { useId, type ReactNode } from "react";
import { MATERIALS as M, WEAVE } from "../surfaces";

/* ---------------------------------------------------------------------------
   THE CONSTRUCTION KIT for the 2026 animals (#158), ported from the prototype's
   `animals.js`. The kit is the point, not any one animal: all eight are drawn to
   these rules, so they agree on scale and lighting the way a set must.

     - A 240-unit square canvas (`viewBox="0 0 240 240"`), every animal standing
       on the same ground shadow at y = 219.
     - Flat, faceted, three-quarter view. Light comes from the top left.
     - Each material has exactly three tones, hi, base and lo (`MATERIALS` in
       `surfaces.ts`), and no fill comes from anywhere else.
     - A part's shadow plane is a second shape CLIPPED to the part (`Part`), so a
       facet can never spill past its silhouette. The prototype's first pass drew
       the shade unclipped and ran a seam through an eye.
     - Motion is a breathing loop, a blink, and ONE signature act per animal. More
       loops than that read as jitter. Every loop is CSS in the animal's own file,
       keyed to a class on a group here, and all of it stops under
       `prefers-reduced-motion` (`animals/index.ts`).

   THE DRAWING IS DECORATION TO A SCREEN READER (`aria-hidden`); the card's list
   says which animal it is.

   IDS ARE PER DRAWING. A clip path is found by id, and the same animal is drawn on
   the personality card and again on the summary (#160), so every id is prefixed
   with the drawing's own `useId`, made safe for `url(#…)`.
--------------------------------------------------------------------------- */

/** A drawing: the animal's parts on the 240 canvas, given the drawing's id prefix. */
export type AnimalArt = {
  /** The groups, on the 240 canvas. `uid` prefixes every id the drawing defines. */
  Drawing: (props: { uid: string }) => ReactNode;
  /** The animal's motion: its keyframes and the classes they run on, each rule under `.wr-animal`. */
  css: string;
};

/** A part: its base shape, then its shadow plane clipped to it. */
export function Part({ uid, name, d, fill, shade, shadeFill }: {
  uid: string; name: string; d: string; fill: string; shade?: string; shadeFill?: string;
}) {
  const id = `${uid}-${name}`;
  return (
    <>
      <clipPath id={id}><path d={d} /></clipPath>
      <path d={d} fill={fill} />
      {shade ? <path d={shade} fill={shadeFill} clipPath={`url(#${id})`} /> : null}
    </>
  );
}

/** An eye with its glint; the group is what blinks, about its own centre. */
export function Eye({ cx, cy, rx, ry }: { cx: number; cy: number; rx: number; ry: number }) {
  return (
    <g className="wr-eye" style={{ transformOrigin: `${cx}px ${cy}px` }}>
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={M.eye} />
      <circle cx={cx + rx * 0.35} cy={cy - ry * 0.4} r={rx * 0.34} fill={M.glint} />
    </g>
  );
}

/** The one ground shadow every animal stands on. */
export const Ground = ({ cx, rx }: { cx: number; rx: number }) =>
  <ellipse cx={cx} cy={219} rx={rx} ry={8} fill={M.shadow} opacity={0.16} />;

const safe = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "");

/** An animal on the 240 canvas, hidden from assistive technology. */
export function AnimalSvg({ name, art }: { name: string; art: AnimalArt }) {
  const uid = `wa${safe(useId())}`;
  const { Drawing } = art;
  return (
    <svg className="wr-animal" data-art={name} viewBox="0 0 240 240" aria-hidden="true" focusable="false">
      <Drawing uid={uid} />
    </svg>
  );
}

/**
 * The stepped-weave frame: a band of stepped pyramids, the commonest motif in Andean
 * weaving and in a hundred other textile traditions. A woven border, not an emblem.
 */
export function WeaveFrame({ children }: { children: ReactNode }) {
  const uid = `ww${safe(useId())}`;
  return (
    <div className="wr-weave">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <WeaveBand uid={uid} />
      </svg>
      <div className="wr-weave-in">{children}</div>
    </div>
  );
}

/* --- #160 --- */
/** The frame's band on a 100-unit square, for an SVG of its own: the share image draws it with no HTML around it. */
export function WeaveBand({ uid }: { uid: string }) {
  return (
    <>
        <defs>
          <pattern id={uid} width={8} height={5} patternUnits="userSpaceOnUse">
            <rect width={8} height={5} fill={WEAVE.band} />
            <rect x={0} y={4} width={8} height={1} fill={WEAVE.step} />
            <rect x={1} y={3} width={6} height={1} fill={WEAVE.step} />
            <rect x={2} y={2} width={4} height={1} fill={WEAVE.step} />
            <rect x={3} y={1} width={2} height={1} fill={WEAVE.step} />
          </pattern>
        </defs>
        <rect width={100} height={100} fill={WEAVE.ground} />
        <path d="M0 0 H100 V100 H0 Z M5 5 V95 H95 V5 Z" fill={`url(#${uid})`} fillRule="evenodd" />
    </>
  );
}
/* --- end #160 --- */
