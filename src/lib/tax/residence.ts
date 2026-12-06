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

export type Residence = {
  /** ISO 3166-1 alpha-2, or null when none is known for the year. */
  country: string | null;
  /** Where it came from: the year's own record, or the profile for the open year. */
  source: "RECORDED" | "PROFILE" | "NONE";
  changedResidence: boolean;
};

export async function residenceFor(scope: Scope, year: number, openYear: number): Promise<Residence> {
  const recorded = (await scope.store.tax.residences()).find((r) => r.year === year);
  if (recorded) return { country: recorded.country, source: "RECORDED", changedResidence: recorded.changedResidence };
  if (year === openYear) {
    const profile = (await scope.store.meta.read())?.residence ?? null;
    if (profile) return { country: profile, source: "PROFILE", changedResidence: false };
  }
  return { country: null, source: "NONE", changedResidence: false };
}
