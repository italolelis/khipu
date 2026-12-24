/* ---------------------------------------------------------------------------
   THE POPULATION FIGURES A WRAPPED YEAR IS SET BESIDE (#158, proposal § 7–8).

   FROM THE READER'S JURISDICTION PACK, FROZEN INTO THE SNAPSHOT. A pack's figure
   is revised when the statistics office revises it; a year wrapped before that
   keeps the figure it was shown, with its source and date, so the story says
   tomorrow what it said the day it was wrapped (ADR-0042).

   NO PACK, NO LINE. A reader with no residence gets `GENERIC` (`XX`), which
   carries no benchmarks, and a pack without a sourced figure carries none either:
   the line is left out rather than filled with a figure nobody can check.

   WHICH COUNTRY: the year's recorded tax residence, else the profile's, the same
   question the Tax pack asks (`lib/tax/residence.ts`), with the wrapped year as
   the open one. Wrapping happens days after the year closes, so where the reader
   says they live now is where they lived for it, unless they recorded otherwise.
--------------------------------------------------------------------------- */
import type { Scope } from "@/lib/scope";
import { getJurisdiction } from "@/lib/tax/registry";
import { residenceFor } from "@/lib/tax/residence";
import type { Benchmark } from "@/lib/tax/types";

export type WrappedBenchmarks = {
  householdSavingRate?: Benchmark & { country: string; countryName: string };
};

/** The benchmarks in force for `year`'s reader, from their pack. Empty when there are none. */
export async function benchmarksFor(scope: Scope, year: number): Promise<WrappedBenchmarks> {
  const { country } = await residenceFor(scope, year, year);
  const pack = getJurisdiction(country);
  const rate = pack.benchmarks?.householdSavingRate;
  return rate ? { householdSavingRate: { ...rate, country: pack.code, countryName: pack.name } } : {};
}

/** A stored `benchmarks` column read back. A row written before #158 stored `[]`, which is none. */
export function readBenchmarks(raw: unknown): WrappedBenchmarks {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as WrappedBenchmarks) : {};
}
