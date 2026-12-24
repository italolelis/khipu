/* ---------------------------------------------------------------------------
   WHERE A STATUTE DRAWS A LINE BY GEOGRAPHY (#48, ADR-0036).

   Several German rules apply only to a building in the EU or the EEA (the
   declining-balance depreciation of §7 Abs. 5a EStG), one only to a building in
   an EU member state (the special depreciation of §7b EStG, whose text says
   "Mitgliedstaat der Europäischen Union"), and one bites only outside both (the
   loss restriction of §2a Abs. 1 Nr. 6 Buchst. a EStG, whose "Drittstaat" §2a
   Abs. 2a defines as a state that is not an EU member, with EEA states treated
   as members where information exchange exists). So the answer is THREE-WAY and
   a boolean would be wrong for one of the rules whichever way it was drawn.

   A LIST, NOT A LOOKUP. A country code this file does not know is a third state
   here, which is the conservative answer for every rule above: it never grants a
   relief and it does apply a restriction. Whether information exchange exists
   for an EEA state, which §2a Abs. 2a makes a condition, is not modelled; the
   three EEA states outside the EU are treated as members, and the workings of a
   line say so where it matters.
--------------------------------------------------------------------------- */

import type { GeographicCondition } from "./types";

const EU = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT",
  "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
]);
const EEA_OUTSIDE_EU = new Set(["IS", "LI", "NO"]);

export type Geography = "EU" | "EEA" | "THIRD";

/** Where a country sits for the rules above. A missing country is a third state: no relief is granted on a guess. */
export function geographyOf(countryCode: string | null | undefined): Geography {
  const c = countryCode?.trim().toUpperCase();
  if (!c) return "THIRD";
  if (EU.has(c)) return "EU";
  if (EEA_OUTSIDE_EU.has(c)) return "EEA";
  return "THIRD";
}

/** Whether a rule's declared condition holds for a country. No condition holds everywhere. */
export function meetsCondition(where: GeographicCondition | undefined, countryCode: string | null | undefined): boolean {
  if (!where) return true;
  const inside = geographyOf(countryCode) !== "THIRD";
  return where === "EU_EEA" ? inside : !inside;
}

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

/** A country's English name, or its code where the runtime does not know it. */
export function countryNameOf(code: string): string {
  try { return REGION_NAMES.of(code.toUpperCase()) ?? code; } catch { return code; }
}

/**
 * The sentence that says two countries are involved and that treaties are not
 * modelled, the one place it is worded. The holding period of a Property
 * (`holdingReading`) and the Anlage V lines of a Property abroad both carry it,
 * each adding its own consequence, so the two cannot drift into saying different
 * things about the same gap. No full stop: the caller continues the sentence.
 */
export function treatyNoticeFor(home: string, abroad: string): string {
  return `This property is in ${countryNameOf(abroad)} and your tax residence is ${countryNameOf(home)}. `
    + "Khipu does not model tax treaties";
}
