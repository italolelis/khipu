/* ---------------------------------------------------------------------------
   THE COUNTRIES A READER CAN NAME, with no tax attached (#177, ADR-0044).

   The residence picker and the property form used to list the jurisdiction packs,
   five countries, because a country mattered only through its pack. The packs left
   core, and residence stayed as a plain fact about the reader: so the list is every
   officially assigned ISO 3166-1 alpha-2 code, named by the platform, and choosing a
   country unlocks nothing and claims nothing.

   PURE AND DATA ONLY. No imports, so a client component can take it without pulling
   anything server-side into the bundle (`preferences.ts` carries that lesson).

   `NO_COUNTRY` (`XX`, user-assigned in ISO 3166, so it can never collide with a real
   country) is the picker's "not said": it stores no residence at all.
--------------------------------------------------------------------------- */

/** The picker's "not said". Stored as no residence, never as a country. */
export const NO_COUNTRY = "XX";

/** Every officially assigned ISO 3166-1 alpha-2 code. */
export const COUNTRY_CODES: readonly string[] = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV " +
  "BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES " +
  "ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE " +
  "IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY " +
  "MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU " +
  "NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM " +
  "SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE " +
  "VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");

const KNOWN = new Set(COUNTRY_CODES);

/** Whether `code` is an assigned country code. `XX` is not. */
export function isCountry(code: string): boolean {
  return KNOWN.has(code);
}

/** A country's English name, or the code itself for one the runtime cannot name. */
export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Every country as `{ code, name }`, sorted by name, for a picker. */
export function countryOptions(): Array<{ code: string; name: string }> {
  return COUNTRY_CODES
    .map((code) => ({ code, name: countryName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
}
