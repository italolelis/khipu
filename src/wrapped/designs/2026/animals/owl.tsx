import { MATERIALS as M } from "../surfaces";
import { Eye, Ground, Part, type AnimalArt } from "./kit";

/* ---------------------------------------------------------------------------
   The Owl: Keeper, Seasonal, Grower (#159). Drawn to the kit's rules
   (`kit.tsx`): a barn owl, buff above and pale below, with the heart-shaped face
   turned left in three-quarter view so the near half of the disc is the wider.

   An owl does not stand on open ground, so it perches on a log that does: the log
   lies on the kit's ground shadow with its cut end towards the light, and the owl's
   talons close over its top edge.

   Motion: it breathes (`wr-breathe`, about the talons), blinks, and its signature
   act is the head tilt (`wr-turn`): the head turns about the neck, holds a beat as
   if listening, and turns back. The body stays where it is, which is what sells it.
--------------------------------------------------------------------------- */

const LOG = "M64 186 L178 186 C 188 186 194 193 194 201 C 194 209 188 216 178 216 L64 216 Z";
const BODY = "M118 82 C 152 82 170 116 168 150 C 166 178 148 194 118 194 C 90 194 70 178 70 150 C 70 116 86 82 118 82 Z";
const CHEST = "M92 114 C 108 106 126 118 128 144 C 130 168 120 186 106 188 C 92 188 82 174 82 154 C 82 136 86 120 92 114 Z";
const WING = "M128 102 C 156 102 170 134 166 166 C 163 184 152 194 136 194 C 142 162 140 128 128 102 Z";
const HEAD = "M70 72 C 70 44 94 30 118 30 C 144 30 162 48 160 76 C 158 102 140 118 116 118 C 90 118 70 100 70 72 Z";
const FACE = "M78 70 C 78 52 92 46 102 54 C 110 44 128 42 134 58 C 142 78 130 104 106 112 C 88 106 78 90 78 70 Z";

function Drawing({ uid }: { uid: string }) {
  return (
    <>
      <Ground cx={128} rx={78} />
      <Part uid={uid} name="log" d={LOG} fill={M.log.base} shade="M40 204 L220 200 L220 230 L40 230 Z" shadeFill={M.log.lo} />
      <g clipPath={`url(#${uid}-log)`} stroke={M.log.lo} strokeWidth={1.6} strokeLinecap="round" fill="none">
        <path d="M84 192 h34 M132 196 h28 M96 208 h40 M150 210 h22" />
      </g>
      <path d="M70 189 L174 189" stroke={M.log.hi} strokeWidth={3} strokeLinecap="round" />
      <ellipse cx={64} cy={201} rx={10} ry={15} fill={M.log.cut} />
      <ellipse cx={64} cy={201} rx={6} ry={9.5} fill="none" stroke={M.log.ring} strokeWidth={1.3} />
      <ellipse cx={64} cy={201} rx={2.4} ry={4} fill="none" stroke={M.log.ring} strokeWidth={1.3} />
      <g className="wr-breathe" style={{ transformOrigin: "118px 190px" }}>
        <Part uid={uid} name="body" d={BODY} fill={M.owl.base}
          shade="M134 76 L200 76 L200 200 L140 200 C 156 160 152 112 134 76 Z" shadeFill={M.owl.lo} />
        <Part uid={uid} name="chest" d={CHEST} fill={M.owlFace.base}
          shade="M114 104 L140 104 L140 196 L108 196 C 122 166 124 132 114 104 Z" shadeFill={M.owlFace.lo} />
        <g fill={M.owl.lo}>
          <circle cx={94} cy={136} r={1.5} /><circle cx={108} cy={130} r={1.5} /><circle cx={100} cy={152} r={1.5} />
          <circle cx={116} cy={150} r={1.5} /><circle cx={90} cy={168} r={1.5} /><circle cx={108} cy={172} r={1.5} />
        </g>
        <Part uid={uid} name="wing" d={WING} fill={M.owl.base}
          shade="M150 96 L190 96 L190 200 L148 200 C 160 166 160 128 150 96 Z" shadeFill={M.owl.lo} />
        <g clipPath={`url(#${uid}-wing)`} stroke={M.owl.hi} strokeWidth={1.6} strokeLinecap="round" fill="none">
          <path d="M136 128 q 8 6 18 2 M140 146 q 9 6 20 2 M142 164 q 9 6 20 2 M140 180 q 8 5 18 2" />
        </g>
        {/* toes over the log's top edge, talons curling down its face */}
        {[96, 124].map((x) => (
          <g key={x}>
            <path d={`M${x - 8} 190 h16`} stroke={M.owlFace.lo} strokeWidth={6} strokeLinecap="round" />
            <path d={`M${x - 9} 191 q -2 5 1 8 M${x} 192 q -1 5 1 8 M${x + 9} 191 q 1 5 -1 8`} stroke={M.dark} strokeWidth={2} strokeLinecap="round" fill="none" />
          </g>
        ))}
        {/* the head, which tilts on its own */}
        <g className="wr-turn" style={{ transformOrigin: "116px 116px" }}>
          <Part uid={uid} name="head" d={HEAD} fill={M.owl.base}
            shade="M128 24 L170 24 L170 124 L116 124 C 146 104 150 58 128 24 Z" shadeFill={M.owl.lo} />
          <path d="M80 56 C 86 44 98 36 110 34" stroke={M.owl.hi} strokeWidth={5} strokeLinecap="round" fill="none" opacity={0.75} />
          <Part uid={uid} name="face" d={FACE} fill={M.owlFace.hi}
            shade="M116 40 L150 40 L150 116 L104 116 C 128 98 132 66 116 40 Z" shadeFill={M.owlFace.base} />
          <path d={FACE} fill="none" stroke={M.owl.lo} strokeWidth={2.4} strokeLinejoin="round" />
          <path d="M102 56 L104 76" stroke={M.owlFace.lo} strokeWidth={2} strokeLinecap="round" />
          <path d="M101 78 C 103 76 107 76 109 78 L 105 92 Z" fill={M.owl.lo} />
          <Eye cx={91} cy={72} rx={4.4} ry={5.4} />
          <Eye cx={118} cy={72} rx={5.6} ry={6.8} />
        </g>
      </g>
    </>
  );
}

export const owl: AnimalArt = {
  Drawing,
  css: `
.wr-animal .wr-turn { animation: wr-a-turn 5.6s cubic-bezier(.16,1,.3,1) infinite; }
@keyframes wr-a-turn { 0%, 58%, 100% { transform: rotate(0); } 64%, 80% { transform: rotate(-12deg); } 88% { transform: rotate(1.5deg); } 93% { transform: rotate(0); } }
`,
};
