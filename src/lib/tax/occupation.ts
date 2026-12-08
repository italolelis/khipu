/* ---------------------------------------------------------------------------
   WHAT THE READER DID FOR A LIVING IN ONE TAX YEAR (#61, ADR-0037), read from the
   reader's scope. Split out of the Tax service, as `residence.ts` is, so the work
   that proposes Work expenses (#62), which lives below the services, asks the same
   question in the same words.

   TWO ANSWERS, AND THE DIFFERENCE IS THE POINT. The profile's occupation is what
   the reader does today and moves whenever they edit it; the year's is what they
   CONFIRMED for that year, stored on the year and never moved by a profile edit.
   A year nobody confirmed is `unconfirmed`, and carries the profile's value only
   as the thing to OFFER: a caller that proposes from it must say so, because a
   2021 proposal prepared under this year's job is the guess the confirmation
   exists to refuse. A reader who has said nothing anywhere has `profile: null`,
   and nothing is guessed.
--------------------------------------------------------------------------- */

import type { Scope } from "@/lib/scope";
import type { StoredTaxOccupation } from "@/domain/tax";

export type YearOccupation =
  | { kind: "confirmed"; value: string }
  | { kind: "unconfirmed"; profile: string | null };

/**
 * The two reads an occupation rests on. A caller resolving several years passes one memoised pair, so the years
 * list reads each table once rather than once a year (`residence.ts` does the same).
 */
export type OccupationReads = { confirmed(): Promise<StoredTaxOccupation[]>; profile(): Promise<string | null> };

export const occupationReads = (scope: Scope): OccupationReads => {
  let confirmed: Promise<StoredTaxOccupation[]> | undefined;
  let profile: Promise<string | null> | undefined;
  return {
    confirmed: () => (confirmed ??= scope.store.tax.occupations()),
    profile: () => (profile ??= scope.store.meta.read().then((m) => m?.occupation ?? null)),
  };
};

export async function yearOccupation(
  scope: Scope, year: number, reads: OccupationReads = occupationReads(scope),
): Promise<YearOccupation> {
  const confirmed = (await reads.confirmed()).find((o) => o.year === year);
  if (confirmed) return { kind: "confirmed", value: confirmed.occupation };
  return { kind: "unconfirmed", profile: await reads.profile() };
}
