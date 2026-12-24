import { MATERIALS as M } from "../surfaces";
import { Eye, Ground, Part, type AnimalArt } from "./kit";

/* ---------------------------------------------------------------------------
   The Fox: Flow, Seasonal, Grower (#159). Drawn to the kit's rules (`kit.tsx`),
   at the Beaver's scale: seated, head turned left in three-quarter view, the
   near eye the larger, the long snout leading.

   The brush wraps round its front feet and ends in a pale tip at the left, which
   is the fox's silhouette as much as the ears are. The tip is a second shape
   CLIPPED to the tail, the kit's own rule, so it can never stand off its end.

   Motion: it breathes (`wr-breathe`, about the feet), blinks, and its signature
   act is an ear twitch (`wr-twitch`): the near ear flicks back twice about its
   base, the way a fox listens.
--------------------------------------------------------------------------- */

const BODY = "M112 100 C 138 98 156 134 156 168 C 156 198 142 212 118 212 C 94 212 80 198 80 170 C 80 136 90 102 112 100 Z";
const BIB = "M98 100 C 114 102 122 124 118 150 C 114 170 102 178 92 170 C 84 160 84 130 88 116 C 90 108 94 101 98 100 Z";
const HAUNCH = "M128 160 C 150 152 168 170 164 192 C 160 210 136 214 124 206 C 114 198 114 168 128 160 Z";
const TAIL = "M142 186 C 172 172 216 180 216 200 C 216 216 186 221 140 220 C 108 219 80 218 66 210 C 54 203 56 190 66 186 C 76 183 84 190 92 196 C 108 204 128 198 142 186 Z";
const HEAD = "M90 56 C 100 40 126 38 140 50 C 152 62 150 84 140 96 C 130 106 112 110 98 104 L 60 96 C 52 94 50 86 56 82 L 82 70 C 84 64 86 60 90 56 Z";
const CHEEK = "M58 92 C 72 92 90 96 104 96 C 116 96 128 92 138 86 C 134 104 118 114 100 112 C 84 110 68 102 58 96 Z";
const EAR_NEAR = "M118 48 C 120 34 126 18 132 10 C 140 20 146 36 144 50 Z";
const EAR_FAR = "M92 54 C 92 40 94 28 98 18 C 106 28 112 38 112 46 Z";

function Drawing({ uid }: { uid: string }) {
  return (
    <>
      <Ground cx={136} rx={84} />
      <g className="wr-breathe" style={{ transformOrigin: "118px 212px" }}>
        <Part uid={uid} name="body" d={BODY} fill={M.fox.base}
          shade="M130 92 L200 92 L200 224 L136 224 C 152 184 150 128 130 92 Z" shadeFill={M.fox.lo} />
        <path d="M88 124 C 84 136 82 148 82 160" stroke={M.fox.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.7} />
        <Part uid={uid} name="haunch" d={HAUNCH} fill={M.fox.base}
          shade="M150 150 L180 150 L180 220 L134 220 C 156 202 160 176 150 150 Z" shadeFill={M.fox.lo} />
        {/* forelegs, from under the bib: the far one in shadow, both in dark socks */}
        <path d="M93 150 L93 202" stroke={M.fox.lo} strokeWidth={13} strokeLinecap="round" />
        <path d="M93 186 L93 204" stroke={M.sock} strokeWidth={13} strokeLinecap="round" />
        <path d="M109 144 L109 204" stroke={M.fox.base} strokeWidth={15} strokeLinecap="round" />
        <path d="M109 184 L109 205" stroke={M.sock} strokeWidth={15} strokeLinecap="round" />
        <Part uid={uid} name="bib" d={BIB} fill={M.foxWhite.base}
          shade="M110 96 L130 96 L130 180 L104 180 C 118 152 118 120 110 96 Z" shadeFill={M.foxWhite.lo} />
        {/* the brush, wrapped round the feet */}
        <Part uid={uid} name="tail" d={TAIL} fill={M.fox.base}
          shade="M40 214 L230 204 L230 230 L40 230 Z" shadeFill={M.fox.lo} />
        <path d="M40 176 C 64 180 80 188 92 196 L 86 232 L 40 232 Z" fill={M.foxWhite.base} clipPath={`url(#${uid}-tail)`} />
        <path d="M146 190 C 170 180 196 182 208 192" stroke={M.fox.hi} strokeWidth={4} strokeLinecap="round" fill="none" opacity={0.7} />
        {/* head */}
        <Part uid={uid} name="earfar" d={EAR_FAR} fill={M.fox.lo} />
        <path d="M97 46 C 97 38 98 32 100 27 C 104 34 106 40 106 46 Z" fill={M.sock} />
        <Part uid={uid} name="head" d={HEAD} fill={M.fox.base}
          shade="M124 36 L160 36 L160 112 L110 112 C 136 94 140 62 124 36 Z" shadeFill={M.fox.lo} />
        <path d="M96 56 C 102 48 110 44 120 43" stroke={M.fox.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.75} />
        <Part uid={uid} name="cheek" d={CHEEK} fill={M.foxWhite.base}
          shade="M118 84 L146 84 L146 116 L106 116 C 122 108 126 98 118 84 Z" shadeFill={M.foxWhite.lo} />
        <path d="M50 87 C 50 82 55 80 59 82 C 62 84 61 89 57 90 C 53 91 50 90 50 87 Z" fill={M.dark} />
        <path d="M60 95 C 68 98 76 99 84 99" stroke={M.foxWhite.lo} strokeWidth={1.6} fill="none" strokeLinecap="round" />
        <g className="wr-twitch" style={{ transformOrigin: "131px 48px" }}>
          <Part uid={uid} name="earnear" d={EAR_NEAR} fill={M.fox.base}
            shade="M132 6 L150 6 L150 54 L134 54 C 140 36 140 20 132 6 Z" shadeFill={M.fox.lo} />
          <path d="M124 46 C 125 36 128 26 132 20 C 136 28 138 38 138 46 Z" fill={M.sock} />
        </g>
        <Eye cx={93} cy={68} rx={2.6} ry={3.4} />
        <Eye cx={114} cy={68} rx={3.8} ry={4.8} />
      </g>
    </>
  );
}

export const fox: AnimalArt = {
  Drawing,
  css: `
.wr-animal .wr-twitch { animation: wr-a-twitch 4.4s cubic-bezier(.16,1,.3,1) infinite; }
@keyframes wr-a-twitch { 0%, 70%, 100% { transform: rotate(0); } 73% { transform: rotate(14deg); } 77% { transform: rotate(0); } 80% { transform: rotate(10deg); } 85% { transform: rotate(0); } }
`,
};
