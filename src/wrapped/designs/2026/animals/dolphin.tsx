import { MATERIALS as M } from "../surfaces";
import { Eye, Part, type AnimalArt } from "./kit";

/* ---------------------------------------------------------------------------
   The Dolphin: Flow, Seasonal, Holder (#159). Drawn to the kit's rules
   (`kit.tsx`): rising out of the water up and to the left, beak leading, in
   three-quarter view, with the pale belly towards the reader.

   ITS GROUND IS WATER, built the way the Otter's is: a back plane behind it and a
   front plane over its lower body, so it rises out of the water rather than
   standing on it. The body runs on below the front plane, so when it lifts it
   shows more of itself and never a cut edge.

   Motion: it bobs (`wr-bob`, its breathing), blinks, and its signature act is a
   lift (`wr-leap`): it rises out of the water and leans back, holds, and drops in.
   The ripples narrow and widen with the bob; they are the water, as the Otter's
   are, not a fourth loop of the animal's.
--------------------------------------------------------------------------- */

const WATER = "M10 182 C 36 154 204 154 230 182 C 204 210 36 210 10 182 Z";
const FRONT = "M12 183 Q 34 174 56 181 T 100 180 T 146 181 T 190 180 T 229 183 C 204 210 36 210 12 183 Z";
const BODY = "M100 198 C 98 160 88 124 70 100 L 48 86 C 38 82 38 72 48 70 L 70 64 C 84 42 118 38 142 58 C 170 82 188 130 192 198 Z";
const BELLY = "M100 198 C 98 160 88 124 70 100 L 52 88 C 70 90 92 100 106 118 C 120 136 128 168 130 198 Z";
const DORSAL = "M166 92 C 182 86 196 88 206 94 C 194 100 186 110 181 124 Z";
const FLIPPER = "M110 158 C 98 164 90 174 86 186 C 100 184 112 178 120 168 Z";

function Drawing({ uid }: { uid: string }) {
  return (
    <>
      <path d={WATER} fill={M.water.back} />
      <g className="wr-bob">
        <g className="wr-leap" style={{ transformOrigin: "140px 190px" }}>
          <Part uid={uid} name="dorsal" d={DORSAL} fill={M.dolphin.base}
            shade="M180 94 L220 90 L220 130 L178 130 C 184 112 190 102 180 94 Z" shadeFill={M.dolphin.lo} />
          <Part uid={uid} name="dbody" d={BODY} fill={M.dolphin.base}
            shade="M148 48 L220 48 L220 210 L178 210 C 180 140 174 94 148 48 Z" shadeFill={M.dolphin.lo} />
          <path d="M78 60 C 92 48 108 44 120 46" stroke={M.dolphin.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.75} />
          <Part uid={uid} name="dbelly" d={BELLY} fill={M.dolphinBelly.base}
            shade="M112 124 L140 124 L140 210 L120 210 C 120 172 118 146 112 124 Z" shadeFill={M.dolphinBelly.lo} />
          <Part uid={uid} name="flipper" d={FLIPPER} fill={M.dolphin.base}
            shade="M70 184 L130 170 L130 200 L70 200 Z" shadeFill={M.dolphin.lo} />
          <path d="M44 76 C 54 80 66 80 76 75" stroke={M.dolphin.lo} strokeWidth={1.8} fill="none" strokeLinecap="round" />
          <ellipse cx={122} cy={50} rx={3.4} ry={1.8} fill={M.dolphin.lo} transform="rotate(30 122 50)" />
          <Eye cx={90} cy={66} rx={3.2} ry={4} />
        </g>
      </g>
      <path d={FRONT} fill={M.water.base} />
      <path d="M12 183 C 36 210 204 210 229 183 C 210 198 40 200 12 183 Z" fill={M.water.lo} />
      <g className="wr-swell" stroke={M.water.ripple} strokeWidth={2} strokeLinecap="round" fill="none">
        <path d="M56 190 h18" /><path d="M150 192 h26" /><path d="M100 196 h12" /><path d="M196 186 h10" />
      </g>
    </>
  );
}

export const dolphin: AnimalArt = {
  Drawing,
  css: `
.wr-animal .wr-bob { animation: wr-a-bob 4s ease-in-out infinite; }
.wr-animal .wr-leap { animation: wr-a-leap 5.2s cubic-bezier(.16,1,.3,1) infinite; }
.wr-animal .wr-swell path { animation: wr-a-swell 4s ease-in-out infinite; transform-box: fill-box; transform-origin: center; }
@keyframes wr-a-bob { 50% { transform: translateY(2.5px); } }
@keyframes wr-a-leap { 0%, 64%, 100% { transform: translateY(0) rotate(0); } 72%, 80% { transform: translateY(-12px) rotate(-4deg); } 88% { transform: translateY(1.5px) rotate(0); } 94% { transform: translateY(0) rotate(0); } }
@keyframes wr-a-swell { 50% { transform: scaleX(.6); opacity: .5; } }
`,
};
