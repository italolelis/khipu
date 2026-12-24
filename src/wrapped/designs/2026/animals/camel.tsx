import { MATERIALS as M } from "../surfaces";
import { Eye, Ground, Part, type AnimalArt } from "./kit";

/* ---------------------------------------------------------------------------
   The Camel: Keeper, Seasonal, Holder (#159). Drawn to the kit's rules
   (`kit.tsx`): a one-humped camel couched on the ground, legs folded under, the
   long neck carrying the head up and to the left in three-quarter view.

   COUCHED, NOT STANDING. A standing camel on the 240 canvas is all legs and a
   small body; folded down it is the hump and the head, which is the animal, at
   the Beaver's scale. The hump is the reserve it carries, which is the Keeper.
   It wears a woven blanket in the frame's terracotta and gold, so it belongs to
   the frame it sits in.

   Motion: it breathes (`wr-breathe`, about its folded knees), blinks, and its
   signature act is chewing (`wr-chew`): the lower jaw works sideways three
   times and rests.
--------------------------------------------------------------------------- */

const BODY = "M76 186 C 72 156 92 134 116 128 C 124 100 136 80 152 80 C 170 80 182 104 190 128 C 208 136 218 160 214 184 C 210 206 190 212 146 212 C 106 212 80 208 76 186 Z";
const NECK = "M84 166 C 72 150 60 124 48 96 C 46 88 50 80 60 80 L 78 76 C 84 100 98 122 116 136 Z";
const HEAD = "M44 64 C 52 50 74 46 88 54 C 96 60 96 72 88 78 C 80 84 66 84 56 88 L 36 92 C 26 92 20 84 26 78 C 30 72 38 68 44 64 Z";
const JAW = "M30 90 C 40 90 56 88 66 86 C 64 96 52 102 40 102 C 32 102 28 96 30 90 Z";
const HAUNCH = "M164 166 C 186 160 208 176 204 196 C 200 212 172 214 160 206 C 150 198 150 172 164 166 Z";
const BLANKET = "M112 146 C 126 124 170 114 198 138 L 202 178 C 176 186 134 186 114 180 Z";

function Drawing({ uid }: { uid: string }) {
  return (
    <>
      <Ground cx={126} rx={92} />
      <g className="wr-breathe" style={{ transformOrigin: "140px 212px" }}>
        <path d="M212 156 C 220 166 222 180 218 190" stroke={M.camel.lo} strokeWidth={4} strokeLinecap="round" fill="none" />
        <path d="M218 186 C 222 192 220 200 216 202 C 212 198 212 190 218 186 Z" fill={M.dark} />
        {/* the neck, behind the body so the chest closes over its base */}
        <Part uid={uid} name="neck" d={NECK} fill={M.camel.base}
          shade="M70 70 L120 70 L120 140 L100 140 C 86 120 76 98 70 70 Z" shadeFill={M.camel.lo} />
        <path d="M58 92 C 64 112 72 130 82 146" stroke={M.camel.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.7} />
        <Part uid={uid} name="body" d={BODY} fill={M.camel.base}
          shade="M168 70 L230 70 L230 222 L156 222 C 190 196 196 130 168 70 Z" shadeFill={M.camel.lo} />
        <path d="M130 106 C 136 94 144 86 152 84" stroke={M.camel.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.7} />
        <g clipPath={`url(#${uid}-body)`}>
          <Part uid={uid} name="blanket" d={BLANKET} fill={M.blanket.base}
            shade="M172 110 L220 110 L220 190 L176 190 C 184 166 182 134 172 110 Z" shadeFill={M.blanket.lo} />
          <g clipPath={`url(#${uid}-blanket)`} fill={M.blanket.step}>
            <path d="M100 168 C 140 172 180 168 210 160 L 210 166 C 180 174 140 178 100 174 Z" />
            {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <path key={i} d={`M${114 + i * 10} ${167 - i * 0.9} l5 -6 l5 6 Z`} />
            ))}
          </g>
          <path d="M112 146 C 126 124 170 114 198 138" stroke={M.blanket.lo} strokeWidth={2} fill="none" />
        </g>
        <Part uid={uid} name="haunch" d={HAUNCH} fill={M.camel.base}
          shade="M186 160 L216 160 L216 216 L172 216 C 194 200 196 180 186 160 Z" shadeFill={M.camel.lo} />
        <ellipse cx={176} cy={208} rx={14} ry={4.5} fill={M.camel.lo} />
        <path d="M70 200 C 70 190 92 188 106 194 C 112 202 106 212 92 212 L 74 212 C 68 210 68 204 70 200 Z" fill={M.camel.lo} />
        <ellipse cx={88} cy={209} rx={12} ry={4} fill={M.dark} opacity={0.55} />
        {/* the head */}
        <path d="M86 52 C 86 44 92 40 96 42 C 98 48 96 54 90 56 Z" fill={M.camel.lo} />
        <g className="wr-chew" style={{ transformOrigin: "48px 94px" }}>
          <path d={JAW} fill={M.camel.lo} />
        </g>
        <Part uid={uid} name="head" d={HEAD} fill={M.camel.base}
          shade="M70 40 L100 40 L100 92 L60 92 C 80 80 82 60 70 40 Z" shadeFill={M.camel.lo} />
        <path d="M46 62 C 54 54 64 50 74 50" stroke={M.camel.hi} strokeWidth={4.5} strokeLinecap="round" fill="none" opacity={0.75} />
        <path d="M27 78 L 33 75" stroke={M.dark} strokeWidth={1.8} strokeLinecap="round" fill="none" />
        <path d="M30 89 C 36 90 44 89 50 87" stroke={M.camel.lo} strokeWidth={1.6} strokeLinecap="round" fill="none" />
        <Eye cx={55} cy={63} rx={2.4} ry={3} />
        <Eye cx={72} cy={63} rx={3.6} ry={4.4} />
        <path d="M66 58 C 70 55 76 55 79 58" stroke={M.camel.lo} strokeWidth={2.2} strokeLinecap="round" fill="none" />
      </g>
    </>
  );
}

export const camel: AnimalArt = {
  Drawing,
  css: `
.wr-animal .wr-chew { animation: wr-a-chew 4.6s ease-in-out infinite; }
@keyframes wr-a-chew { 0%, 62%, 100% { transform: translate(0, 0); } 66%, 74%, 82% { transform: translate(-2.5px, 1px); } 70%, 78%, 86% { transform: translate(0, 0); } }
`,
};
