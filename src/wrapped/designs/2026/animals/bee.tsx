import { MATERIALS as M } from "../surfaces";
import { Eye, Ground, Part, type AnimalArt } from "./kit";

/* ---------------------------------------------------------------------------
   The Bee: Flow, Steady, Grower (#159). Drawn to the kit's rules (`kit.tsx`): a
   honeybee hovering beside a flower, head to the left in three-quarter view, so
   its near eye is the larger and its far wing sits behind the body.

   DRAWN LARGE. At its true size against a flower a bee is a speck in the frame,
   so it is drawn at the other animals' scale and the flower is the small thing.
   The flower stands on the kit's ground shadow, which is what tells the reader
   the bee is in the air rather than resting on nothing.

   Motion: it hovers (`wr-hover`, its breathing: the whole bee bobs), blinks, and
   its signature act is a burst of wingbeats (`wr-buzz`): the wings blur up and
   down for a moment and settle.
--------------------------------------------------------------------------- */

const ABDOMEN = "M104 100 C 110 76 150 70 172 84 C 192 98 192 126 172 138 C 150 150 110 140 104 120 C 102 112 102 106 104 100 Z";
const THORAX = "M92 82 C 106 82 116 92 116 106 C 116 120 106 128 92 128 C 78 128 70 118 70 104 C 70 92 80 82 92 82 Z";
const HEAD = "M62 90 C 74 90 82 100 82 112 C 82 124 74 130 62 130 C 50 130 42 122 42 110 C 42 98 50 90 62 90 Z";
const WING_NEAR = "M98 88 C 104 58 132 40 150 46 C 164 52 154 76 106 94 Z";
const WING_FAR = "M92 86 C 86 62 94 44 108 44 C 122 46 118 68 98 90 Z";
const STRIPES = ["M128 60 C 122 90 122 120 130 160 L 142 160 C 134 120 134 90 140 60 Z",
  "M152 60 C 146 90 146 120 154 160 L 165 160 C 158 120 158 90 164 60 Z",
  "M174 60 C 170 90 170 120 176 160 L 200 160 L 200 60 Z"];

function Petal({ angle, fill }: { angle: number; fill: string }) {
  return <ellipse cx={192} cy={140} rx={7} ry={13} fill={fill} transform={`rotate(${angle} 192 154) translate(0 -1)`} />;
}

function Drawing({ uid }: { uid: string }) {
  return (
    <>
      <Ground cx={140} rx={74} />
      {/* the flower, standing on the ground */}
      <path d="M192 219 C 190 200 194 180 192 162" stroke={M.leaf.base} strokeWidth={4} strokeLinecap="round" fill="none" />
      <path d="M192 196 C 180 184 166 186 162 192 C 170 200 184 202 192 196 Z" fill={M.leaf.lo} />
      <path d="M192 204 C 204 190 218 192 222 198 C 214 206 200 208 192 204 Z" fill={M.leaf.base} />
      <g transform="translate(192 154) scale(1 0.72) translate(-192 -154)">
        <Petal angle={120} fill={M.petal.lo} /><Petal angle={180} fill={M.petal.lo} /><Petal angle={60} fill={M.petal.base} />
        <Petal angle={240} fill={M.petal.base} /><Petal angle={0} fill={M.petal.hi} /><Petal angle={300} fill={M.petal.hi} />
      </g>
      <circle cx={192} cy={154} r={7} fill={M.bee.base} />
      <path d="M196 149 A 7 7 0 0 1 192 161 A 7 7 0 0 0 196 149 Z" fill={M.bee.lo} />
      {/* the bee */}
      <g className="wr-hover">
        <Part uid={uid} name="wingfar" d={WING_FAR} fill={M.wing.lo} />
        <path d="M188 104 L198 110 L188 114 Z" fill={M.dark} />
        <Part uid={uid} name="abdomen" d={ABDOMEN} fill={M.bee.base}
          shade="M60 124 L200 112 L200 160 L60 160 Z" shadeFill={M.bee.lo} />
        <g clipPath={`url(#${uid}-abdomen)`} fill={M.dark}>
          {STRIPES.map((d) => <path key={d} d={d} />)}
        </g>
        <path d="M114 92 C 122 82 134 78 146 77" stroke={M.bee.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.75} />
        <path d="M84 126 L 78 140 M94 128 L 94 144 M104 125 L 110 140" stroke={M.dark} strokeWidth={3} strokeLinecap="round" />
        <Part uid={uid} name="thorax" d={THORAX} fill={M.fuzz.base}
          shade="M100 76 L124 76 L124 134 L92 134 C 106 120 108 96 100 76 Z" shadeFill={M.fuzz.lo} />
        <path d="M78 96 C 82 90 88 86 94 86" stroke={M.fuzz.hi} strokeWidth={4} strokeLinecap="round" fill="none" />
        <path d="M56 92 C 52 82 46 76 40 74 M68 91 C 68 80 70 72 74 66" stroke={M.dark} strokeWidth={2.2} strokeLinecap="round" fill="none" />
        <circle cx={40} cy={74} r={3} fill={M.dark} /><circle cx={74} cy={66} r={3} fill={M.dark} />
        <Part uid={uid} name="head" d={HEAD} fill={M.bee.base}
          shade="M66 84 L90 84 L90 136 L60 136 C 74 122 76 100 66 84 Z" shadeFill={M.bee.lo} />
        <path d="M48 104 C 50 98 54 94 60 93" stroke={M.bee.hi} strokeWidth={4} strokeLinecap="round" fill="none" />
        <path d="M50 120 C 53 123 58 123 61 120" stroke={M.bee.lo} strokeWidth={1.6} fill="none" strokeLinecap="round" />
        <Eye cx={51} cy={108} rx={2.6} ry={3.4} />
        <Eye cx={66} cy={108} rx={3.8} ry={4.8} />
        <g className="wr-buzz" style={{ transformOrigin: "100px 90px" }}>
          <Part uid={uid} name="wing" d={WING_NEAR} fill={M.wing.base} />
          <path d="M106 90 C 118 74 132 60 146 52 M112 86 C 126 82 140 72 150 60" stroke={M.wing.line} strokeWidth={1.2} fill="none" />
        </g>
      </g>
    </>
  );
}

export const bee: AnimalArt = {
  Drawing,
  css: `
.wr-animal .wr-hover { animation: wr-a-hover 3.2s ease-in-out infinite; }
.wr-animal .wr-buzz { animation: wr-a-buzz 3.6s linear infinite; }
@keyframes wr-a-hover { 50% { transform: translateY(-3px); } }
@keyframes wr-a-buzz { 0%, 70%, 100% { transform: scaleY(1); } 72%, 76%, 80%, 84% { transform: scaleY(.55); } 74%, 78%, 82%, 86% { transform: scaleY(1); } }
`,
};
