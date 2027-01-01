/* ---------------------------------------------------------------------------
   THE POPULATION FIGURES A WRAPPED YEAR IS SET BESIDE (#158, proposal § 7–8).

   READ BACK, NEVER COMPUTED ANY MORE (#177, ADR-0044). The figures came from the
   reader's jurisdiction pack, and the Tax pack left core. A year wrapped while it
   was here froze its figure into the snapshot, with its source and date, and keeps
   rendering it: "frozen" has to stay true (ADR-0042). A year wrapped from now on
   stores none, so the population line is left out rather than filled with a
   figure Khipu can no longer back up.

   THE TYPES STAY because the stored rows carry them, and a renderer has to read
   a block that is present (an old year) or absent (every new one).
--------------------------------------------------------------------------- */

/** A published population figure, with where and when it was published, so it can be checked. */
export type Benchmark = {
  /** A percentage, as the source states it (one decimal where it gives one). */
  value: number;
  /** The period it measures, such as "2025". */
  period: string;
  /** Who published it, as a reader would search for it: "Destatis". */
  source: string;
  /** The page that states the figure. */
  url: string;
  /** When that page published or last revised it, ISO date. */
  published: string;
  /** What it divides by what, in a sentence, because it is rarely what Khipu measures. */
  measures: string;
};

export type WrappedBenchmarks = {
  householdSavingRate?: Benchmark & { country: string; countryName: string };
};

/** What a year wrapped now stores: nothing, because no pack supplies a figure (#177). */
export const NO_BENCHMARKS: WrappedBenchmarks = Object.freeze({});

/** A stored `benchmarks` column read back. A row written before #158 stored `[]`, which is none. */
export function readBenchmarks(raw: unknown): WrappedBenchmarks {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as WrappedBenchmarks) : {};
}
