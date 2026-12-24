import type { AnimalKey } from "@/lib/wrapped/personality";
import { beaver } from "./beaver";
import { bee } from "./bee";
import { camel } from "./camel";
import { dolphin } from "./dolphin";
import { egg } from "./egg";
import { fox } from "./fox";
import type { AnimalArt } from "./kit";
import { otter } from "./otter";
import { owl } from "./owl";
import { squirrel } from "./squirrel";

/* ---------------------------------------------------------------------------
   THE ANIMALS' REGISTRY (#158). Which drawing draws which animal, and the motion
   they all share.

   ALL EIGHT ARE DRAWN (#159), and `ART` is a full `Record` so the type says so: a
   ninth animal added to `AnimalKey` fails the build here until it has a drawing,
   rather than quietly playing the Egg under its name. An animal is one file drawn
   with the kit (`kit.tsx`), exporting an `AnimalArt`, plus its line below.

   THE SHARED LOOPS live here: the breathing (`wr-breathe`) and the blink
   (`wr-eye`) every animal has. An animal's signature act is in its own file. All
   of it stops under `prefers-reduced-motion` and when the story is held
   (`style.ts`, `[data-held]`).
--------------------------------------------------------------------------- */

const ART: Record<AnimalKey, AnimalArt> = {
  beaver,
  otter,
  /* --- #159 --- */
  squirrel,
  owl,
  camel,
  bee,
  fox,
  dolphin,
  /* --- end #159 --- */
};

/** The drawing for an animal; `null`, a year that could not be told, asks for the Egg. */
export function artFor(animal: AnimalKey | null): { name: AnimalKey | "egg"; art: AnimalArt } {
  return animal ? { name: animal, art: ART[animal] } : { name: "egg", art: egg };
}

export const animalCss = `
.wr-animal { display: block; width: 100%; height: 100%; overflow: visible; }
.wr-animal .wr-breathe { animation: wr-a-breathe 3.6s ease-in-out infinite; }
.wr-animal .wr-eye { animation: wr-a-blink 4.8s infinite; }
@keyframes wr-a-breathe { 50% { transform: scaleY(1.014); } }
@keyframes wr-a-blink { 0%, 94%, 100% { transform: scaleY(1); } 97% { transform: scaleY(.1); } }
${[egg, ...Object.values(ART)].map((a) => a.css).join("")}
@media (prefers-reduced-motion: reduce) {
  .wr-animal, .wr-animal * { animation: none !important; }
}
`;
