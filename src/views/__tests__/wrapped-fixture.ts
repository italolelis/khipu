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
  [K in keyof WrappedFacts]?: WrappedFacts[K] extends object ? Partial<WrappedFacts[K]> : WrappedFacts[K];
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
  },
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
};

/** The 2026 snapshot, with any section of its facts replaced. */
export function wrapped(over: Over = {}): WrappedSnapshot {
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
  };
}
