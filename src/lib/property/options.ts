import { countryOptions } from "@/lib/countries";
import { costKindOptions } from ".";
import type { CostPurpose } from "./kinds";

/* ---------------------------------------------------------------------------
   What the entry form renders its pickers from.

   BUILT ON THE SERVER AND PASSED AS PROPS. It is a separate module from
   `present.ts` because that one reaches the database and this one must not. A
   client component importing anything that transitively pulls `better-sqlite3`
   fails to bundle with a bare "Can't resolve 'fs'" and no clue why — the lesson
   `preferences.ts` already carries. Only the type crosses over.

   NO JURISDICTION IN IT ANY MORE (#177, ADR-0044). The country list was the
   jurisdiction packs (five countries), each bringing its regions, its currency,
   its local cost names and the costs buying there was expected to involve. The
   packs left core: the country is any country and claims nothing, the default
   currency is the reader's reporting currency, and the cost kinds are the
   neutral list.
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
 */
export type PropertyFormOptions = {
  countries: Array<{ code: string; name: string }>;
  /** The currency a new property is priced in unless the reader picks another. */
  defaultCurrency: string;
};

export function propertyFormOptions(defaultCurrency: string): PropertyFormOptions {
  return { countries: countryOptions(), defaultCurrency };
}

/** The kind list, for one property's cost form. */
export type CostOptions = {
  /** ALWAYS the full neutral list. Never empty. */
  kinds: Array<{ key: string; label: string; purpose: CostPurpose; note: string }>;
};

export function costOptions(): CostOptions {
  return { kinds: costKindOptions() };
}
