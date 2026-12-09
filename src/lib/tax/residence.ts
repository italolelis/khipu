/* ---------------------------------------------------------------------------
   WHICH COUNTRY A TAX YEAR IS PREPARED UNDER (#46, ADR-0036), read from the
   reader's scope. Split out of the Tax service so the year-end findings
   (`lib/tax/year-end.ts`), which live below the services, ask the same question
   in the same words and cannot drift from it.

   THE YEAR'S OWN RECORD WINS; the open year falls back to the profile's
   jurisdiction, the country the reader said they live in now. An earlier year
   with no record has none: last year's forms under this year's country is the
   guess the feature exists to refuse.
--------------------------------------------------------------------------- */

import type { Scope } from "@/lib/scope";
import type { StoredTaxResidence } from "@/domain/tax";

export type Residence = {
  /** ISO 3166-1 alpha-2, or null when none is known for the year. */
  country: string | null;
  /** Where it came from: the year's own record, or the profile for the open year. */
  source: "RECORDED" | "PROFILE" | "NONE";
  changedResidence: boolean;
};

/**
 * The two reads a residence rests on. A caller resolving several years passes one
 * memoised pair, so the years list reads each table once rather than once a year.
 */
export type ResidenceReads = { recorded(): Promise<StoredTaxResidence[]>; profile(): Promise<string | null> };

export const residenceReads = (scope: Scope): ResidenceReads => {
  let recorded: Promise<StoredTaxResidence[]> | undefined;
  let profile: Promise<string | null> | undefined;
  return {
    recorded: () => (recorded ??= scope.store.tax.residences()),
    profile: () => (profile ??= scope.store.meta.read().then((m) => m?.residence ?? null)),
  };
};

export async function residenceFor(
  scope: Scope, year: number, openYear: number, reads: ResidenceReads = residenceReads(scope),
): Promise<Residence> {
  const recorded = (await reads.recorded()).find((r) => r.year === year);
  if (recorded) return { country: recorded.country, source: "RECORDED", changedResidence: recorded.changedResidence };
  if (year === openYear) {
    const profile = await reads.profile();
    if (profile) return { country: profile, source: "PROFILE", changedResidence: false };
  }
  return { country: null, source: "NONE", changedResidence: false };
}
