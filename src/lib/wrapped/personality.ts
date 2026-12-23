/* ---------------------------------------------------------------------------
   THE MONEY PERSONALITY (#158, docs/research/wrapped-proposal.md § 8).

   THREE AXES, EACH AGAINST A PUBLISHED YARDSTICK, never against other readers, so
   it works on an instance with one reader and says the same thing about the same
   year on any instance:

     Keeper / Flow      the savings rate (ADR-0028)        ≥ 20%   the 50/30/20 rule
     Steady / Seasonal  median month-to-month spend change  < 29%   JPMorgan Chase Institute
     Grower / Holder    invested ÷ (invested + Left over)   ≥ 50%   ECB household flows

   THE PERSONALITY ADDS NO FIGURE OF ITS OWN. The savings rate is the money card's
   (Cashflow's, ADR-0028); "Left over" is the glossary's (money in − spent −
   invested), so invested + Left over is money in − spent. The spend change is the
   one new reading, and it is a median over the same whole months the money card
   names.

   AN AXIS THAT CANNOT BE MEASURED IS NOT GUESSED. Any withheld axis gives the Egg,
   which names every measure that was missing: a reader told "you are a Dolphin" on
   two months of data would act on a personality the year never showed. The Egg is
   a state, not a ninth animal.

   PURE: it reads what `computeFacts` already summed, so it can be tested on its own
   and cannot drift from the money card's totals.
--------------------------------------------------------------------------- */
import type { Figure } from "./facts";

/*
   CONSTANTS, NOT PREFERENCES, against AGENTS.md's "thresholds are defaults, not laws".
   These three are the 2026 design's published yardsticks, frozen with it (ADR-0042):
   "a Keeper saves 20% or more" is printed on the card and in How we know, and a
   2026 story has to read the same years later. A threshold a reader could move
   would turn a Beaver into an Otter after the snapshot froze it, and make two
   readers' animals mean different things. A later year that wants other lines
   ships them with its own design.
*/
/** The 50/30/20 rule: 20% of income to savings (Warren and Tyagi, All Your Worth, 2005). */
export const KEEPER_RATE = 20;
/** JPMorgan Chase Institute: a typical household's spending moves about 29% month to month. */
export const STEADY_CHANGE = 29;
/** ECB household financial flows, 2025: euro-area households put more into deposits than funds; half is the line. */
export const GROWER_SHARE = 50;
/** Three month-to-month changes are the fewest a median of them can be read from. */
export const MIN_CHANGES = 3;

/**
 * Says exactly what `spendChangeOf` counts. It once said "fewer than four whole months
 * of spending in a row", which a January-to-April with an empty February has, and
 * which three pairs of months scattered over the year (measured) do not.
 */
export const TOO_FEW_CHANGES =
  "fewer than three whole months can be compared with a whole month before them that had spending, so there is no month-to-month change to measure";
export const NOTHING_KEPT =
  "nothing was left after spending, so there is no share of it to invest";

export type Trait = "keeper" | "flow" | "steady" | "seasonal" | "grower" | "holder";
export type AnimalKey = "beaver" | "squirrel" | "owl" | "camel" | "bee" | "otter" | "fox" | "dolphin";
export type PersonalityMeasure = "savingsRate" | "spendChange" | "investedShare";

export type Personality = {
  /** Keeper / Flow: the money card's savings rate, a percentage. */
  savingsRate: Figure;
  /** Steady / Seasonal: the median month-to-month change in spending, a percentage. */
  spendChange: Figure;
  /** Grower / Holder: invested as a percentage of what was left after spending. */
  investedShare: Figure;
  result:
    | { kind: "animal"; animal: AnimalKey; traits: [Trait, Trait, Trait] }
    | { kind: "egg"; missing: PersonalityMeasure[] };
};

/** Keeper or Flow, Steady or Seasonal, Grower or Holder → the animal (proposal § 8's grid). */
const GRID: Record<string, AnimalKey> = {
  "keeper steady grower": "beaver", "keeper steady holder": "squirrel",
  "keeper seasonal grower": "owl", "keeper seasonal holder": "camel",
  "flow steady grower": "bee", "flow steady holder": "otter",
  "flow seasonal grower": "fox", "flow seasonal holder": "dolphin",
};

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

const nextMonth = (month: string): string => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};

/**
 * The median month-to-month change in spending, over whole months only.
 *
 * ONLY CALENDAR-ADJACENT MONTHS ARE COMPARED. A month with no rows is absent, not
 * zero, and comparing March with June across it would call a gap in the data a
 * change in spending. A month after one with no spending has nothing to divide by
 * and is skipped for the same reason.
 */
export function spendChangeOf(months: { month: string; spent: number }[]): Figure {
  const sorted = [...months].sort((a, b) => a.month.localeCompare(b.month));
  const changes: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!, cur = sorted[i]!;
    if (nextMonth(prev.month) !== cur.month || !(prev.spent > 0)) continue;
    changes.push((Math.abs(cur.spent - prev.spent) / prev.spent) * 100);
  }
  /* Three changes need at least four months, so the changes are the whole condition. */
  if (changes.length < MIN_CHANGES) return { kind: "withheld", reason: TOO_FEW_CHANGES };
  return { kind: "known", value: median(changes) };
}

/** Invested as a share of what was left after spending; withheld when nothing was. */
export function investedShareOf(t: { moneyIn: number; spent: number; invested: number }): Figure {
  const kept = t.moneyIn - t.spent;
  if (!(kept > 0.005)) return { kind: "withheld", reason: NOTHING_KEPT };
  return { kind: "known", value: (t.invested / kept) * 100 };
}

export function personalityOf(
  savingsRate: Figure, spendChange: Figure, investedShare: Figure,
): Personality {
  const axes = { savingsRate, spendChange, investedShare };
  const missing = (Object.keys(axes) as PersonalityMeasure[]).filter((k) => axes[k].kind === "withheld");
  if (savingsRate.kind === "withheld" || spendChange.kind === "withheld" || investedShare.kind === "withheld") {
    return { ...axes, result: { kind: "egg", missing } };
  }
  const traits: [Trait, Trait, Trait] = [
    savingsRate.value >= KEEPER_RATE ? "keeper" : "flow",
    spendChange.value < STEADY_CHANGE ? "steady" : "seasonal",
    investedShare.value >= GROWER_SHARE ? "grower" : "holder",
  ];
  return { ...axes, result: { kind: "animal", animal: GRID[traits.join(" ")]!, traits } };
}
