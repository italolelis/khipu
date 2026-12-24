import type { WrappedSnapshot } from "@/services/wrapped";
import type { WrappedFacts } from "@/lib/wrapped/facts";

/* ---------------------------------------------------------------------------
   A wrapped year, as `getWrapped` hands it to the story (#152).

   ONE FIXTURE FOR EVERY CARD TICKET. A later card adds its section to `facts`
   here, with figures a reader could check by hand, and its test overrides only
   what it is about: `wrapped({ money: { lastYearSavingsRate: withheld("…") } })`.
   The figures are invented and round on purpose, so an expected string in a test
   is read off this file rather than recomputed the way the card computes it.
--------------------------------------------------------------------------- */

export const known = (value: number) => ({ kind: "known", value }) as const;
export const withheld = (reason: string) => ({ kind: "withheld", reason }) as const;

type Over = {
  /* NonNullable, so an optional section a card ticket adds is partial-overridable too,
     and `undefined` stands for a snapshot wrapped before that section existed. */
  [K in keyof WrappedFacts]?: NonNullable<WrappedFacts[K]> extends object
    ? Partial<NonNullable<WrappedFacts[K]>> | undefined : WrappedFacts[K];
};

export const FACTS: WrappedFacts = {
  currency: "EUR",
  window: {
    from: "2026-01-01",
    through: "2026-12-22",
    wholeMonths: ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
      "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
    partialMonth: "2026-12",
  },
  intro: { transactions: 1284, sources: 3 },
  money: {
    moneyIn: 52400,
    spent: 38900,
    invested: 9432,
    savingsRate: known(18),
    lastYearSavingsRate: known(15),
    monthsSpentOverIncome: ["2026-02"],
    monthsWithData: ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
      "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
  },
  /* --- #154 --- */
  categories: {
    top: [
      { name: "Housing", amount: 13600, share: 35 },
      { name: "Groceries", amount: 5800, share: 15 },
      { name: "Travel", amount: 3900, share: 10 },
      { name: "Eating out", amount: 3100, share: 8 },
      { name: "Transport", amount: 1900, share: 5 },
    ],
    uncategorised: 400,
    biggestChange: { kind: "known", name: "Travel", rise: 42 },
  },
  months: {
    spend: [
      ["2026-01", 3100], ["2026-02", 4400], ["2026-03", 2900], ["2026-04", 3000], ["2026-05", 3200],
      ["2026-06", 3300], ["2026-07", 3600], ["2026-08", 5200], ["2026-09", 2800], ["2026-10", 3000],
      ["2026-11", 2400], ["2026-12", 2000],
    ].map(([month, amount]) => ({ month: month as string, amount: amount as number, partial: month === "2026-12" })),
    ranked: { kind: "known", biggest: "2026-08", quietest: "2026-11" },
  },
  /* --- end #154 --- */
  /* --- #157 --- */
  travel: {
    home: "DE",
    countries: { count: 5, atLeast: true },
    currencies: { codes: ["CHF", "EUR", "GBP"], atLeast: true },
    days: [
      { country: "DE", days: 180 }, { country: "ES", days: 11 }, { country: "PT", days: 6 },
      { country: "GB", days: 4 }, { country: "CH", days: 2 },
    ],
    noCountry: ["ING (DE)"],
    noOriginalAmount: ["bunq"],
  },
  /* --- end #157 --- */
  /* --- #156 --- */
  portfolio: {
    kind: "known",
    twr: 6.4,
    months: [2.1, -3.4, 1.2, 0.8, 2.5, -1.1, 3.2, -0.6, 1.4, 0.9, -0.4]
      .map((pct, i) => ({ month: `2026-${String(i + 1).padStart(2, "0")}`, pct })),
    bestMonth: { month: "2026-07", pct: 3.2 },
    worstMonth: { month: "2026-02", pct: -3.4 },
    dividends: { kind: "known", count: 14, total: 612 },
  },
  /* --- end #156 --- */
  /* --- #155 --- */
  merchant: {
    mostVisited: { name: "Baeckerei Kraus", days: 148 },
    mostSpent: { kind: "known", name: "Rewe Markt", amount: 2310 },
    unconverted: 0,
  },
  subscriptions: {
    count: 9,
    costPerYear: known(1240),
    unpriced: 0,
    newest: { name: "Cloud storage", since: "2026-03-03" },
  },
  /* --- end #155 --- */
};

/**
 * The 2026 snapshot, with any section of its facts replaced.
 *
 * A PERSONALITY BRINGS ITS SAVINGS RATE TO THE MONEY CARD, as `computeFacts` reads
 * both from one rate. Without this a Beaver (a Keeper, 20% or more) sat beside "You
 * saved 18%" on the summary and the share image, a story Khipu cannot tell. A test
 * that sets `money.savingsRate` itself keeps what it set.
 */
export function wrapped(over: Over = {}): WrappedSnapshot {
  const rate = over.personality?.savingsRate;
  if (rate && !(over.money && "savingsRate" in over.money)) over = { ...over, money: { ...over.money, savingsRate: rate } };
  const facts = { ...FACTS } as Record<string, unknown>;
  for (const [k, v] of Object.entries(over)) {
    const base = FACTS[k as keyof WrappedFacts];
    facts[k] = v && typeof v === "object" && !Array.isArray(v) && typeof base === "object"
      ? { ...base, ...v } : v;
  }
  return {
    year: 2026,
    cutoff: "12-22",
    wrappedAt: Date.UTC(2026, 11, 23, 9) / 1000,
    factsVersion: 1,
    designVersion: "2026",
    facts: facts as WrappedFacts,
    syncFailures: [],
    /* --- #158 --- */
    benchmarks: {},
    /* --- end #158 --- */
  };
}

/* --- #158 --- */
/* THE PERSONALITY IS NOT IN `FACTS`, so the cards every other test counts stay the
   same; a test passes one of these: `wrapped({ personality: BEAVER })`. Figures are
   round and read off here, never recomputed. */
type P = NonNullable<WrappedFacts["personality"]>;
export const BEAVER: P = {
  savingsRate: known(28), spendChange: known(17), investedShare: known(64),
  result: { kind: "animal", animal: "beaver", traits: ["keeper", "steady", "grower"] },
};
export const OTTER: P = {
  savingsRate: known(12), spendChange: known(19), investedShare: known(31),
  result: { kind: "animal", animal: "otter", traits: ["flow", "steady", "holder"] },
};
export const CAMEL: P = {
  savingsRate: known(24), spendChange: known(41), investedShare: known(30),
  result: { kind: "animal", animal: "camel", traits: ["keeper", "seasonal", "holder"] },
};
export const EGG: P = {
  savingsRate: known(18),
  spendChange: withheld("fewer than three whole months can be compared with a whole month before them that had spending, so there is no month-to-month change to measure"),
  investedShare: known(40),
  result: { kind: "egg", missing: ["spendChange"] },
};
/** Germany's population line, as the pack freezes it into the snapshot. */
export const GERMAN_BENCHMARKS: WrappedSnapshot["benchmarks"] = {
  householdSavingRate: {
    country: "DE", countryName: "Germany", value: 10.1, period: "2025", source: "Destatis",
    url: "https://www.destatis.de/example", published: "2026-08-25",
    measures: "household saving divided by disposable income, both including occupational pension claims",
  },
};
/* --- end #158 --- */

/* --- #159 --- */
/* The other five animals (the Camel is above), one per cell of the proposal's
   table (§ 8). Round figures on the right side of each threshold. */
export const SQUIRREL: P = {
  savingsRate: known(26), spendChange: known(14), investedShare: known(22),
  result: { kind: "animal", animal: "squirrel", traits: ["keeper", "steady", "holder"] },
};
export const OWL: P = {
  savingsRate: known(31), spendChange: known(38), investedShare: known(72),
  result: { kind: "animal", animal: "owl", traits: ["keeper", "seasonal", "grower"] },
};
export const BEE: P = {
  savingsRate: known(9), spendChange: known(12), investedShare: known(80),
  result: { kind: "animal", animal: "bee", traits: ["flow", "steady", "grower"] },
};
export const FOX: P = {
  savingsRate: known(15), spendChange: known(44), investedShare: known(58),
  result: { kind: "animal", animal: "fox", traits: ["flow", "seasonal", "grower"] },
};
export const DOLPHIN: P = {
  savingsRate: known(6), spendChange: known(52), investedShare: known(18),
  result: { kind: "animal", animal: "dolphin", traits: ["flow", "seasonal", "holder"] },
};
/* --- end #159 --- */
