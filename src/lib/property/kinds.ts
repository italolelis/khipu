/* ---------------------------------------------------------------------------
   The costs of buying property, everywhere.

   SILENCE IS ABOUT FIGURES, NEVER ABOUT STRUCTURE. A jurisdiction nobody has
   researched must not be handed another country's rates — that rule is tested
   and load-bearing. But it overreached: with the cost kinds living on the packs
   too, a reader in a country without one got an empty dropdown and had to type
   the kind by hand. Then `kind` drifts — "stamp-duty", "stamp duty", "SDLT",
   "transfer tax" — and nothing can ever group, total or compare across
   properties. The country-neutral core stops being neutral and just becomes
   empty.

   Every jurisdiction examined has the same SHAPE of costs even where the names
   and the rates differ wildly: a duty on the transfer, a fee for the deed, a
   fee for registering it, an agent, and a fee for registering the lender's
   security. Those are facts about buying property with a mortgage, not facts
   about a country.

   AND `purpose` IS CORE, NOT LOCAL. Whether a cost bought part of the asset or
   merely bought the borrowing is the distinction that decides whether it is
   capitalised or expensed, and it does not vary by jurisdiction: registering a
   lender's charge buys no asset in any legal system. It used to live on the
   pack templates, which meant a property in an unresearched country conveyed no
   purpose at all and every cost silently defaulted.

   So: kinds and purposes here, names and rates in the packs.
--------------------------------------------------------------------------- */

export type CostPurpose = "acquisition" | "financing" | "running";

export type CostKind = {
  key: string;
  /** The neutral name, used wherever no pack supplies a local one. */
  label: string;
  purpose: CostPurpose;
  note: string;
};

/**
 * The kinds any property may have, in the order a completion statement lists
 * them.
 *
 * Deliberately short. This is a vocabulary that has to be recognisable in every
 * country, not a catalogue of every fee anyone has been charged — `other`
 * carries the rest rather than the list growing a tail of local oddities.
 */
export const COST_KINDS: readonly CostKind[] = [
  {
    key: "transfer-tax", label: "Transfer tax", purpose: "acquisition",
    note: "A duty on the transfer itself, usually a percentage of the price and "
      + "often set regionally. Part of what the property cost.",
  },
  {
    key: "notary", label: "Legal and notary — purchase", purpose: "acquisition",
    note: "Drawing up and certifying the purchase. Part of what the property cost.",
  },
  {
    key: "registry", label: "Registration — transfer of title", purpose: "acquisition",
    note: "Putting the property into your name in the public register.",
  },
  {
    key: "agent", label: "Estate agent", purpose: "acquisition",
    note: "Commission on the purchase, where the buyer bears any of it.",
  },
  {
    key: "survey", label: "Survey or valuation", purpose: "acquisition",
    note: "Inspecting or valuing the property before buying.",
  },
  {
    key: "loan-security", label: "Registering the lender's charge", purpose: "financing",
    note: "Certifying and registering the security a lender takes over the "
      + "property. IT BOUGHT NO ASSET, so it is a cost of borrowing rather than "
      + "part of the price — even though it usually arrives on the same invoice "
      + "as the purchase fees. Two lenders normally means two of these.",
  },
  {
    key: "loan-fee", label: "Lender fees", purpose: "financing",
    note: "Arrangement fees, commitment fees on undrawn funds, and anything else "
      + "charged for the borrowing itself.",
  },
  {
    key: "loan-interest", label: "Loan interest paid", purpose: "financing",
    note: "Interest the lender charged, as paid, never the repayment it arrived "
      + "with: principal is not a cost. It is recorded here, against the bank "
      + "debit, so a tax year can state what was PAID in it rather than what a "
      + "schedule says should have been; the loan's schedule is the cross-check. "
      + "FINANCING, so it buys no asset and is not part of what the property cost.",
  },
  {
    key: "property-tax", label: "Property tax", purpose: "running",
    note: "A recurring public charge on OWNING the property — Grundsteuer, IPTU, "
      + "council tax. It is not part of what the property cost: it is charged "
      + "every year for as long as it is owned, and adding an annual bill to the "
      + "purchase price would inflate the cost base a little more each year. "
      + "Distinct from transfer tax, which is a one-off duty on the transfer "
      + "itself and IS part of the price.",
  },
  {
    key: "service-charge", label: "Service and condominium charges", purpose: "running",
    note: "A recurring PRIVATE charge for running the building — Hausgeld, "
      + "Nebenkosten, condomínio, a management or sinking-fund contribution. "
      + "RUNNING, NOT ACQUISITION, for the same reason property tax is: it is "
      + "charged for as long as the property is owned, so adding it to the "
      + "purchase price would inflate the cost base a little more every month. "
      + "Distinct from property tax, which is the same shape but PUBLIC — the "
      + "two are separately named because a reader looking for one in their "
      + "statements will not find it under the other's word. Before this "
      + "existed the only choices were `property-tax`, which is wrong about who "
      + "levies it, and `other`, which is filed as acquisition and would have "
      + "inflated the cost base with every month of ownership.",
  },
  {
    key: "repair", label: "Repairs and improvements", purpose: "running",
    note: "Work done after buying. Whether it adds to the cost base or is an "
      + "expense depends on the work and the jurisdiction.",
  },
  {
    key: "other", label: "Other", purpose: "acquisition",
    note: "Anything the list above does not name.",
  },
];

const BY_KEY = new Map(COST_KINDS.map((k) => [k.key, k]));

export function costKind(key: string): CostKind | undefined {
  return BY_KEY.get(key);
}

/**
 * What a cost of this kind is for.
 *
 * Defaults to `acquisition` for an unrecognised kind rather than throwing,
 * because an old row or a hand-written import should still be counted. It is
 * the safer default of the two: treating a financing cost as acquisition
 * overstates what the property cost, while the reverse would quietly remove a
 * real cost from the asset entirely.
 */
export function purposeOf(kind: string): CostPurpose {
  return BY_KEY.get(kind)?.purpose ?? "acquisition";
}
