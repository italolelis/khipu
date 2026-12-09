/* ---------------------------------------------------------------------------
   THE READING HALF OF THE YEAR-END FINDINGS (#50): builds `YearEndFacts` from the
   reader's scope and runs the residence pack's rules over them. The engine and
   its window are `year-end.ts`; see there for why silence is the answer for a
   country with no rules.
--------------------------------------------------------------------------- */

import type { Scope } from "@/lib/scope";
import type { Signal } from "@/lib/signals";
import { getJurisdiction } from "@/lib/tax/registry";
import { residenceFor } from "@/lib/tax/residence";
import { investmentFacts } from "@/lib/tax/investment-facts";
import { taxYearOf } from "@/lib/tax/pack";
import { lotsHeldAt } from "@/lib/tax/ledger";
import type { Allowance, InvestmentFacts, YearEndCryptoLot, YearEndFacts } from "@/lib/tax/types";
import { runYearEnd, toSignal } from "./year-end";


/**
 * The year-end findings for the reader as of `asOf`: none unless the open
 * year's residence has a pack that declares rules.
 */
export async function taxYearEndSignals(scope: Scope, asOf: string): Promise<Signal[]> {
  const year = taxYearOf(asOf);
  const residence = await residenceFor(scope, year, year);
  if (residence.country === null || residence.changedResidence) return [];
  const jurisdiction = getJurisdiction(residence.country);
  const forms = jurisdiction.forms;
  if (jurisdiction.code !== residence.country || !forms?.yearEnd?.length) return [];

  let investments: Promise<InvestmentFacts> | undefined;
  let lots: Promise<YearEndCryptoLot[]> | undefined;
  const facts: YearEndFacts = {
    asOf, year, residence: residence.country, currency: jurisdiction.currency,
    allowance: (key) => allowanceOf(jurisdiction, key),
    cryptoHolding: jurisdiction.cryptoHoldingPeriod ?? null,
    investments: () => (investments ??= investmentFacts(scope, { code: jurisdiction.code, currency: jurisdiction.currency, forms })),
    cryptoLots: () => (lots ??= facts.investments().then((inv) => coinLots(inv, year))),
  };
  return (await runYearEnd(forms.yearEnd, facts)).map((f) => toSignal(f, year));
}

/**
 * The allowance a rule names, BY ITS KEY. It was the pack's first allowance,
 * which is right only while the pack lists one: a pack that also declares a
 * savings wrapper would have had the wrapper's amount quoted as the exemption.
 * An allowance with no stated amount states none.
 */
export function allowanceOf(
  j: { allowances: Allowance[] }, key: string,
): { label: string; localName?: string; amount: number } | null {
  const a = j.allowances.find((x) => x.key === key);
  return a?.amount ? { label: a.label, localName: a.localName, amount: a.amount } : null;
}

/**
 * Every coin lot still held, from THE PACK'S OWN CRYPTO LEDGER (#49): matched in
 * the pack's order, per wallet, as the Crypto reading matches them.
 *
 * NOT THE PORTFOLIO'S `lotsFor`, which was read here first. It keeps one queue
 * per coin across every wallet, so a sale from one wallet consumed another
 * wallet's older lot, and the finding announced a holding period passing on a
 * lot that had been sold while the lot still held went unmentioned. The date a
 * period runs out is a fact of the purchase, but WHICH purchases are still held
 * is a fact of the matching order, and the pack's order is the one the tax
 * office applies (the BMF letter of 06.03.2025, as `germany/crypto.ts` cites it).
 */
function coinLots(inv: InvestmentFacts, year: number): YearEndCryptoLot[] {
  if (!inv.cryptoLedger) return [];
  /* A coin with no securities row is named by its key, which the facts fall back
     to; the reader knows it as "BTC", not "coin:BTC". */
  const nameOf = (id: string) => {
    const n = inv.securities.get(id)?.name;
    return n && n !== id ? n : id.replace(/^coin:/, "");
  };
  return lotsHeldAt(inv.cryptoLedger, year)
    .map((l) => ({ securityId: l.securityId, name: nameOf(l.securityId), acquired: l.acquired, quantity: l.quantity }))
    .sort((a, b) => a.securityId.localeCompare(b.securityId) || a.acquired.localeCompare(b.acquired));
}
