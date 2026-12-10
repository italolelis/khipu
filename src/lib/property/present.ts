import { convert, loadFxRates, type FxRates } from "@/lib/money/currency";
import { getProfile } from "@/lib/profile";
import type { Scope } from "@/lib/scope";
import { listProperties, type PropertyView } from ".";

/* ---------------------------------------------------------------------------
   What the property screens need, converted, and honest about what it cannot
   convert.

   THIS EXISTS SO THE SCREENS DO NOT CALL `getFinanceData`. That read model
   carries accounts, holdings, securities, dividends and a window of months, and
   a page that wants two flats has no business pulling all of it — "a read model
   that everyone calls will be sized by its greediest caller" is written down in
   AGENTS.md because it already cost this project a page shipping 69 months to
   render one.

   AND IT CONVERTS HERE RATHER THAN IN THE VIEW, because converting in a client
   component would mean shipping the FX table to the browser. `baseValue` is null
   when no rate exists — never a silent 1:1, which is the assumption
   lib/money/currency.ts says IN CAPITALS that it exists to kill, and which was
   reintroduced for property once already.
--------------------------------------------------------------------------- */

export type PropertyInBase = PropertyView & {
  /** `value` in the reporting currency, or null when no rate is available. */
  baseValue: number | null;
  /**
   * `atCost` in the reporting currency, or null on the same terms.
   *
   * SEPARATE FROM `baseValue` BECAUSE THEY ARE DIFFERENT CLAIMS, and one label
   * with two definitions is the failure docs/concepts/design.md calls "two right numbers for
   * one word". A list page that computed equity as `value − debt` and called it
   * "equity at cost" would silently switch definition the moment any property
   * carried a valuation, while the detail page's identically-labelled tile went
   * on meaning `atCost − debt`.
   */
  baseAtCost: number | null;
  /** `debt` in the reporting currency, or null on the same terms. */
  baseDebt: number | null;
};

/**
 * What the LIST page needs, and nothing else.
 *
 * THE FULL VIEW CARRIES EVERY COST, INSTALMENT, LOAN AND VALUATION of every
 * property, and the list draws nine fields from each. Spreading the whole thing
 * into a client component serialised all of it into the document — "a read model
 * that everyone calls will be sized by its greediest caller", which is the
 * mistake that shipped 69 months of periods to a page rendering one. The detail
 * page still gets the full view; it is about one property and reads all of it.
 */
export type PropertyRow = {
  id: number;
  name: string;
  countryCode: string | null;
  region: string | null;
  status: PropertyView["status"];
  currency: string;
  atCost: number;
  debt: number;
  loanCount: number;
  hasDrawnLoan: boolean;
  valueBasis: PropertyView["valueBasis"];
  /** How many unpaid costs are past their date. Zero for most properties. */
  overdue: number;
  baseValue: number | null;
  baseAtCost: number | null;
  baseDebt: number | null;
};

export const toPropertyRow = (p: PropertyInBase): PropertyRow => ({
  id: p.id, name: p.name, countryCode: p.countryCode, region: p.region,
  status: p.status, currency: p.currency, atCost: p.atCost, debt: p.debt,
  loanCount: p.loans.length, hasDrawnLoan: p.loans.some((l) => l.drawn > 0),
  valueBasis: p.valueBasis, baseValue: p.baseValue, baseAtCost: p.baseAtCost,
  baseDebt: p.baseDebt,
  /* CARRIED TO THE LIST, because a missed bill that only appears on a page you
     have to navigate to is still quiet — and this is the one figure on a property
     that is asking to be acted on rather than read. */
  overdue: p.overdueCosts.length,
});

export type PropertyPresentation = {
  baseCurrency: string;
  properties: PropertyInBase[];
  /**
   * Properties whose currency has no rate, named.
   *
   * They are excluded from every total on the screen, and a view that shows a
   * total must show this beside it: a gap in the data is not a gap in the
   * finances, and the difference has to be visible.
   */
  unconvertible: Array<{ id: number; name: string; currency: string; value: number }>;
};

/**
 * Every loan converted into the reporting currency, or null if any cannot be.
 *
 * All-or-nothing on purpose: a partial debt total is worse than an absent one,
 * because it looks complete. The property is then named as unconvertible, which
 * is what the reader needs to know.
 *
 * PURE, AND IT HAS TO STAY THAT WAY. It folds a list it was handed, and the
 * rates arrive the same way for the same reason: the moment this reaches for a
 * connection it becomes a function that has to be awaited, and so does every
 * presenter above it.
 */
function sumLoansInBase(
  loans: PropertyView["loans"], baseCurrency: string, asOf: string, rates: FxRates,
): number | null {
  let total = 0;
  for (const l of loans) {
    if (l.outstanding === 0) continue;
    const converted = convert(l.outstanding, l.currency, baseCurrency, asOf, rates);
    if (converted == null) return null;
    total += converted;
  }
  return Math.round(total * 100) / 100;
}

export async function propertyPresentation(scope: Scope): Promise<PropertyPresentation> {
  const baseCurrency = (await getProfile(scope)).currency;
  // Today's rate for a figure about today. A historic valuation would want the
  // rate at its own date, which is what `asOf` on the valuation is for; `value`
  // is a present-tense claim.
  const asOf = new Date().toISOString().slice(0, 10);
  /* ONE READ FOR EVERY PROPERTY AND EVERY LOAN ON EACH OF THEM. This function
     already reads the profile and the property tables, so it is the honest
     place for the rate table to be fetched: the presenter is where the I/O is,
     and the arithmetic below it is handed what it needs. */
  const rates = (await loadFxRates(scope));

  const properties = (await listProperties(scope)).map((p) => ({
    ...p,
    baseValue: convert(p.value, p.currency, baseCurrency, asOf, rates),
    baseAtCost: convert(p.atCost, p.currency, baseCurrency, asOf, rates),
    /* EVERY LOAN, CONVERTED ONE AT A TIME — not `p.debt`.
       `p.debt` deliberately covers only the loans in the property's own currency,
       because lib/property has no FX and excluding beats summing at par. Reading
       it here inherited that exclusion and dropped a foreign tranche off the list
       page and out of net worth SILENTLY, with no callout naming it: the very
       failure the exclusion was meant to make visible. Converting per loan is
       what `queries.ts` already does for net worth, and it loses nothing. Null
       only when a rate is genuinely missing. */
    baseDebt: sumLoansInBase(p.loans, baseCurrency, asOf, rates),
  }));

  return {
    baseCurrency,
    properties,
    unconvertible: properties
      .filter((p) => p.baseValue == null)
      .map((p) => ({ id: p.id, name: p.name, currency: p.currency, value: p.value })),
  };
}
