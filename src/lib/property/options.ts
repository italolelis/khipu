import { JURISDICTIONS } from "@/lib/tax/registry";
import { costKindOptions, propertyRegions, suggestedCosts, type SuggestedCost } from ".";
import type { CostPurpose } from "./kinds";

/* ---------------------------------------------------------------------------
   What the entry form renders its pickers from.

   BUILT ON THE SERVER AND PASSED AS PROPS, which is the same contract the tax
   settings form keeps: the pack declares what exists, the form renders exactly
   that, and adding a country adds no UI code.

   It is a separate module from `present.ts` because that one reaches the
   database and this one must not. A client component importing anything that
   transitively pulls `better-sqlite3` fails to bundle with a bare
   "Can't resolve 'fs'" and no clue why — the lesson `preferences.ts` already
   carries. Only the type crosses over.

   THE NEUTRAL FALLBACK IS NOT OFFERED. `jurisdictionOptions` leads with "Not
   specified" because a reader may genuinely have no tax residence, but a
   property is somewhere: an unnamed country means no local names, no regions and
   no suggested costs, which is a worse starting point than picking the country
   and getting silence about its figures.
--------------------------------------------------------------------------- */

/**
 * What the entry form renders its pickers from.
 *
 * DECLARED HERE rather than beside the presentation code, and the distinction is
 * load-bearing. The client components import this type; a type-only import
 * erases, so co-locating it with anything server-only worked — right up until
 * somebody dropped the `type` keyword and the build failed with a bare
 * "Can't resolve 'fs'" and no clue why. Keeping the type in the module whose
 * VALUES the server calls, and importing it as a type everywhere else, is what
 * makes that mistake impossible rather than merely unlikely.
 *
 * The functions below run on the server only: they read the jurisdiction packs
 * through `lib/property`, which pulls in the schema. ("Model" is avoided here
 * deliberately — in this codebase that word means the LLM, and nothing below
 * `signals` may call one.)
 */
export type PropertyFormOptions = {
  jurisdictions: Array<{ code: string; name: string }>;
  /** Regions per country code. An absent or empty entry means the pack has none. */
  regionsByCode: Record<string, Array<{ code: string; name: string }>>;
  /** The currency each country is normally bought in, for the default. */
  currencyByCode: Record<string, string>;
};

export function propertyFormOptions(): PropertyFormOptions {
  return {
    // No filtering: GENERIC is not in JURISDICTIONS, so there is no neutral
    // entry to remove. A guard against something that cannot happen reads as
    // though it can.
    jurisdictions: JURISDICTIONS.map((j) => ({ code: j.code, name: j.name })),
    regionsByCode: Object.fromEntries(
      JURISDICTIONS.map((j) => [
        j.code,
        // Through the model's own accessor rather than re-reading the pack, so
      // there is one answer to "what regions does this country have".
      propertyRegions(j.code).map((r) => ({ code: r.code, name: r.name })),
      ]),
    ),
    currencyByCode: Object.fromEntries(JURISDICTIONS.map((j) => [j.code, j.currency])),
  };
}

/** The kind list and the pack's expectations, for one property's cost form. */
export type CostOptions = {
  /** ALWAYS the full neutral list, relabelled by the pack. Never empty. */
  kinds: Array<{ key: string; label: string; purpose: CostPurpose; note: string }>;
  /**
   * What this jurisdiction expects buying to involve, priced against the
   * purchase where it can be. Empty for a country nobody has researched — a
   * guessed transfer-duty rate is worse than a field the reader fills in from
   * their own completion statement.
   */
  suggestions: SuggestedCost[];
};

export function costOptions(
  countryCode: string | null, region: string | null, price: number | null,
): CostOptions {
  return {
    kinds: costKindOptions(countryCode),
    suggestions: suggestedCosts(countryCode, region, price),
  };
}
