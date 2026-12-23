import { MATERIALS as M } from "../surfaces";
import { Eye, Ground, Part, type AnimalArt } from "./kit";

/* ---------------------------------------------------------------------------
   The Beaver: Keeper, Steady, Grower (#158). Ported from the prototype's
   `animals.js`, to the kit's rules (`kit.tsx`).

   It holds a cut stick with a leaf, and the stick is HELD: far arm, stick, near
   arm, paws, drawn in that order so the paws close over it rather than the stick
   floating in front of them.

   Motion: it breathes (`wr-breathe`, the whole body about the feet), blinks, and
   its signature act is a tail slap (`wr-slap`, a quick rotation about the tail's
   root and a small rebound).
--------------------------------------------------------------------------- */

const TAIL = "M138 198 C 158 186 206 182 224 192 C 235 199 226 213 198 216 C 172 219 150 214 138 208 Z";
const BODY = "M100 96 C 138 90 168 132 166 172 C 164 203 146 215 118 215 C 88 215 70 201 70 172 C 70 138 76 102 100 96 Z";
const BELLY = "M96 118 C 117 114 129 146 127 180 C 125 205 101 211 87 199 C 74 187 74 150 80 132 C 84 124 90 119 96 118 Z";
const HEAD = "M78 58 C 82 35 112 29 131 39 C 148 49 150 76 139 92 C 128 109 103 113 87 104 C 74 97 72 76 78 58 Z";
const MUZZLE = "M60 81 C 61 68 79 63 92 69 C 103 75 104 92 93 99 C 80 106 59 97 60 81 Z";

function Drawing({ uid }: { uid: string }) {
  return (
    <>
      <Ground cx={140} rx={86} />
      <g className="wr-slap" style={{ transformOrigin: "146px 204px" }}>
        <Part uid={uid} name="tail" d={TAIL} fill={M.tail.base} shade="M120 207 L240 194 L240 240 L120 240 Z" shadeFill={M.tail.lo} />
        <g clipPath={`url(#${uid}-tail)`} stroke={M.tail.line} strokeWidth={1.6} fill="none">
          {[160, 172, 184, 196, 208, 220].map((x) => <path key={x} d={`M${x} 180 l-14 40 M${x - 14} 180 l14 40`} />)}
        </g>
      </g>
      <g className="wr-breathe" style={{ transformOrigin: "118px 215px" }}>
        <ellipse cx={86} cy={211} rx={13} ry={5.5} fill={M.dark} />
        <Part uid={uid} name="body" d={BODY} fill={M.fur.base}
          shade="M126 88 L210 88 L210 225 L134 225 C 150 182 146 128 126 88 Z" shadeFill={M.fur.lo} />
        <path d="M86 112 C 80 124 76 140 75 156" stroke={M.fur.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.7} />
        <Part uid={uid} name="belly" d={BELLY} fill={M.belly.base}
          shade="M112 108 L145 108 L145 216 L108 216 C 121 180 121 140 112 108 Z" shadeFill={M.belly.lo} />
        <ellipse cx={129} cy={212} rx={15} ry={6} fill={M.dark} />
        <path d="M118 210 l-3 5 M126 210 l-1 6 M134 210 l1 6" stroke={M.pad} strokeWidth={1.4} />
        {/* far arm, stick, near arm, paws: the stick is held, not floating */}
        <path d="M98 112 C 92 120 88 128 86 136" stroke={M.fur.lo} strokeWidth={12} strokeLinecap="round" fill="none" />
        <g>
          <path d="M44 146 L158 124" stroke={M.stick.base} strokeWidth={10} strokeLinecap="round" />
          <path d="M46 150 L158 128.5" stroke={M.stick.lo} strokeWidth={3.5} strokeLinecap="round" />
          <ellipse cx={44} cy={146} rx={4.6} ry={5.2} fill={M.stick.cut} transform="rotate(-11 44 146)" />
          <ellipse cx={44} cy={146} rx={2} ry={2.4} fill="none" stroke={M.stick.lo} strokeWidth={1} transform="rotate(-11 44 146)" />
          <path d="M150 126 L166 108" stroke={M.stick.base} strokeWidth={4} strokeLinecap="round" />
          <path d="M166 108 C 172 96 186 94 190 98 C 186 108 174 112 166 108 Z" fill={M.leaf.base} />
          <path d="M166 108 C 176 104 184 100 190 98" stroke={M.leaf.lo} strokeWidth={1.2} fill="none" />
          <path d="M160 115 C 160 103 170 96 176 98 C 176 108 168 116 160 115 Z" fill={M.leaf.lo} />
        </g>
        <ellipse cx={85} cy={139} rx={7.5} ry={7} fill={M.dark} />
        <path d="M136 108 C 132 116 124 124 116 131" stroke={M.fur.base} strokeWidth={14} strokeLinecap="round" fill="none" />
        <ellipse cx={113} cy={133} rx={8.5} ry={7.5} fill={M.dark} />
        {/* head */}
        <circle cx={93} cy={40} r={6} fill={M.fur.lo} />
        <Part uid={uid} name="head" d={HEAD} fill={M.fur.base}
          shade="M118 26 L165 26 L165 118 L108 118 C 132 98 138 58 118 26 Z" shadeFill={M.fur.lo} />
        <path d="M88 46 C 94 38 104 34 114 34" stroke={M.fur.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.75} />
        <circle cx={132} cy={45} r={7.5} fill={M.fur.lo} />
        <circle cx={133} cy={46} r={3.6} fill={M.dark} />
        <Part uid={uid} name="muzzle" d={MUZZLE} fill={M.belly.hi}
          shade="M84 60 L112 60 L112 110 L80 110 C 92 94 92 74 84 60 Z" shadeFill={M.belly.base} />
        <path d="M71 96 L85 96 L84 109 Q 78 112 72 109 Z" fill={M.tooth.base} />
        <path d="M78 96 L78 110" stroke={M.tooth.lo} strokeWidth={1.4} />
        <path d="M57 76 C 57 69 66 67 71 70 C 75 73 72 80 65 81 C 60 81 57 79 57 76 Z" fill={M.dark} />
        <path d="M72 92 C 76 95 82 95 86 92" stroke={M.belly.lo} strokeWidth={1.6} fill="none" strokeLinecap="round" />
        <Eye cx={85} cy={62} rx={3} ry={3.8} />
        <Eye cx={109} cy={63} rx={4.2} ry={5.2} />
      </g>
    </>
  );
}

export const beaver: AnimalArt = {
  Drawing,
  css: `
.wr-animal .wr-slap { animation: wr-a-slap 4.2s cubic-bezier(.16,1,.3,1) infinite; }
@keyframes wr-a-slap { 0%, 70%, 100% { transform: rotate(0); } 76% { transform: rotate(-9deg); } 84% { transform: rotate(1.5deg); } }
`,
};
