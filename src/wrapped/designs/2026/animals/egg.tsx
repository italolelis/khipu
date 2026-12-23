import { MATERIALS as M } from "../surfaces";
import { Ground, Part, type AnimalArt } from "./kit";

/* ---------------------------------------------------------------------------
   The Egg (#158): the state when an axis cannot be measured, not a ninth animal.
   Drawn to the same kit (`kit.tsx`), so it sits in the frame at the animals'
   scale and under their light: a speckled egg in a low nest of straw.

   It also stands in for an animal whose drawing has not landed yet (#159), with
   that animal's name beside it, so a year that lands on one is never drawn as
   another animal.

   Motion: one slow rock about its base (`wr-rock`). It has no eyes to blink and
   nothing to do; anything livelier would suggest it is about to hatch into an
   answer it does not have.
--------------------------------------------------------------------------- */

const SHELL = "M120 70 C 146 70 166 112 166 146 C 166 176 146 196 120 196 C 94 196 74 176 74 146 C 74 112 94 70 120 70 Z";
const NEST = "M56 180 C 60 168 86 164 120 164 C 154 164 180 168 184 180 C 186 200 160 214 120 214 C 80 214 54 200 56 180 Z";

function Drawing({ uid }: { uid: string }) {
  return (
    <>
      <Ground cx={120} rx={78} />
      <path d="M62 178 C 80 170 160 170 178 178 L 176 186 L 64 186 Z" fill={M.straw.lo} />
      <g className="wr-rock" style={{ transformOrigin: "120px 192px" }}>
        <Part uid={uid} name="shell" d={SHELL} fill={M.egg.base}
          shade="M132 60 L180 60 L180 200 L120 200 C 150 176 156 112 132 60 Z" shadeFill={M.egg.lo} />
        <path d="M94 104 C 100 90 108 82 116 79" stroke={M.egg.hi} strokeWidth={6} strokeLinecap="round" fill="none" />
        <g fill={M.egg.speck}>
          <circle cx={104} cy={128} r={2.4} /><circle cx={130} cy={112} r={1.8} /><circle cx={146} cy={140} r={2.2} />
          <circle cx={116} cy={152} r={1.6} /><circle cx={98} cy={164} r={2} /><circle cx={138} cy={170} r={1.7} />
          <circle cx={122} cy={96} r={1.4} />
        </g>
      </g>
      <Part uid={uid} name="nest" d={NEST} fill={M.straw.base}
        shade="M40 196 L200 188 L200 230 L40 230 Z" shadeFill={M.straw.lo} />
      <g clipPath={`url(#${uid}-nest)`} stroke={M.straw.hi} strokeWidth={1.6} strokeLinecap="round" fill="none">
        {[64, 82, 100, 118, 136, 154, 172].map((x) => <path key={x} d={`M${x} 172 q 10 14 -2 34 M${x + 8} 170 q -8 18 4 36`} />)}
      </g>
      <path d="M58 178 C 80 186 160 186 182 178" stroke={M.straw.hi} strokeWidth={3} strokeLinecap="round" fill="none" />
    </>
  );
}

export const egg: AnimalArt = {
  Drawing,
  css: `
.wr-animal .wr-rock { animation: wr-a-rock 5.2s ease-in-out infinite; }
@keyframes wr-a-rock { 0%, 100% { transform: rotate(0); } 30% { transform: rotate(-2deg); } 60% { transform: rotate(1.5deg); } }
`,
};
