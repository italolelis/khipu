import { MATERIALS as M } from "../surfaces";
import { Eye, Ground, Part, type AnimalArt } from "./kit";

/* ---------------------------------------------------------------------------
   The Squirrel: Keeper, Steady, Holder (#159). Drawn to the kit's rules
   (`kit.tsx`), at the Beaver's scale: the same seated pear of a body, the head
   turned left in three-quarter view, the near eye the larger.

   It sits up holding an acorn to its chest, the store it keeps, and the tail is
   the silhouette: a plume rising behind its back and curling over at the top. The
   acorn is HELD the way the Beaver's stick is: far arm, acorn, near arm, paws.

   Motion: it breathes (`wr-breathe`, about the feet), blinks, and its signature
   act is a tail flick (`wr-flick`): a quick lean back of the plume about its root
   and a small rebound, the way a squirrel signals.
--------------------------------------------------------------------------- */

const TAIL = "M136 204 C 178 210 214 184 212 144 C 210 116 192 104 194 80 C 196 60 214 56 222 42 C 228 30 214 18 196 22 C 178 26 170 36 166 50 C 158 74 174 96 176 120 C 178 150 162 176 134 190 Z";
const BODY = "M114 104 C 142 102 160 138 158 172 C 156 202 142 214 116 214 C 90 214 78 200 80 172 C 82 138 90 106 114 104 Z";
const BELLY = "M104 120 C 122 118 132 146 130 178 C 128 204 106 210 94 198 C 84 186 84 152 90 134 C 94 125 98 121 104 120 Z";
const HAUNCH = "M124 168 C 144 160 164 176 160 196 C 156 212 134 216 122 208 C 112 200 110 176 124 168 Z";
const HEAD = "M80 64 C 82 44 104 34 124 40 C 142 46 148 72 140 90 C 132 106 108 112 92 104 C 80 98 78 80 80 64 Z";
const SNOUT = "M62 84 C 62 74 76 68 88 72 C 98 76 100 92 92 98 C 82 104 62 96 62 84 Z";
const EAR_NEAR = "M114 46 C 112 32 118 18 126 10 C 134 20 138 34 134 48 Z";
const EAR_FAR = "M88 50 C 84 40 86 28 92 20 C 100 28 104 40 102 50 Z";
const ACORN = "M86 134 C 98 132 106 142 104 154 C 102 164 94 168 88 166 C 80 164 76 154 78 146 C 79 139 82 135 86 134 Z";

function Drawing({ uid }: { uid: string }) {
  return (
    <>
      <Ground cx={136} rx={80} />
      <g className="wr-flick" style={{ transformOrigin: "140px 200px" }}>
        <Part uid={uid} name="tail" d={TAIL} fill={M.squirrel.base}
          shade="M192 10 L240 10 L240 226 L150 226 C 200 196 214 140 196 96 C 188 70 196 40 192 10 Z" shadeFill={M.squirrel.lo} />
        <path d="M172 62 C 168 82 180 102 182 124" stroke={M.squirrel.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.7} />
      </g>
      <g className="wr-breathe" style={{ transformOrigin: "116px 214px" }}>
        <ellipse cx={88} cy={211} rx={11} ry={4.5} fill={M.squirrel.lo} />
        <Part uid={uid} name="body" d={BODY} fill={M.squirrel.base}
          shade="M132 96 L200 96 L200 224 L138 224 C 152 184 150 130 132 96 Z" shadeFill={M.squirrel.lo} />
        <Part uid={uid} name="belly" d={BELLY} fill={M.squirrelBelly.base}
          shade="M116 112 L146 112 L146 214 L110 214 C 122 180 124 142 116 112 Z" shadeFill={M.squirrelBelly.lo} />
        <Part uid={uid} name="haunch" d={HAUNCH} fill={M.squirrel.base}
          shade="M146 156 L176 156 L176 220 L132 220 C 154 204 158 180 146 156 Z" shadeFill={M.squirrel.lo} />
        <path d="M100 210 C 110 204 132 206 142 212 C 142 217 106 218 100 214 Z" fill={M.squirrel.lo} />
        {/* far arm, acorn, near arm, paws: the acorn is held, not floating */}
        <path d="M100 118 C 94 124 90 132 88 140" stroke={M.squirrel.lo} strokeWidth={10} strokeLinecap="round" fill="none" />
        <Part uid={uid} name="acorn" d={ACORN} fill={M.acorn.base}
          shade="M96 128 L112 128 L112 172 L90 172 C 100 160 102 144 96 128 Z" shadeFill={M.acorn.lo} />
        <path d="M84 144 C 84 140 86 138 89 137" stroke={M.acorn.hi} strokeWidth={2.4} strokeLinecap="round" fill="none" />
        <path d="M77 140 C 78 130 88 126 96 127 C 104 128 108 134 106 140 C 98 144 84 144 77 140 Z" fill={M.acornCap.base} />
        <path d="M80 136 L104 136 M84 131 L100 140 M98 129 L86 141" stroke={M.acornCap.line} strokeWidth={1.1} />
        <path d="M92 127 L94 120" stroke={M.acornCap.lo} strokeWidth={2.4} strokeLinecap="round" />
        <ellipse cx={84} cy={150} rx={6} ry={5.5} fill={M.dark} />
        <path d="M132 112 C 126 122 118 132 108 140" stroke={M.squirrel.base} strokeWidth={12} strokeLinecap="round" fill="none" />
        <ellipse cx={104} cy={146} rx={7} ry={6} fill={M.dark} />
        {/* head */}
        <path d={EAR_FAR} fill={M.squirrel.lo} />
        <Part uid={uid} name="head" d={HEAD} fill={M.squirrel.base}
          shade="M116 30 L160 30 L160 116 L104 116 C 130 96 136 60 116 30 Z" shadeFill={M.squirrel.lo} />
        <path d="M88 54 C 94 46 102 42 112 41" stroke={M.squirrel.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.75} />
        <Part uid={uid} name="ear" d={EAR_NEAR} fill={M.squirrel.base}
          shade="M126 6 L144 6 L144 52 L128 52 C 134 36 134 20 126 6 Z" shadeFill={M.squirrel.lo} />
        <path d="M120 42 C 120 32 123 24 126 18" stroke={M.squirrel.lo} strokeWidth={3} strokeLinecap="round" fill="none" />
        {/* the ear's dark tip and its tuft */}
        <path d="M110 0 L144 0 L144 20 L110 24 Z" fill={M.squirrel.lo} clipPath={`url(#${uid}-ear)`} />
        <path d="M123 14 C 121 8 123 3 127 0 C 130 4 132 9 130 15 Z" fill={M.squirrel.lo} />
        <Part uid={uid} name="snout" d={SNOUT} fill={M.squirrelBelly.hi}
          shade="M86 66 L106 66 L106 106 L82 106 C 94 92 94 78 86 66 Z" shadeFill={M.squirrelBelly.base} />
        <path d="M59 80 C 59 76 64 75 67 77 C 69 79 67 83 63 83 C 60 83 59 82 59 80 Z" fill={M.dark} />
        <path d="M68 92 C 72 95 78 95 82 92" stroke={M.squirrelBelly.lo} strokeWidth={1.6} fill="none" strokeLinecap="round" />
        <circle cx={108} cy={66} r={8} fill={M.squirrelBelly.hi} />
        <Eye cx={86} cy={66} rx={2.8} ry={3.6} />
        <Eye cx={108} cy={66} rx={4.2} ry={5.2} />
      </g>
    </>
  );
}

export const squirrel: AnimalArt = {
  Drawing,
  css: `
.wr-animal .wr-flick { animation: wr-a-flick 3.8s cubic-bezier(.16,1,.3,1) infinite; }
@keyframes wr-a-flick { 0%, 66%, 100% { transform: rotate(0); } 71% { transform: rotate(7deg); } 77% { transform: rotate(-2deg); } 83% { transform: rotate(4deg); } 90% { transform: rotate(0); } }
`,
};
