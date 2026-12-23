import { MATERIALS as M } from "../surfaces";
import { Eye, Part, type AnimalArt } from "./kit";

/* ---------------------------------------------------------------------------
   The Otter: Flow, Steady, Holder (#158). Ported from the prototype's
   `animals.js`, to the kit's rules (`kit.tsx`).

   It floats on its back holding a shell, so its "ground" is water: a back plane
   behind it and a front plane over its lower half, which is what makes it sit IN
   the water rather than on top of it. The scene is drawn a little larger and
   higher than the other animals (the outer transform) so its body, not the water,
   fills the frame. The prototype left that group unclosed; it is closed here.

   Motion: it floats (`wr-float`, its breathing: the whole body bobs), blinks, and
   its signature act is two taps on the shell (`wr-tap`). The ripples narrow and
   widen with the float; they are the water, not a fourth loop of the animal's.
--------------------------------------------------------------------------- */

const WATER = "M10 180 C 36 152 204 152 230 180 C 204 208 36 208 10 180 Z";
const BODY = "M64 150 C 68 126 112 119 148 127 C 178 133 196 148 192 164 C 188 179 158 183 122 181 C 90 179 62 173 64 150 Z";
const CHEST = "M74 146 C 86 130 130 126 160 136 C 166 146 150 154 124 156 C 100 158 80 156 74 146 Z";
const HEAD = "M38 122 C 38 104 54 94 68 96 C 84 98 92 112 88 128 C 84 142 68 148 54 144 C 44 140 38 132 38 122 Z";
const FRONT = "M12 181 Q 34 172 56 179 T 100 178 T 146 179 T 190 178 T 229 181 C 204 208 36 208 12 181 Z";

function Drawing({ uid }: { uid: string }) {
  return (
    <g transform="translate(-8 -34) scale(1.07)">
      <path d={WATER} fill={M.water.back} />
      <g className="wr-float">
        <path d="M182 166 C 200 160 222 164 230 172 C 220 178 200 178 184 176 Z" fill={M.otter.lo} />
        <path d="M172 150 C 166 140 168 124 176 120 C 182 118 190 124 188 134 C 187 142 182 148 178 152 Z" fill={M.otter.lo} />
        <path d="M176 122 L178 138 M182 121 L181 138" stroke={M.dark} strokeWidth={1.2} opacity={0.5} />
        <path d="M186 158 C 182 146 186 132 194 130 C 201 129 206 136 203 144 C 200 151 194 156 190 160 Z" fill={M.otter.base} />
        <path d="M193 132 L193 147 M199 133 L197 148" stroke={M.dark} strokeWidth={1.2} opacity={0.5} />
        <Part uid={uid} name="obody" d={BODY} fill={M.otter.base} shade="M40 168 L240 160 L240 200 L40 200 Z" shadeFill={M.otter.lo} />
        <Part uid={uid} name="chest" d={CHEST} fill={M.otterFace.base} shade="M60 150 L240 146 L240 170 L60 170 Z" shadeFill={M.otterFace.lo} />
        <g transform="translate(64 122) scale(1.22) translate(-64 -122)">
          <Part uid={uid} name="ohead" d={HEAD} fill={M.otter.base}
            shade="M70 88 L100 88 L100 150 L64 150 C 80 132 82 108 70 88 Z" shadeFill={M.otter.lo} />
          <circle cx={45} cy={106} r={5} fill={M.otter.lo} />
          <circle cx={80} cy={101} r={5} fill={M.otter.lo} />
          <path d="M40 126 C 40 116 54 112 64 116 C 74 120 76 134 66 140 C 56 146 40 138 40 126 Z" fill={M.otterFace.base} />
          <path d="M44 118 C 46 112 52 110 56 112 C 58 116 52 120 46 120 Z" fill={M.dark} />
          <path d="M50 128 C 54 131 60 131 63 128" stroke={M.otterFace.lo} strokeWidth={1.6} fill="none" strokeLinecap="round" />
          <g fill={M.otterFace.lo}>
            <circle cx={58} cy={123} r={1} /><circle cx={62} cy={126} r={1} /><circle cx={56} cy={127} r={1} />
          </g>
          <Eye cx={56} cy={108} rx={2.8} ry={3.4} />
          <Eye cx={72} cy={110} rx={3.4} ry={4.2} />
        </g>
        <g className="wr-tap">
          <path d="M96 134 C 98 132 104 130 108 132" stroke={M.otter.base} strokeWidth={9} strokeLinecap="round" fill="none" />
          <path d="M128 134 C 126 131 122 130 118 131" stroke={M.otter.lo} strokeWidth={9} strokeLinecap="round" fill="none" />
          <path d="M98 134 L124 134 C 126 118 118 108 111 108 C 104 108 96 118 98 134 Z" fill={M.shell.base} />
          <path d="M111 134 L111 110 M104 134 L106 112 M118 134 L116 112 M99 132 L101 118 M123 132 L121 118" stroke={M.shell.line} strokeWidth={1.3} />
          <path d="M106 134 L116 134 L114 139 L108 139 Z" fill={M.shell.lo} />
          <ellipse cx={99} cy={133} rx={5.6} ry={5} fill={M.dark} />
          <ellipse cx={123} cy={133} rx={5.6} ry={5} fill={M.dark} />
        </g>
      </g>
      <path d={FRONT} fill={M.water.base} />
      <path d="M12 181 C 36 208 204 208 229 181 C 210 196 40 198 12 181 Z" fill={M.water.lo} />
      <g className="wr-ripple" stroke={M.water.ripple} strokeWidth={2} strokeLinecap="round" fill="none">
        <path d="M40 186 h18" /><path d="M150 190 h24" /><path d="M96 194 h12" /><path d="M196 184 h10" />
      </g>
    </g>
  );
}

export const otter: AnimalArt = {
  Drawing,
  css: `
.wr-animal .wr-float { animation: wr-a-float 4s ease-in-out infinite; }
.wr-animal .wr-tap { animation: wr-a-tap 3.4s cubic-bezier(.16,1,.3,1) infinite; }
.wr-animal .wr-ripple path { animation: wr-a-ripple 4s ease-in-out infinite; transform-box: fill-box; transform-origin: center; }
@keyframes wr-a-float { 50% { transform: translateY(2.5px); } }
@keyframes wr-a-tap { 0%, 72%, 100% { transform: translateY(0); } 76% { transform: translateY(2.5px); } 80% { transform: translateY(0); } 84% { transform: translateY(2.5px); } 88% { transform: translateY(0); } }
@keyframes wr-a-ripple { 50% { transform: scaleX(.6); opacity: .5; } }
`,
};
