import type { AnimalKey } from "@/lib/wrapped/personality";
import { beaver } from "./beaver";
import { egg } from "./egg";
import type { AnimalArt } from "./kit";
import { otter } from "./otter";

/* ---------------------------------------------------------------------------
   THE ANIMALS' REGISTRY (#158). Which drawing draws which animal, and the motion
   they all share.

   ADDING AN ANIMAL IS ONE FILE PLUS ONE LINE (#159). Draw it in `<animal>.tsx`
   with the kit (`kit.tsx`), export an `AnimalArt`, and add it to `ART` below. Its
   name, sentence and traits are already in the personality card's copy, and the
   snapshot already stores it, so nothing else changes. Until its line is here, the
   Egg's drawing stands in under the animal's own name.

   THE SHARED LOOPS live here: the breathing (`wr-breathe`) and the blink
   (`wr-eye`) every animal has. An animal's signature act is in its own file. All
   of it stops under `prefers-reduced-motion` and when the story is held
   (`style.ts`, `[data-held]`).
--------------------------------------------------------------------------- */

const ART: Partial<Record<AnimalKey, AnimalArt>> = {
  beaver,
  otter,
};

/** The drawing for an animal, or the Egg while its drawing has not landed; `null` asks for the Egg. */
export function artFor(animal: AnimalKey | null): { name: AnimalKey | "egg"; art: AnimalArt } {
  const art = animal ? ART[animal] : undefined;
  return art && animal ? { name: animal, art } : { name: "egg", art: egg };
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
