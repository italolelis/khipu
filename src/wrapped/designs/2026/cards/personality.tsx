import type { CSSProperties } from "react";
import type { Figure } from "@/lib/wrapped/facts";
import {
  GROWER_SHARE, KEEPER_RATE, STEADY_CHANGE,
  type AnimalKey, type PersonalityMeasure, type Trait,
} from "@/lib/wrapped/personality";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { percent } from "../copy";
import { artFor } from "../animals";
import { AnimalSvg, WeaveFrame } from "../animals/kit";

/* ---------------------------------------------------------------------------
   Card 9: the money personality, the reveal (#158, proposal § 8 and § 10).

   THE REVEAL IS CSS. "Your money personality is…" holds for about 1.5 seconds,
   then the animal rises in. Its resting style is HIDDEN and the keyframes show it
   and take it away, so a reader with reduced motion (`animation: none`) gets the
   animal at once and never a line stuck over it. The screen-reader list says the
   whole sentence, so nothing depends on the timing.

   EVERY ANIMAL IS A COMPLIMENT, and its sentence is built from its three traits,
   so the six animals #159 draws already have their words here: that ticket adds a
   drawing, never copy. The traits are facts about the year ("you save a lot"),
   not judgements about the reader.

   THE EGG SAYS WHICH MEASURE WAS MISSING, on its face, in plain words. Each
   withheld measure's own reason is behind "How we know". The Egg shows no traits:
   a Keeper badge on a year with no Steady/Seasonal reading would be two thirds of
   an answer presented as one.

   THE MEASURES ARE THE YEAR'S OWN, against published yardsticks, never against
   other readers, and "How we know" names each source.
--------------------------------------------------------------------------- */

const at = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;

export const NAMES: Record<AnimalKey, string> = {
  beaver: "Beaver", squirrel: "Squirrel", owl: "Owl", camel: "Camel",
  bee: "Bee", otter: "Otter", fox: "Fox", dolphin: "Dolphin",
};

export const TRAIT_NAMES: Record<Trait, string> = {
  keeper: "Keeper", flow: "Flow", steady: "Steady", seasonal: "Seasonal", grower: "Grower", holder: "Holder",
};

const TRAIT_WORDS: Record<Trait, string> = {
  keeper: "You save a lot",
  flow: "You save a little",
  steady: "spend evenly",
  seasonal: "spend more in some months than others",
  grower: "invest most of your savings",
  holder: "keep most of your savings in cash",
};

const sentenceOf = (t: readonly [Trait, Trait, Trait]) =>
  `${TRAIT_WORDS[t[0]]}, ${TRAIT_WORDS[t[1]]} and ${TRAIT_WORDS[t[2]]}`;

/** What the Egg says on its face for each measure it could not take. */
const MISSING: Record<PersonalityMeasure, (year: number) => string> = {
  savingsRate: (year) => `There is no savings rate for ${year}`,
  spendChange: () => "There is no measure of how much your spending changed from month to month",
  investedShare: () => "Nothing was left after spending, so there is no share of it you invested",
};

const RULE = {
  savings: "the 50/30/20 rule",
  change: "a typical household's spending moves about 29% from month to month (JPMorgan Chase Institute)",
  share: "ECB household financial flows, 2025",
};

/** "How we know": one sentence per measure, its yardstick named, and the trait it gives when there is an animal. */
function howLines(year: number, p: { savingsRate: Figure; spendChange: Figure; investedShare: Figure }, egg: boolean): string[] {
  const lines: string[] = [];
  const s = p.savingsRate, c = p.spendChange, i = p.investedShare;

  if (s.kind === "withheld") lines.push(`There is no savings rate for ${year}: ${s.reason}.`);
  else {
    const keeper = s.value >= KEEPER_RATE;
    lines.push(`You saved ${percent(s.value)} of your income. ` + (egg
      ? `Saving ${KEEPER_RATE}% or more is the line ${RULE.savings} draws.`
      : `Saving ${KEEPER_RATE}% or more makes you a Keeper and less makes you Flow, after ${RULE.savings}. You are ${keeper ? "a Keeper" : "Flow"}.`));
  }

  if (c.kind === "withheld") lines.push(`There is no measure of how much your spending changed from month to month: ${c.reason}.`);
  else {
    const steady = c.value < STEADY_CHANGE;
    lines.push(`From one whole month to the next, your spending moved ${percent(c.value)} (the median change). `
      + `For comparison, ${RULE.change}.` + (egg ? "" : ` Under ${STEADY_CHANGE}% makes you Steady, ${STEADY_CHANGE}% or more Seasonal. You are ${steady ? "Steady" : "Seasonal"}.`));
  }

  if (i.kind === "withheld") lines.push(`There is no share of your savings invested: ${i.reason}.`);
  else {
    const grower = i.value >= GROWER_SHARE;
    const what = i.value > 100 ? "You invested more than was left after spending."
      : grower || egg ? `You invested ${percent(i.value)} of what was left after spending.`
      : `${percent(100 - i.value)} of what was left after spending stayed in cash.`;
    lines.push(`${what} ` + (egg
      ? `Half is the line, after ${RULE.share}.`
      : `Investing half or more makes you a Grower and less a Holder, after ${RULE.share}. You are ${grower ? "a Grower" : "a Holder"}.`));
  }

  lines.push("Each measure is set against published research, not against other people.");
  return lines;
}

export const personality: CardBuilder = ({ year, facts }) => {
  const p = facts.personality;
  if (!p) return null;
  const s = SURFACES.ink;
  const r = p.result;
  const animal = r.kind === "animal" ? r.animal : null;
  const { name: artName, art } = artFor(animal);

  const name = animal ? `The ${NAMES[animal]}` : "The Egg";
  const traits = r.kind === "animal" ? r.traits.map((t) => TRAIT_NAMES[t]) : [];
  const line = r.kind === "animal" ? sentenceOf(r.traits) : "Not enough of the year to tell yet";
  const missing = r.kind === "egg" ? r.missing.map((m) => MISSING[m](year)) : [];

  return {
    id: "personality",
    title: "Your money personality",
    /* --- #160 --- */ shareable: true, /* --- end #160 --- */
    surface: s,
    dwell: 12000,
    body: (
      <div className="wr-personality">
        <p className="wr-reveal" aria-hidden="true">Your money personality is…</p>
        <div className="wr-revealed wr-portrait">
          <WeaveFrame><AnimalSvg name={artName} art={art} /></WeaveFrame>
        </div>
        <h2 className="wr-revealed" style={at(0.2)}>{name}</h2>
        <p className="wr-lede wr-revealed" style={at(0.3)}>{line}.</p>
        {missing.map((m, i) => <p key={m} className="wr-small wr-revealed" style={at(0.4 + i * 0.05)}>{m}.</p>)}
        {traits.length ? (
          <ul className="wr-traits wr-revealed" style={at(0.45)}>
            {traits.map((t) => <li key={t}>{t}</li>)}
          </ul>
        ) : null}
      </div>
    ),
    srList: animal
      ? [`Your money personality is the ${NAMES[animal]}`, `${traits[0]}, ${traits[1]} and ${traits[2]}`, line]
      : ["Your money personality is not ready yet", line, ...missing],
    how: howLines(year, p, r.kind === "egg").join(" "),
  };
};
